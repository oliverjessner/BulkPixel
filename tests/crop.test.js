import assert from 'node:assert/strict';
import test from 'node:test';
import fixtures from './fixtures/crop-geometry.json' with { type: 'json' };
import { setLanguage } from '../src/i18n.js';
import {
    activeCrop,
    anchors,
    checkCrops,
    cropDraft,
    cropError,
    cropRect,
    cropSummary,
    exportDimensions,
    moveRect,
    ratios,
    reposition,
    selectRatio,
    swapRatio,
} from '../src/crop.js';
import { transformedDimensions } from '../src/transform.js';

const ratio = (width, height, position = 'center') => ({ mode: 'ratio', width, height, position });
const size = (width, height, position = 'center') => ({ mode: 'size', width, height, position });
const edges = (top, right, bottom, left) => ({ mode: 'edges', top, right, bottom, left });
const max = 0xffffffff;

test('the preview matches the Rust pixel fixtures for all ratios, anchors and manual positions', () => {
    const seenRatios = new Set();
    const seenAnchors = new Set();
    for (const { width, height, crop, rect } of fixtures) {
        assert.deepEqual(cropRect({ width, height }, crop), rect, JSON.stringify({ width, height, crop }));
        assert.deepEqual(activeCrop(cropDraft(crop)), crop);
        if (crop.mode === 'ratio') seenRatios.add(`${crop.width}:${crop.height}`);
        if (crop.mode === 'size' && typeof crop.position === 'string') seenAnchors.add(crop.position);
    }
    for (const value of ratios) assert.ok(seenRatios.has(value), value);
    assert.deepEqual(seenAnchors, new Set(anchors));
});

test('only the active crop is sent, and switching modes retains incomplete drafts independently', () => {
    const draft = cropDraft();
    assert.deepEqual(activeCrop(draft), { mode: 'original' });
    assert.deepEqual(activeCrop(), { mode: 'original' });
    draft.mode = 'size';
    draft.size.width = null;
    assert.ok(cropError(activeCrop(draft)));
    draft.mode = 'edges';
    assert.deepEqual(activeCrop(draft), edges(0, 0, 0, 0));
    draft.edges.top = 120;
    draft.edges.bottom = 40;
    draft.mode = 'ratio';
    assert.deepEqual(activeCrop(draft), ratio(1, 1));
    draft.mode = 'edges';
    assert.deepEqual(activeCrop(draft), edges(120, 0, 40, 0));
    draft.mode = 'size';
    assert.equal(activeCrop(draft).width, null);
    draft.mode = 'original';
    assert.equal(cropError(activeCrop(draft)), '');
    assert.deepEqual(cropDraft().edges, { top: 0, right: 0, bottom: 0, left: 0 });
});

test('custom ratios survive choosing and swapping standard ratios without changing the saved crop', () => {
    const saved = Object.freeze(ratio(1200, 630, 'bottom-left'));
    const draft = cropDraft(saved);
    assert.equal(draft.ratioChoice, 'custom');
    selectRatio(draft, '16:9');
    swapRatio(draft);
    assert.equal(draft.ratioChoice, '9:16');
    assert.deepEqual(activeCrop(draft), ratio(9, 16, 'bottom-left'));
    selectRatio(draft, 'custom');
    assert.deepEqual(activeCrop(draft), saved);
    swapRatio(draft);
    assert.deepEqual(activeCrop(draft), ratio(630, 1200, 'bottom-left'));
    assert.deepEqual(saved, ratio(1200, 630, 'bottom-left'));
    selectRatio(draft, '21:9');
    swapRatio(draft);
    assert.equal(draft.ratioChoice, 'custom');
    assert.deepEqual(activeCrop(draft), ratio(9, 21, 'bottom-left'));
});

test('invalid input blocks every export, including invalid numbers and out-of-range positions', () => {
    const source = { width: 9, height: 7 };
    const invalid = [{ mode: 'unknown' }, ratio(1, 0), size(0, 2), edges(max, 0, 1, 0), edges(0, max - 1, 0, 1)];
    for (const n of [-1, 1.5, max + 1, Infinity, NaN, null, '', '2']) {
        invalid.push(ratio(n, 1), size(1, n), edges(0, n, 0, 0));
    }
    for (const position of ['middle', null, { x: 1 }, { x: -0.01, y: 1 }, { x: 0, y: 1.01 }, { x: NaN, y: 0 }]) {
        invalid.push(size(1, 2, position), ratio(1, 2, position));
    }
    for (const crop of invalid) {
        const error = cropError(crop);
        assert.ok(error, JSON.stringify(crop));
        assert.deepEqual(cropRect(source, crop), { error });
        assert.equal(cropSummary(crop), error);
        assert.equal(checkCrops([source], [{ crop }]).error, error);
    }
});

test('both axes must contain a pixel, including at the u32 limits', () => {
    assert.ok(cropRect({ width: 0, height: 1 }, ratio(1, 1)).error);
    assert.ok(cropRect({ width: 1, height: 0 }).error);
    const source = { width: max, height: max };
    assert.deepEqual(cropRect(source, edges(max - 1, 0, 0, max - 1)), { x: max - 1, y: max - 1, width: 1, height: 1 });
    assert.deepEqual(cropRect(source, size(1, 1, { x: 0, y: 1 })), { x: 0, y: max - 1, width: 1, height: 1 });
    const small = { width: 11, height: 7 };
    assert.equal(cropRect(small, edges(0, 4, 0, 7)).error, 'Left and right edges must leave at least one pixel.');
    assert.equal(cropRect(small, edges(4, 0, 4, 0)).error, 'Top and bottom edges must leave at least one pixel.');
    assert.equal(cropRect(small, size(12, 1)).error, 'Crop width exceeds the image width.');
    assert.equal(cropRect(small, size(1, 8)).error, 'Crop height exceeds the image height.');
});

test('omitting the position uses the same centered odd-pixel rounding as the native request', () => {
    const crop = { mode: 'size', width: 3, height: 2 };
    assert.deepEqual(cropRect({ width: 6, height: 5 }, crop), { x: 2, y: 2, width: 3, height: 2 });
    assert.deepEqual(activeCrop(cropDraft(crop)), size(3, 2));
    assert.equal(cropSummary(crop), '3 × 2 px · Center');
});

test('moving an exact crop stores fractions of the available range, with nearest-pixel rounding', () => {
    const source = { width: 15, height: 13 };
    const crop = size(3, 5);
    const initial = cropRect(source, crop);
    const moved = moveRect(source, initial, -3, 2);
    assert.deepEqual(moved, { x: 3, y: 6, width: 3, height: 5 });
    const manual = reposition(crop, source, moved);
    assert.deepEqual(manual, size(3, 5, { x: 0.25, y: 0.75 }));
    assert.deepEqual(cropRect(source, manual), moved);
    assert.deepEqual(cropRect({ width: 13, height: 15 }, manual), { x: 3, y: 8, width: 3, height: 5 });
    assert.deepEqual(moveRect(source, initial, 100, -100), { x: 12, y: 0, width: 3, height: 5 });
    assert.deepEqual(initial, { x: 6, y: 4, width: 3, height: 5 });
});

test('a ratio drag preserves the locked axis for the next portrait or landscape image', () => {
    const wide = { width: 20, height: 8 };
    const tall = { width: 8, height: 20 };
    const crop = ratio(1, 1, 'bottom-left');
    const adjusted = reposition(crop, wide, moveRect(wide, cropRect(wide, crop), 3, -50));
    assert.deepEqual(adjusted, ratio(1, 1, { x: 0.25, y: 1 }));
    assert.deepEqual(cropRect(tall, adjusted), { x: 0, y: 12, width: 8, height: 8 });
    const again = reposition(adjusted, tall, moveRect(tall, cropRect(tall, adjusted), 20, -9));
    assert.deepEqual(again, ratio(1, 1, { x: 0.25, y: 0.25 }));
    assert.deepEqual(cropRect(wide, again), { x: 3, y: 0, width: 8, height: 8 });
});

test('all eight handles update the correct edges and clamp to a nonempty rectangle', () => {
    const source = { width: 20, height: 12 };
    const crop = edges(2, 4, 3, 5);
    const initial = cropRect(source, crop);
    for (const [handle, expected] of [
        ['nw', edges(0, 4, 3, 7)],
        ['n', edges(0, 4, 3, 5)],
        ['ne', edges(0, 2, 3, 5)],
        ['e', edges(2, 2, 3, 5)],
        ['se', edges(2, 2, 5, 5)],
        ['s', edges(2, 4, 5, 5)],
        ['sw', edges(2, 4, 5, 7)],
        ['w', edges(2, 4, 3, 7)],
        ['', edges(0, 2, 5, 7)],
    ]) {
        const moved = moveRect(source, initial, 2, -2, handle);
        assert.deepEqual(reposition(crop, source, moved), expected, handle);
        assert.deepEqual(cropRect(source, expected), moved, handle);
    }
    assert.deepEqual(moveRect(source, initial, 99, 99, 'nw'), { x: 15, y: 8, width: 1, height: 1 });
    assert.deepEqual(moveRect(source, initial, -99, -99, 'se'), { x: 5, y: 2, width: 1, height: 1 });
    const full = moveRect(source, moveRect(source, initial, -99, -99, 'nw'), 99, 99, 'se');
    assert.deepEqual(full, { x: 0, y: 0, width: 20, height: 12 });
});

test('export dimensions use the transformed crop and round half up with a one-pixel minimum', () => {
    const transformed = transformedDimensions({ width: 4000, height: 3000 }, 'rotate90');
    const square = cropRect(transformed, ratio(1, 1));
    assert.deepEqual(square, { x: 0, y: 500, width: 3000, height: 3000 });
    assert.deepEqual(exportDimensions(square, { resizeMode: 'width', width: '1200' }), { width: 1200, height: 1200 });
    const rect = cropRect(transformed, size(8, 6, 'bottom-center'));
    assert.deepEqual(exportDimensions(rect, { resizeMode: 'none' }), { width: 8, height: 6 });
    assert.deepEqual(exportDimensions(rect, { resizeMode: 'width', width: 2 }), { width: 2, height: 2 });
    assert.deepEqual(exportDimensions(rect, { resizeMode: 'height', height: '5' }), { width: 7, height: 5 });
    const strip = cropRect(transformed, edges(0, 2999, 0, 0));
    assert.deepEqual(exportDimensions(strip, { resizeMode: 'height', height: 1 }), { width: 1, height: 1 });
});

test('mixed batches count incompatible outputs per preset and only block when every output fails', () => {
    const images = [
        { id: 'wide', width: 8, height: 4 },
        { id: 'tall', width: 4, height: 8 },
        { id: 'tiny', width: 1, height: 1 },
    ];
    const landscape = { name: 'Landscape', crop: size(6, 3) };
    const rotated = { name: 'Rotated', transform: 'rotate270', crop: size(6, 3) };
    const single = checkCrops(images, [landscape]);
    assert.equal(single.warning, '2 of 3 images cannot be cropped.');
    assert.equal(single.error, '');
    assert.deepEqual([...single.issues.keys()], ['tall', 'tiny']);
    const mixed = checkCrops(images, [landscape, rotated, { crop: ratio(16, 9) }]);
    assert.equal(mixed.warning, '4 of 9 outputs cannot be cropped.');
    assert.equal(mixed.error, '');
    assert.equal(mixed.issues.get('wide'), 'Rotated · Crop width exceeds the image width.');
    assert.equal(mixed.issues.get('tall'), 'Landscape · Crop width exceeds the image width.');
    assert.match(mixed.issues.get('tiny'), /Landscape.*Rotated/);
    const blocked = checkCrops([images[2]], [landscape, rotated]);
    assert.equal(blocked.error, '2 of 2 outputs cannot be cropped.');
    assert.deepEqual(checkCrops(images, [{}]), { issues: new Map() });
});

test('collapsed summaries distinguish anchors from custom positions and omit unchanged edges', () => {
    assert.equal(cropSummary(), 'Original');
    assert.equal(cropSummary(size(1200, 630, 'top-right')), '1200 × 630 px · Top Right');
    assert.equal(cropSummary(ratio(16, 9)), '16:9 · Center');
    assert.equal(cropSummary(ratio(16, 9, { x: 0.5, y: 0.5 })), '16:9 · Custom position');
    assert.equal(cropSummary(edges(0, 0, 0, 0)), 'Edges · 0 px');
    assert.equal(cropSummary(edges(120, 0, 40, 0)), 'Top 120 px · Bottom 40 px');
});

test('German crop summaries and batch errors switch languages without changing the crop', context => {
    context.after(() => setLanguage('en'));
    const crop = size(4, 3, 'bottom-left');
    assert.equal(cropSummary(crop), '4 × 3 px · Bottom Left');
    setLanguage('de');
    assert.equal(cropSummary(crop), '4 × 3 px · Unten links');
    assert.equal(cropSummary(ratio(5, 4, { x: 0.2, y: 0.5 })), '5:4 · Eigene Position');
    assert.equal(cropSummary(edges(10, 0, 0, 3)), 'Oben 10 px · Links 3 px');
    const images = [
        { id: 'small', width: 3, height: 3 },
        { id: 'large', width: 5, height: 3 },
    ];
    const partial = checkCrops(images, [{ crop }]);
    assert.equal(partial.warning, 'Zuschnitt bei 1 von 2 Bildern nicht möglich.');
    assert.equal(partial.issues.get('small'), 'Der Ausschnitt ist breiter als das Bild.');
});
test('preflight blocks impossible output allocations after a narrow crop and explicit resize', () => {
    const source = { id: 'tall', width: 4000, height: 4000 };
    const crop = size(1, 4000);
    const blocked = checkCrops([source], [{ crop, resizeMode: 'width', width: 1000 }]);
    assert.equal(blocked.error, 'The requested output is too large to render.');
    assert.equal(checkCrops([source], [{ crop, resizeMode: 'none' }]).error, undefined);
});
test('check both axes after resize against the selected encoder before exporting', () => {
    const source = { id: 'narrow', width: 4, height: 4000 };
    const settings = { crop: ratio(1, 4000), resizeMode: 'width', width: 5 };
    const error = (format, width) => checkCrops([source], [{ ...settings, format, width }]).error;
    assert.equal(error('webp', 5), 'WebP dimensions cannot exceed 16383 pixels.');
    assert.equal(error('jpeg', 5), undefined);
    assert.equal(error('avif', 17), 'JPEG and AVIF dimensions cannot exceed 65535 pixels.');
    assert.equal(error('png', 17), undefined);
});
