import assert from 'node:assert/strict';
import test from 'node:test';
import { appBrowser } from './support/app-browser.mjs';

const chooseMode = (page, scope, mode) => page.click(`#${scope}-crop [data-crop-mode] input[value="${mode}"] + span`);
const field = (page, scope, name) => page.locator(`#${scope}-crop input[data-field="${name}"]`);
const queueModes = page => page.$$eval('.preview-card', cards => [...new Set(cards.map(card => card.dataset.crop))]);

async function togglePreset(page, id) {
    await page.click('#convert-presets .oj-multiselect-trigger');
    await page.click(`#convert-presets input[type="checkbox"][value="${id}"]`);
    await page.press('#convert-presets input[type="search"]', 'Escape');
}

test('create, edit, duplicate and reset a crop without changing the original preset', async t => {
    const { page } = await appBrowser(t, {
        scenario: 'convert',
        width: 1024,
        height: 768,
        initialize: () => {
            const invoke = window.__TAURI__.core.invoke;
            let nextId = 40;
            window.__TAURI__.core.invoke = async (command, args) => {
                const result = await invoke(command, args);
                if (command === 'save_preset') return { ...args.request, id: args.request.id ?? nextId++ };
                return result;
            };
        },
    });
    await page.click('#crop-section > summary');
    await chooseMode(page, 'convert', 'ratio');
    await page.selectOption('#convert-crop [data-ratios]', '16:9');
    await page.click('#convert-crop [data-anchor="top-left"] + span');
    await page.click('[data-view="presets"]');
    assert.equal(await page.inputValue('#preset-crop [data-ratios]'), '16:9');
    assert.ok(await page.isChecked('#preset-crop [data-anchor="top-left"]'));
    await page.fill('#preset-name-input', 'Banner');
    await page.click('#preset-save-button');
    await page.waitForSelector('#preset-list [data-preset-id="40"][data-action="apply"]');

    await page.click('#preset-reset-button');
    assert.ok(await page.isChecked('#preset-crop [data-crop-mode] input[value="original"]'));
    await page.click('[aria-controls="preset-actions-40"]');
    await page.click('#preset-actions-40 [data-action="edit"]');
    assert.equal(await page.inputValue('#preset-crop [data-ratios]'), '16:9');
    assert.ok(await page.isChecked('#preset-crop [data-anchor="top-left"]'));
    await chooseMode(page, 'preset', 'size');
    await field(page, 'preset', 'size.width').fill('320');
    await field(page, 'preset', 'size.height').fill('220');
    await page.click('#preset-crop [data-anchor="bottom-right"] + span');
    await page.click('#preset-save-button');
    await page.click('[aria-controls="preset-actions-40"]');
    await page.click('#preset-actions-40 [data-action="duplicate"]');
    assert.equal(await field(page, 'preset', 'size.width').inputValue(), '320');
    assert.equal(await field(page, 'preset', 'size.height').inputValue(), '220');
    assert.ok(await page.isChecked('#preset-crop [data-anchor="bottom-right"]'));
    await page.click('#preset-crop [data-reset-crop]');
    assert.equal(await page.inputValue('#preset-name-input'), 'Banner Copy');
    await page.click('#preset-save-button');
    await page.waitForSelector('#preset-list [data-preset-id="41"][data-action="apply"]');
    const saved = await page.evaluate(() =>
        window.__BULKPIXEL_TEST_COMMANDS__
            .filter(call => call.command === 'save_preset')
            .map(({ args }) => [args.request.id, args.request.crop])
    );
    assert.deepEqual(saved, [
        [null, { mode: 'ratio', width: 16, height: 9, position: 'top-left' }],
        [40, { mode: 'size', width: 320, height: 220, position: 'bottom-right' }],
        [null, { mode: 'original' }],
    ]);

    await page.click('#preset-list [data-preset-id="40"][data-action="apply"]');
    assert.deepEqual(await queueModes(page), ['size']);
    assert.equal(await field(page, 'convert', 'size.width').inputValue(), '320');
    assert.ok(await page.isChecked('#convert-crop [data-anchor="bottom-right"]'));
    await page.click('[data-view="presets"]');
    await page.click('#preset-list [data-preset-id="41"][data-action="apply"]');
    assert.deepEqual(await queueModes(page), ['original']);
});

test('multi-export checks each saved crop and only a successful single export consumes a draft', async t => {
    const { page } = await appBrowser(t, {
        scenario: 'convert',
        colorScheme: 'dark',
        width: 640,
        height: 640,
        initialize: () => {
            const invoke = window.__TAURI__.core.invoke;
            window.__TAURI__.core.invoke = async (command, args) => {
                const result = await invoke(command, args);
                if (command === 'list_presets') {
                    result[0].crop = { mode: 'ratio', width: 1, height: 1, position: 'center' };
                    result[1].transform = 'rotate90';
                    result[1].crop = { mode: 'size', width: 500, height: 300, position: 'top-left' };
                }
                if (command === 'probe_images_command') {
                    // Only the first image becomes too narrow for the second preset after rotation.
                    result.loaded.forEach((image, index) => {
                        image.width = index ? 1280 : 640;
                        image.height = index ? 720 : 360;
                    });
                }
                if (command === 'bulk_convert_presets') {
                    return {
                        results: args.images.flatMap(({ path }, index) => [
                            { inputPath: path, presetName: 'Website WEBP', success: true, outputName: 'square.webp' },
                            {
                                inputPath: path,
                                presetName: 'Social PNG',
                                success: index !== 0,
                                outputName: index ? 'social.png' : null,
                                message: index ? '' : 'Crop width exceeds the image width.',
                            },
                        ]),
                        summary: { successCount: args.images.length * 2 - 1, failureCount: 1 },
                    };
                }
                if (command === 'bulk_convert_images') {
                    return {
                        results: args.request.images.map(({ path }) => ({
                            inputPath: path,
                            success: true,
                            outputName: 'trimmed.webp',
                        })),
                        summary: { successCount: args.request.images.length, failureCount: 0 },
                    };
                }
                return result;
            };
        },
    });
    const count = await page.locator('.preview-card').count();
    assert.ok(count > 1);
    await page.click('#crop-section > summary');
    await chooseMode(page, 'convert', 'ratio');
    await page.selectOption('#convert-crop [data-ratios]', '4:5');
    await togglePreset(page, 1);
    assert.equal(await page.inputValue('#convert-crop [data-ratios]'), '1:1');
    await chooseMode(page, 'convert', 'edges');
    await field(page, 'convert', 'edges.top').fill('22');
    await togglePreset(page, 2);
    assert.deepEqual(await queueModes(page), ['original']);
    const cards = await page.locator('#export-presets .export-preset').allInnerTexts();
    assert.match(cards[0], /Website WEBP.*Crop · 1:1 · Center/s);
    assert.doesNotMatch(cards[0], /Top 22 px/);
    assert.match(cards[1], /Social PNG.*Crop · 500 × 300 px · Top Left/s);
    assert.equal(await page.innerText('#status-text'), `1 of ${count * 2} outputs cannot be cropped.`);
    assert.ok(await page.isEnabled('#convert-button'));
    await page.click('#convert-button');
    await page.waitForSelector('.preview-result');
    assert.equal(await page.innerText('#status-text'), `${count * 2 - 1} of ${count * 2} files created · 1 failed`);
    assert.equal(await page.locator('.preview-result').count(), count * 2);
    assert.match(
        await page.locator('.preview-card').first().innerText(),
        /Social PNG · Crop width exceeds the image width/
    );

    await page.click('#export-presets [data-preset-id="2"]');
    assert.deepEqual(await queueModes(page), ['edges']);
    assert.equal(await field(page, 'convert', 'edges.top').inputValue(), '22');
    await page.click('#convert-button');
    await page.waitForSelector('#action-show-output-button:not([hidden])');
    const commands = await page.evaluate(() => window.__BULKPIXEL_TEST_COMMANDS__);
    const batch = commands.find(call => call.command === 'bulk_convert_presets').args;
    assert.deepEqual(Object.keys(batch).sort(), ['images', 'presetIds']);
    assert.deepEqual(batch.presetIds, [1, 2]);
    const single = commands.find(call => call.command === 'bulk_convert_images').args.request;
    assert.deepEqual(single.crop, { mode: 'edges', top: 22, right: 0, bottom: 0, left: 0 });
    assert.deepEqual(single.images, batch.images);
    assert.equal(
        commands.some(call => call.command === 'save_preset'),
        false
    );
    assert.deepEqual(await queueModes(page), ['ratio']);
    assert.equal(await page.inputValue('#convert-crop [data-ratios]'), '1:1');
    await togglePreset(page, 1);
    assert.equal(await page.inputValue('#convert-crop [data-ratios]'), '4:5');
});
