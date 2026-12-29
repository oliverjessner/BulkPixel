import assert from 'node:assert/strict';
import test from 'node:test';
import { appBrowser, emitAppEvent } from './support/app-browser.mjs';

const select = '#convert-crop [data-ratios]';
const adjust = '#convert-crop [data-adjust-crop]';
const header = '#crop-section > summary';
const selection = '#crop-dialog .crop-selection';
const apply = '#crop-dialog [data-apply]';
const mode = (page, name) => page.click('#convert-crop [data-crop-mode] input[value="' + name + '"] + span');
const anchor = name => '#convert-crop [data-anchor="' + name + '"]';
const field = key => '#convert-crop [data-field="' + key + '"]';
const editorField = key => '#crop-dialog [data-field="' + key + '"]';
const offsets = (page, keys = ['x', 'y']) => Promise.all(keys.map(key => page.inputValue(editorField(key))));
const edges = ['top', 'right', 'bottom', 'left'];
const edgeValues = page => Promise.all(edges.map(key => page.inputValue(field('edges.' + key))));
const summary = page => page.textContent('#crop-summary');

async function batch(t, options = {}) {
    const { page } = await appBrowser(t, { scenario: 'convert', ...options });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.click(header);
    return page;
}

async function drag(page, selector, dx, dy) {
    const frame = await page.locator('.crop-image').boundingBox();
    const box = await page.locator(selector).boundingBox();
    const x = box.x + box.width / 2,
        y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx * frame.width, y + dy * frame.height, { steps: 5 });
    await page.mouse.up();
}

test('mode drafts, ratio swapping, keyboard anchors and edge linking survive collapse, reset only changes crop', async t => {
    const page = await batch(t);
    assert.ok(await page.isHidden(adjust));
    await page.fill('#width-input', '1080');
    await mode(page, 'ratio');
    assert.deepEqual(await page.locator(select + ' option').allTextContents(), [
        '1:1',
        '4:3',
        '3:2',
        '5:4',
        '16:9',
        '21:9',
        '4:5',
        '2:3',
        '3:4',
        '9:16',
        'Custom',
    ]);
    await page.selectOption(select, '16:9');
    await page.click('#convert-crop [data-swap]');
    assert.equal(await page.inputValue(select), '9:16');
    assert.equal(await summary(page), '9:16 · Center');
    await page.selectOption(select, 'custom');
    await page.fill(field('ratio.width'), '1200');
    await page.fill(field('ratio.height'), '630');
    await page.click('#convert-crop [data-swap]');
    assert.equal(await summary(page), '630:1200 · Center');
    await page.focus(anchor('center'));
    await page.keyboard.press('ArrowRight');
    assert.ok(await page.isChecked(anchor('center-right')));
    await mode(page, 'size');
    await page.fill(field('size.width'), '601');
    await page.click(anchor('bottom-right') + ' + span');
    await mode(page, 'edges');
    await page.check('#convert-crop [data-link-edges]');
    await page.fill(field('edges.top'), '42');
    assert.deepEqual(await edgeValues(page), ['42', '42', '42', '42']);
    await page.uncheck('#convert-crop [data-link-edges]');
    await page.fill(field('edges.left'), '0');
    await page.fill(field('edges.right'), '0');
    await page.click(header);
    assert.equal(await summary(page), 'Top 42 px · Bottom 42 px');
    assert.ok(await page.isVisible('#crop-section.crop-active'));
    assert.match(await page.textContent('.preview-subtitle'), /1280 × 636/);
    await page.click(header);
    await mode(page, 'size');
    assert.equal(await summary(page), '601 × 630 px · Bottom Right');
    await mode(page, 'ratio');
    assert.equal(await summary(page), '630:1200 · Center Right');
    await page.fill(field('ratio.width'), '0');
    await page.click(header);
    assert.equal(await summary(page), 'Crop ratio values must be positive integers.');
    assert.equal(await page.textContent('#status-text'), await summary(page));
    assert.ok(await page.isDisabled('#convert-button'));
    await page.click(header);
    await mode(page, 'edges');
    assert.ok(await page.isEnabled('#convert-button'));
    await page.click('#convert-crop [data-reset-crop]');
    assert.equal(await summary(page), 'Original');
    assert.equal(await page.inputValue('#width-input'), '1080');
    assert.equal(await page.locator('.preview-clip.cropped').count(), 0);
    assert.equal(await page.locator('#crop-section.crop-active').count(), 0);
});

test('one thumbnail per input is reused through transform, crop, inspector, resize and further imports', async t => {
    const page = await batch(t, {
        width: 1680,
        initialize: () => {
            const invoke = window.__TAURI__.core.invoke;
            window.__TAURI__.core.invoke = async (command, args) => {
                const result = await invoke(command, args);
                if (command === 'probe_images_command') {
                    const first = result.loaded[0];
                    result.loaded = args.paths.includes('/new.png')
                        ? [{ ...first, path: '/new.png', width: 400, height: 600 }]
                        : Array.from({ length: 100 }, (_, i) => ({ ...first, path: '/img-' + i + '.png' }));
                }
                return result;
            };
        },
    });
    const old = await page.evaluateHandle(() => Array.from(document.querySelectorAll('.thumb-wrap img')));
    await page.click('#transform-section summary');
    await page.click('#convert-transform [data-operation=rotate90]');
    await mode(page, 'ratio');
    await page.click(anchor('bottom-left') + ' + span');
    await page.fill('#width-input', '540');
    assert.equal(await page.inputValue('#height-input'), '540');
    await page.click('#convert-transform [data-operation=flipHorizontal]');
    assert.equal(await page.locator('.preview-card[data-transform=transpose][data-crop=ratio] .cropped').count(), 100);
    assert.ok(
        await old.evaluate(
            list =>
                list.length === 100 &&
                list.every(img => {
                    const clip = img.parentElement.getBoundingClientRect(),
                        box = img.getBoundingClientRect();
                    return (
                        img.isConnected &&
                        Math.abs(clip.width - clip.height) < 1 &&
                        Math.abs(clip.bottom - box.bottom) < 1 &&
                        Math.abs(box.height / box.width - 1280 / 720) < 0.01
                    );
                })
        )
    );
    assert.deepEqual(
        await page.evaluate(() =>
            window.__BULKPIXEL_TEST_COMMANDS__
                .filter(c => ['probe_images_command', 'crop_preview'].includes(c.command))
                .map(c => c.command)
        ),
        ['probe_images_command']
    );
    await emitAppEvent(page, 'opened-files', ['/new.png']);
    await page.waitForSelector('.preview-card:nth-child(101)[data-crop=ratio]');
    assert.match(await page.textContent('.preview-card:last-child .preview-subtitle'), /400 × 400/);
    await page.click('.image-info-button');
    await page.waitForSelector('.image-inspector-section');
    const info = await page.innerText('#image-inspector');
    assert.match(info, /Original dimensions\s+1280 × 720/);
    assert.match(info, /Transformed dimensions\s+720 × 1280/);
    assert.match(info, /Cropped dimensions\s+720 × 720/);
    assert.match(info, /Final export dimensions\s+540 × 540/);
    assert.ok(await page.isVisible('.inspector-thumbnail .cropped'));
    await page.click(adjust);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#crop-dialog', { state: 'hidden' });
    assert.ok(await page.isVisible('#image-inspector'));
});

test('drag and keyboard offsets in ratio and size mode remain drafts until applied, relative to each image', async t => {
    const page = await batch(t, {
        width: 1280,
        height: 800,
        initialize: () => {
            const invoke = window.__TAURI__.core.invoke;
            window.__TAURI__.core.invoke = async (command, args) => {
                const result = await invoke(command, args);
                if (command === 'probe_images_command') {
                    result.loaded[1].width = 1920;
                    result.loaded[1].height = 1080;
                }
                if (command === 'bulk_convert_images')
                    return { results: [], summary: { successCount: args.request.images.length, failureCount: 0 } };
                return result;
            };
        },
    });
    await mode(page, 'ratio');
    await page.click(adjust);
    assert.deepEqual(await offsets(page), ['280', '0']);
    await page.press(selection, 'ArrowRight');
    await page.press(selection, 'Shift+ArrowLeft');
    assert.deepEqual(await offsets(page), ['271', '0']);
    await page.click('#crop-dialog [data-oj-dialog-close]');
    assert.equal(await summary(page), '1:1 · Center');
    await page.click(adjust);
    await drag(page, selection, -0.4, 0.05);
    assert.deepEqual(await offsets(page), ['0', '0']);
    await page.fill(editorField('x'), '140');
    await page.click('#crop-dialog [data-next]');
    assert.deepEqual(await offsets(page), ['210', '0']);
    await page.click('#crop-dialog [data-previous]');
    assert.deepEqual(await offsets(page), ['140', '0']);
    await page.click(apply);
    assert.equal(await summary(page), '1:1 · Custom position');
    assert.equal(await page.locator('#convert-crop [data-anchor]:checked').count(), 0);
    await page.click(adjust);
    await page.click('#crop-dialog [data-reset]');
    assert.deepEqual(await offsets(page), ['280', '0']);
    await page.keyboard.press('Escape');
    await page.click(adjust);
    assert.deepEqual(await offsets(page), ['140', '0']);
    await page.keyboard.press('Escape');
    await mode(page, 'size');
    await page.fill(field('size.width'), '800');
    await page.fill(field('size.height'), '400');
    await page.click(adjust);
    await page.fill(editorField('x'), '481');
    assert.ok(await page.isDisabled(apply));
    await page.fill(editorField('x'), '120');
    await page.fill(editorField('y'), '240');
    await page.click('#crop-dialog [data-next]');
    assert.deepEqual(await offsets(page), ['280', '510']);
    assert.match(await page.textContent('#crop-dialog [data-result]'), /800 × 400/);
    await page.click(apply);
    await page.click('#convert-button');
    const crop = await page.evaluate(
        () => window.__BULKPIXEL_TEST_COMMANDS__.find(c => c.command === 'bulk_convert_images').args.request.crop
    );
    assert.deepEqual(crop, { mode: 'size', width: 800, height: 400, position: { x: 0.25, y: 0.75 } });
});
test('German edge editor fits a dark 640×640 window and synchronizes pointer handles and keyboard controls', async t => {
    const page = await batch(t, { width: 640, height: 640, colorScheme: 'dark' });
    await page.click('#app-settings-trigger');
    await page.click('.oj-app-settings input[value="de"] + span');
    await page.click('[data-view="convert"]');
    assert.equal(await page.textContent('#crop-section summary span:first-of-type'), 'Zuschneiden');
    await mode(page, 'ratio');
    assert.equal(await page.getAttribute(anchor('top-right'), 'aria-label'), 'Oben rechts');
    assert.equal(await page.getAttribute(anchor('top-right') + ' >> xpath=..', 'title'), 'Oben rechts');
    assert.equal(
        await page
            .locator(select + ' option')
            .last()
            .textContent(),
        'Benutzerdefiniert'
    );
    await mode(page, 'edges');
    await page.click(adjust);
    assert.equal(await page.textContent('#crop-title'), 'Zuschnitt anpassen');
    assert.equal((await page.textContent(apply)).trim(), 'Auf alle anwenden');
    assert.equal(await page.locator('[data-grip]:visible').count(), 8);
    assert.ok(
        await page.evaluate(() =>
            [document.querySelector('#crop-dialog'), document.querySelector('#crop-dialog .oj-dialog-body')].every(
                el => el.clientHeight >= el.scrollHeight && el.clientWidth >= el.scrollWidth
            )
        )
    );
    await drag(page, '[data-grip="nw"]', 0.15, 0.2);
    const [top, right, bottom, left] = (await offsets(page, edges)).map(Number);
    assert.ok(Math.abs(top - 144) < 4 && Math.abs(left - 192) < 4);
    assert.equal(right + bottom, 0);
    await page.press('[data-grip="s"]', 'Shift+ArrowUp');
    await page.press('[data-grip="e"]', 'ArrowLeft');
    assert.deepEqual(await offsets(page, edges), [String(top), '1', '10', String(left)]);
    await drag(page, selection, -0.3, -0.4);
    const moved = ['0', String(1 + left), String(10 + top), '0'];
    assert.deepEqual(await offsets(page, edges), moved);
    await page.click(apply);
    assert.deepEqual(await edgeValues(page), moved);
    assert.equal(await summary(page), 'Rechts ' + moved[1] + ' px · Unten ' + moved[2] + ' px');
    await page.click(adjust);
    await page.click('#crop-dialog [data-reset]');
    assert.deepEqual(await offsets(page, edges), ['0', '0', '0', '0']);
    await page.fill(editorField('left'), '700');
    await page.fill(editorField('right'), '580');
    assert.ok(await page.isDisabled(apply));
    assert.ok(await page.isHidden(selection));
    await page.keyboard.press('Escape');
    assert.deepEqual(await edgeValues(page), moved);
});

test('mixed sizes warn per image and use the first compatible image for resize, all invalid blocks export', async t => {
    const page = await batch(t, {
        width: 1024,
        height: 768,
        initialize: () => {
            const invoke = window.__TAURI__.core.invoke;
            window.__TAURI__.core.invoke = async (command, args) => {
                const result = await invoke(command, args);
                if (command === 'probe_images_command') {
                    result.loaded[0].width = 400;
                    result.loaded[0].height = 300;
                }
                return result;
            };
        },
    });
    await mode(page, 'size');
    await page.click(header);
    assert.equal(await summary(page), '1 of 5 images cannot be cropped.');
    assert.equal(await page.textContent('#status-text'), await summary(page));
    assert.equal(await page.textContent('.preview-card .crop-warning'), 'Crop width exceeds the image width.');
    assert.equal(await page.locator('.preview-card .cropped').count(), 4);
    assert.equal(await page.inputValue('#width-input'), '1200');
    assert.equal(await page.inputValue('#height-input'), '630');
    assert.ok(await page.isEnabled('#convert-button'));
    await page.click(header);
    await page.click(adjust);
    assert.equal(await page.textContent('#crop-dialog [data-counter]'), '2 / 5');
    await page.click('#crop-dialog [data-previous]');
    assert.ok(await page.isDisabled(apply));
    await page.keyboard.press('Escape');
    await page.fill(field('size.height'), '721');
    assert.equal(await summary(page), '5 of 5 images cannot be cropped.');
    assert.equal(await page.locator('.preview-card .crop-warning:visible').count(), 5);
    assert.ok(await page.isDisabled('#convert-button'));
    await mode(page, 'edges');
    await page.fill(field('edges.bottom'), '720');
    assert.ok(await page.isDisabled('#convert-button'));
    await page.fill(field('edges.bottom'), '');
    assert.equal(await summary(page), 'Edges must be non-negative integers.');
    await page.fill(field('edges.bottom'), '20');
    assert.ok(await page.isEnabled('#convert-button'));
});
