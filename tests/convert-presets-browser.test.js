import assert from 'node:assert/strict';
import test from 'node:test';
import { appBrowser, emitAppEvent } from './support/app-browser.mjs';

const trigger = '#convert-presets .oj-multiselect-trigger';
const search = '#convert-presets input[type="search"]';
const reset = '#convert-presets .oj-multiselect-panel button';
const choice = id => `#convert-presets input[type="checkbox"][value="${id}"]`;
const text = (page, selector) => page.$eval(selector, node => node.textContent.trim());
const value = (page, selector) => page.$eval(selector, node => node.value);
const panelBounds = page => page.$$eval('.settings-panel, .upload-panel', panels =>
    panels.map(panel => panel.getBoundingClientRect().toJSON())
);

test('Convert keeps the picker open and restores single and custom drafts across 0 → 1 → n → 1 → 0', async t => {
    const { page } = await appBrowser(t, { scenario: 'convert' });
    const bounds = await panelBounds(page);
    const imageCount = (await page.$$('.preview-card')).length;
    await page.click('#filename-section summary');
    await page.click('#prefix-input');
    await page.type('#prefix-input', 'manual-');
    assert.equal(await value(page, '#prefix-input'), 'manual-');
    assert.equal(await text(page, trigger), 'Custom');
    await page.click(trigger);
    assert.deepEqual(await page.$$eval('#convert-presets input[type="checkbox"]', nodes => nodes.map(n => n.value)), ['1', '2', '3']);
    await page.type(search, 'weB');
    assert.equal(await page.$$eval('.oj-multiselect-option:not([hidden])', nodes => nodes.length), 1);
    await page.click(choice(1));
    assert.equal(await value(page, search), 'weB');
    assert.equal(await text(page, trigger), 'Website WEBP');
    await page.press(search, 'Escape');
    assert.equal(await value(page, '#width-input'), '1600');
    await page.locator('#prefix-input').fill('-web-draft');
    assert.equal(await text(page, trigger), 'Website WEBP');
    await page.click(trigger);
    await page.$eval(search, input => input.select());
    await page.keyboard.press('Backspace');
    assert.equal(await value(page, search), '');
    assert.equal(await page.$$eval('.oj-multiselect-option:not([hidden])', nodes => nodes.length), 3);
    await page.click(choice(2));
    await page.click(choice(3));
    assert.equal(await page.$eval(trigger, node => node.ariaExpanded), 'true');
    assert.equal(await text(page, trigger), '3 presets selected');
    assert.equal(await page.$eval('#conversion-fields', node => node.getClientRects().length), 0);
    assert.deepEqual(await panelBounds(page), bounds);
    await page.press(search, 'Escape');
    const cards = await page.$$eval('.export-preset', nodes => nodes.map(n => n.innerText));
    assert.equal(cards.length, 3);
    assert.match(cards[0], /Website WEBP.*WEBP · Width 1600 px · Q86.*Postfix -web.*Pictures\/Exports/s);
    assert.doesNotMatch(cards[0], /draft/);
    assert.match(cards[1], /Lossless.*Prefix social-/s);
    assert.match(cards[2], /Original size/);
    assert.equal(await text(page, '#status-text'), `${imageCount} images × 3 presets`);
    assert.equal(await text(page, '#status-meta'), `${imageCount * 3} files will be created`);
    assert.equal(await text(page, '#convert-button'), `Convert ${imageCount * 3} Files`);
    await page.click('#export-presets button[data-preset-id="2"]');
    await page.click('#export-presets button[data-preset-id="3"]');
    assert.equal(await value(page, '#prefix-input'), '-web-draft');
    assert.equal(await text(page, '#convert-button'), `Convert ${imageCount} Images`);
    await page.click(trigger);
    assert.equal(await page.$eval(choice(2), n => n.checked), false);
    await page.click(reset);
    assert.equal(await value(page, '#prefix-input'), 'manual-');
    assert.equal(await text(page, trigger), 'Custom');
    await page.click(choice(1));
    assert.equal(await value(page, '#prefix-input'), '-web');
    await page.press(search, 'Escape');
    await page.click('#preset-default');
    assert.equal(await text(page, trigger), 'Custom');
    assert.equal(await value(page, '#prefix-input'), '');
    assert.equal(await page.$eval('#format-toggle input:checked', n => n.dataset.format), 'jpeg');
    assert.deepEqual(await panelBounds(page), bounds);
});

test('multi-export sends only original paths and IDs, tracks progress, and shows every result', async t => {
    const { page } = await appBrowser(t, {
        scenario: 'convert', colorScheme: 'dark', width: 1100, height: 650,
        initialize: () => {
            localStorage.setItem('bulkpixel-language', 'de');
            const invoke = window.__TAURI__.core.invoke;
            window.__TAURI__.core.invoke = (command, args) => {
                if (command !== 'bulk_convert_presets') return invoke(command, args);
                window.batch = args;
                return new Promise(resolve => {
                    window.finishBatch = () => resolve({
                        results: args.images.flatMap(({ path }) => [
                            { inputPath: path, presetName: 'Website WEBP', success: true, outputName: 'export.webp', convertedSize: 1024 },
                            { inputPath: path, presetName: 'Social PNG', success: false, message: 'File system error: denied' },
                        ]),
                        summary: { successCount: args.images.length, failureCount: args.images.length },
                    });
                });
            };
        },
    });
    const count = (await page.$$('.preview-card')).length;
    await page.click(trigger);
    await page.click(choice(1));
    await page.click(choice(2));
    await page.press(search, 'Escape');
    assert.equal(await text(page, trigger), '2 Vorlagen ausgewählt');
    assert.equal(await text(page, '#export-preview-title'), 'Exportvorschau');
    assert.equal(await text(page, '#convert-button'), `${count * 2} Dateien konvertieren`);
    await page.click('#convert-button');
    await page.waitForFunction(() => window.batch);
    const args = await page.evaluate(() => window.batch);
    assert.deepEqual(Object.keys(args).sort(), ['images', 'presetIds']);
    assert.deepEqual(args.presetIds, [1, 2]);
    assert.equal(new Set(args.images.map(i => i.path)).size, count);
    await emitAppEvent(page, 'preset-conversion-progress', 3);
    assert.match(await text(page, '#status-text'), new RegExp(`3 von ${count * 2}$`));
    assert.equal(await page.$eval(trigger, n => n.disabled), false);
    await page.evaluate(() => window.finishBatch());
    await page.waitForSelector('#convert-button:enabled');
    assert.equal((await page.$$('.preview-result')).length, count * 2);
    assert.match(await text(page, '.preview-card'), /Website WEBP.*Social PNG · Dateisystemfehler: denied/s);
    assert.equal(await text(page, '#status-text'), `${count} von ${count * 2} Dateien erstellt · ${count} fehlgeschlagen`);
    assert.equal(await page.evaluate(() => window.__BULKPIXEL_TEST_EVENTS__.get('preset-conversion-progress').size), 0);
});

test('conflicts disable conversion, and a backend rejection leaves the selection editable', async t => {
    const { page } = await appBrowser(t, {
        scenario: 'convert',
        initialize: () => {
            const invoke = window.__TAURI__.core.invoke;
            window.__TAURI__.core.invoke = async (command, args) => {
                if (command === 'bulk_convert_presets') throw new Error('Output file would be written more than once: test.webp');
                const result = await invoke(command, args);
                if (command === 'list_presets') result[2].filenameComponent = '';
                return result;
            };
        },
    });
    await page.click(trigger);
    await page.click(choice(1));
    await page.click(choice(3));
    assert.match(await text(page, '#status-text'), /Archive AVIF.*no prefix or postfix/);
    assert.equal(await page.$eval('#convert-button', n => n.disabled), true);
    await page.click(choice(3));
    await page.click(choice(2));
    await page.press(search, 'Escape');
    await page.click('#convert-button');
    await page.waitForFunction(() => document.querySelector('#status-text').textContent.includes('test.webp'));
    await page.click(trigger);
    await page.click(reset);
    assert.equal(await text(page, trigger), 'Custom');
    assert.equal(await page.$eval('#convert-button', n => n.disabled), false);
});

test('stacked panels retain their size and hidden fields are inert during multi-selection', async t => {
    const { page } = await appBrowser(t, { scenario: 'convert', width: 760, height: 620 });
    const dimensions = () => page.$eval('.settings-panel', panel => [panel.offsetWidth, panel.offsetHeight]);
    const original = await dimensions();
    await page.click(trigger);
    await page.click(choice(1));
    await page.click(choice(2));
    await page.press(search, 'Escape');
    assert.deepEqual(await dimensions(), original);
    assert.equal(await page.$eval('#conversion-fields', n => n.inert && !n.checkVisibility({ visibilityProperty: true })), true);
    assert.equal(await page.$eval('#export-preview', n => n.clientHeight > 0 && n.scrollWidth <= n.clientWidth), true);
    await page.click('#export-presets button');
    assert.deepEqual(await dimensions(), original);
    assert.equal(await page.$eval('#conversion-fields', n => n.inert), false);
});

test('single-preset overrides last for one successful export and Finder opens the actual destination', async t => {
    const { page } = await appBrowser(t, {
        scenario: 'convert',
        initialize: () => {
            window.__TAURI__.dialog.open = async () => '/temporary';
            const invoke = window.__TAURI__.core.invoke;
            window.__TAURI__.core.invoke = async (command, args) => {
                if (command !== 'bulk_convert_images') return invoke(command, args);
                window.single = args.request;
                return {
                    results: args.request.images.map(({path}) => ({ inputPath: path, success: true, outputName: 'out.webp' })),
                    summary: { successCount: args.request.images.length, failureCount: 0 },
                };
            };
        },
    });
    await page.click(trigger);
    await page.click(choice(1));
    await page.press(search, 'Escape');
    await page.click('#filename-section summary');
    await page.locator('#prefix-input').fill('-web-once');
    await page.click('#choose-folder-button');
    await page.click('#convert-button');
    await page.waitForSelector('#action-show-output-button:not([hidden])');
    const request = await page.evaluate(() => window.single);
    assert.equal(request.filenameComponent, '-web-once');
    assert.equal(request.outputDir, '/temporary');
    assert.equal(await value(page, '#prefix-input'), '-web');
    assert.equal(await text(page, '#output-path'), '/Users/oli/Pictures/Exports');
    await page.click('#action-show-output-button');
    const commands = await page.evaluate(() => window.__BULKPIXEL_TEST_COMMANDS__);
    assert.equal(commands.find(c => c.command === 'show_in_finder').args.path, '/temporary');
    assert.equal(commands.some(c => c.command === 'save_preset'), false);
});
