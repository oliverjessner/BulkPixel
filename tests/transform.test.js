import assert from 'node:assert/strict';
import test from 'node:test';
import {
    conversionSummary,
    filenameSummary,
    initExportSections,
    renderExportSections,
} from '../src/export-settings.js';
import { setLanguage } from '../src/i18n.js';
import { composeTransform, orientThumbnail, transformedDimensions, transformLabel } from '../src/transform.js';

const source = Object.freeze({ width: 3, height: 2 });

test('the eight thumbnail orientations map an asymmetric image to the exported pixel order', () => {
    // Sample the CSS transform at the six pixel centers, around the image center.
    const img = { style: {}, classList: { toggle: (name, value) => (img[name] = value) } };
    for (const [orientation, expected] of [
        ['rotate90', '41/52/63'],
        ['rotate180', '654/321'],
        ['rotate270', '36/25/14'],
        ['flipHorizontal', '321/654'],
        ['flipVertical', '456/123'],
        ['transpose', '14/25/36'],
        ['transverse', '63/52/41'],
        ['identity', '123/456'],
    ]) {
        orientThumbnail(img, orientation);
        const { width, height } = transformedDimensions(source, orientation);
        assert.equal(img['swapped-axes'], width !== source.width);
        const matrix = img.style.transform || 'matrix(1,0,0,1,0,0)';
        const [a, b, c, d, tx, ty] = matrix.slice(7, -1).split(',').map(Number);
        const rows = Array.from({ length: height }, () => Array(width));
        for (let i = 0; i < 6; i++) {
            const x = (i % 3) - 1;
            const y = Math.floor(i / 3) - 0.5;
            const column = a * x + c * y + tx + (width - 1) / 2;
            const row = b * x + d * y + ty + (height - 1) / 2;
            rows[row][column] = i + 1;
        }
        assert.equal(rows.map(row => row.join('')).join('/'), expected, orientation);
    }
    assert.equal(img.style.transform, '');
    assert.deepEqual(transformedDimensions(source), source);
});

test('rotation and reflection compose in the displayed axes and always normalize', () => {
    const result = (...operations) => operations.reduce(composeTransform, 'identity');
    assert.equal(result('rotate90', 'rotate90'), 'rotate180');
    assert.equal(result('rotate90', 'rotate90', 'rotate90', 'rotate90'), 'identity');
    assert.equal(result('rotate270', 'rotate90'), 'identity');
    assert.equal(result('flipHorizontal', 'flipHorizontal'), 'identity');
    assert.equal(result('flipVertical', 'flipHorizontal'), 'rotate180');
    assert.equal(result('rotate90', 'flipHorizontal'), 'transpose');
    assert.equal(result('flipHorizontal', 'rotate90'), 'transverse');
    assert.equal(result('rotate90', 'flipVertical', 'reset'), 'identity');
    assert.equal(result('flipHorizontal', 'rotate90', 'flipHorizontal'), 'rotate270');
});

test('summaries use the controlling dimension, lossless PNG and localized labels', context => {
    const settings = { format: 'webp', width: '1600', height: '900', resizeMode: 'width', quality: 85 };
    assert.equal(conversionSummary(settings), 'WebP · 1600 px · 85%');
    assert.equal(conversionSummary({ ...settings, resizeMode: 'none' }), 'WebP · Original · 85%');
    assert.equal(filenameSummary({ filenameComponent: '   ' }), 'Original');
    assert.equal(filenameSummary({ filenameMode: 'postfix', filenameComponent: ' _web ' }), 'Postfix · _web');
    assert.equal(transformLabel(), 'Original');
    assert.equal(transformLabel('transpose'), '90° Right · Flip Horizontal');

    context.after(() => setLanguage('en'));
    setLanguage('de');
    assert.equal(conversionSummary({ ...settings, format: 'png', resizeMode: 'height' }), 'PNG · 900 px · Verlustfrei');
    assert.equal(filenameSummary({ filenameMode: 'prefix', filenameComponent: 'neu-' }), 'Präfix · neu-');
    assert.equal(transformLabel('transverse'), '90° rechts · Vertikal spiegeln');
    assert.equal(transformLabel('rotate270'), '90° links');
});

test('validation replaces the collapsed summary and tooltip until the field is corrected', () => {
    const summary = { classList: { toggle: (name, value) => (summary[name] = value) } };
    const elements = { conversionSummary: summary, transformSummary: {}, filenameSummary: {}, renderTransform() {} };
    const state = {
        selectedPresetIds: ['1'],
        format: 'png',
        resizeMode: 'width',
        width: '0',
        filenameComponent: '',
        transform: 'rotate180',
        validationMessage: 'Invalid width',
    };
    renderExportSections(state, elements);
    assert.equal(summary.textContent, 'Invalid width');
    assert.equal(summary.title, 'Invalid width');
    assert.equal(summary['setting-error'], true);
    assert.equal(elements.transformSummary.textContent, '180°');
    assert.equal(elements.filenameSummary.textContent, 'Original');
    renderExportSections({ ...state, width: '400', validationMessage: '' }, elements);
    assert.equal(summary.textContent, 'PNG · 400 px · Lossless');
    assert.equal(summary.title, summary.textContent);
    assert.equal(summary['setting-error'], false);
});

test('accordion toggles retain accessible state even when local storage is blocked', context => {
    context.mock.getter(globalThis, 'localStorage', () => {
        throw new Error('Storage disabled');
    });
    const header = { setAttribute: (name, value) => (header[name] = value) };
    const section = Object.assign(new EventTarget(), { id: 'conversion', open: true, querySelector: () => header });
    initExportSections({ querySelectorAll: () => [section] });
    assert.equal(header['aria-expanded'], 'true');
    section.open = false;
    section.dispatchEvent(new Event('toggle'));
    assert.equal(header['aria-expanded'], 'false');
});
