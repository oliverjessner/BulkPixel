import assert from 'node:assert/strict';
import test from 'node:test';
import { appBrowser } from './support/app-browser.mjs';

const picker = '#convert-presets .oj-multiselect-trigger';
const transform = (page, scope) => page.locator(`#${scope}-transform [role="status"]`).innerText();
const edit = (page, scope, operation) => page.click(`#${scope}-transform button[data-operation="${operation}"]`);
const orientations = page =>
    page.$$eval('.preview-card', cards => [...new Set(cards.map(card => card.dataset.transform))]);

async function togglePreset(page, id) {
    await page.click(picker);
    await page.click(`#convert-presets input[type="checkbox"][value="${id}"]`);
    await page.press('#convert-presets input[type="search"]', 'Escape');
}

test('preset editor creates, edits, duplicates and applies independent transformations', async t => {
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
    await page.click('#transform-section > summary');
    await edit(page, 'convert', 'rotate90');
    await page.click('[data-view="presets"]');
    assert.equal(await transform(page, 'preset'), '90° Right');
    await page.fill('#preset-name-input', 'Proof');
    await page.fill('#preset-filename-input', 'proof-');
    await edit(page, 'preset', 'flipVertical');
    assert.equal(await transform(page, 'preset'), '90° Right · Flip Vertical');
    await page.click('#preset-save-button');
    await page.waitForSelector('#preset-list [data-preset-id="40"][data-action="apply"]');

    await page.click('#preset-reset-button');
    assert.equal(await transform(page, 'preset'), 'Original');
    await page.click('[aria-controls="preset-actions-40"]');
    await page.click('#preset-actions-40 [data-action="edit"]');
    assert.equal(await transform(page, 'preset'), '90° Right · Flip Vertical');
    await edit(page, 'preset', 'reset');
    assert.equal(await transform(page, 'preset'), 'Original');
    assert.equal(await page.inputValue('#preset-filename-input'), 'proof-');
    await edit(page, 'preset', 'flipHorizontal');
    await page.click('#preset-save-button');

    await page.click('[aria-controls="preset-actions-40"]');
    await page.click('#preset-actions-40 [data-action="duplicate"]');
    assert.equal(await page.inputValue('#preset-name-input'), 'Proof Copy');
    assert.equal(await transform(page, 'preset'), 'Flip Horizontal');
    await edit(page, 'preset', 'flipVertical');
    await page.fill('#preset-filename-input', 'copy-');
    await page.click('#preset-save-button');
    await page.waitForSelector('#preset-list [data-preset-id="41"][data-action="apply"]');
    const saves = await page.evaluate(() =>
        window.__BULKPIXEL_TEST_COMMANDS__
            .filter(call => call.command === 'save_preset')
            .map(call => {
                const { id, name, transform, filenameComponent } = call.args.request;
                return [id, name, transform, filenameComponent];
            })
    );
    assert.deepEqual(saves, [
        [null, 'Proof', 'transverse', 'proof-'],
        [40, 'Proof', 'flipHorizontal', 'proof-'],
        [null, 'Proof Copy', 'rotate180', 'copy-'],
    ]);

    await page.click('#preset-list [data-preset-id="40"][data-action="apply"]');
    assert.equal(await transform(page, 'convert'), 'Flip Horizontal');
    await page.click('[data-view="presets"]');
    await page.click('#preset-list [data-preset-id="41"][data-action="apply"]');
    assert.equal(await transform(page, 'convert'), '180°');
    await page.click('#preset-default');
    assert.equal(await transform(page, 'convert'), 'Original');
});

test('multi-export previews stored transforms and retains drafts until a successful single export', async t => {
    const { page } = await appBrowser(t, {
        scenario: 'convert',
        colorScheme: 'dark',
        width: 640,
        height: 640,
        initialize: () => {
            const invoke = window.__TAURI__.core.invoke;
            let attempt = 0;
            window.__TAURI__.core.invoke = async (command, args) => {
                const result = await invoke(command, args);
                if (command === 'list_presets') {
                    result[0].transform = 'rotate90';
                    result[1].transform = 'flipHorizontal';
                }
                if (command !== 'bulk_convert_images') return result;
                const images = args.request.images;
                const success = ++attempt === 2;
                return {
                    results: images.map(({ path }) => ({
                        inputPath: path,
                        success,
                        outputName: 'out.webp',
                        message: success ? '' : 'Unavailable',
                    })),
                    summary: { successCount: success ? images.length : 0, failureCount: success ? 0 : images.length },
                };
            };
        },
    });
    await page.click('#transform-section > summary');
    await edit(page, 'convert', 'rotate270');
    await togglePreset(page, 1);
    assert.equal(await transform(page, 'convert'), '90° Right');
    assert.deepEqual(await orientations(page), ['rotate90']);
    await edit(page, 'convert', 'flipHorizontal');
    assert.equal(await transform(page, 'convert'), '90° Right · Flip Horizontal');
    await togglePreset(page, 2);
    assert.deepEqual(await orientations(page), ['identity']);
    const cards = await page.locator('#export-presets .export-preset').allInnerTexts();
    assert.equal(cards.length, 2);
    assert.match(cards[0], /Website WEBP.*90° Right/s);
    assert.doesNotMatch(cards[0], /Flip Horizontal/);
    assert.match(cards[1], /Social PNG.*Flip Horizontal/s);
    assert.ok(await page.isVisible('#preset-directories'));
    const destinations = await page.getAttribute('#preset-directories', 'title');
    assert.ok(destinations.includes('/Users/oli/Pictures/Exports'));
    assert.ok(destinations.includes('/Users/oli/Pictures/Social'));
    assert.ok(await page.isHidden('#output-path'));
    assert.ok(await page.isHidden('.settings-output .output-folder-actions'));

    await page.click('#export-presets [data-preset-id="1"]');
    assert.equal(await transform(page, 'convert'), 'Flip Horizontal');
    await edit(page, 'convert', 'flipVertical');
    assert.equal(await transform(page, 'convert'), '180°');
    await togglePreset(page, 1);
    await page.click('#export-presets [data-preset-id="2"]');
    assert.equal(await transform(page, 'convert'), '90° Right · Flip Horizontal');
    assert.deepEqual(await orientations(page), ['transpose']);
    assert.ok(await page.isHidden('#preset-directories'));
    assert.ok(await page.isVisible('.settings-output .output-folder-actions'));
    assert.equal(await page.innerText('#output-path'), '/Users/oli/Pictures/Exports');

    await page.click('#convert-button');
    await page.waitForSelector('.preview-result');
    assert.equal(await transform(page, 'convert'), '90° Right · Flip Horizontal');
    await page.click('#convert-button');
    await page.waitForSelector('#action-show-output-button:not([hidden])');
    const attempts = await page.evaluate(() =>
        window.__BULKPIXEL_TEST_COMMANDS__
            .filter(call => call.command === 'bulk_convert_images')
            .map(call => call.args.request.transform)
    );
    assert.deepEqual(attempts, ['transpose', 'transpose']);
    assert.equal(await transform(page, 'convert'), '90° Right');
    assert.deepEqual(await orientations(page), ['rotate90']);
    await togglePreset(page, 2);
    await page.click('#export-presets [data-preset-id="1"]');
    assert.equal(await transform(page, 'convert'), '180°');
    await togglePreset(page, 2);
    assert.equal(await transform(page, 'convert'), '90° Left');
    await togglePreset(page, 1);
    assert.equal(await transform(page, 'convert'), '90° Right');
    await togglePreset(page, 1);
    assert.equal(await transform(page, 'convert'), '90° Left');
});
