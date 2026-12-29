import assert from 'node:assert/strict';
import test from 'node:test';
import { appBrowser, emitAppEvent } from './support/app-browser.mjs';

const section = name => '#' + name + '-section > summary';
const operation = name => '#convert-transform [data-operation="' + name + '"]';
const summary = (page, name) => page.textContent('#' + name + '-summary');
const dimensions = page => Promise.all(['width', 'height'].map(axis => page.inputValue('#' + axis + '-input')));

async function expectSections(page, states) {
    await page.waitForFunction(expected => {
        const headers = [...document.querySelectorAll('.settings-scroll details > summary')];
        return (
            headers.length === expected.length &&
            headers.every(
                (header, i) =>
                    header.parentElement.open === expected[i] &&
                    header.getAttribute('aria-expanded') === String(expected[i]) &&
                    document.getElementById(header.getAttribute('aria-controls')) === header.nextElementSibling
            )
        );
    }, states);
}

test('independent keyboard disclosures persist, summarize edits and expose collapsed errors', async t => {
    const app = await appBrowser(t, { scenario: 'convert', persist: true });
    const page = app.page;
    assert.equal(await page.textContent('#settings-title'), 'Export Settings');
    await expectSections(page, [true, false, false, false]);
    assert.equal(await summary(page, 'crop'), 'Original');
    assert.equal(await summary(page, 'transform'), 'Original');
    assert.equal(await summary(page, 'filename'), 'Original');
    await page.focus(section('transform'));
    await page.keyboard.press('Space');
    await expectSections(page, [true, true, false, false]);
    await page.focus(section('crop'));
    await page.keyboard.press('Enter');
    await expectSections(page, [true, true, true, false]);
    await page.focus(section('filename'));
    await page.keyboard.press('Enter');
    await expectSections(page, [true, true, true, true]);
    await page.click('#prefix-input');
    await page.fill('#prefix-input', '_web');
    await page.click('#filename-toggle [value="postfix"] + span');
    await page.click(section('filename'));
    assert.equal(await summary(page, 'filename'), 'Postfix · _web');
    await page.click('#format-toggle [value="png"] + span');
    await page.fill('#width-input', '1600');
    await page.click(section('conversion'));
    await expectSections(page, [false, true, true, false]);
    assert.equal(await summary(page, 'conversion'), 'PNG · 1600 px · Lossless');
    assert.ok(await page.isDisabled('#quality-slider'));
    await page.click(operation('rotate90'));
    await page.click(operation('flipHorizontal'));
    await page.click(section('transform'));
    assert.equal(await summary(page, 'transform'), '90° Right · Flip Horizontal');
    await page.click(section('conversion'));
    await page.click('#width-input');
    await page.fill('#width-input', '0');
    await page.click(section('conversion'));
    await expectSections(page, [false, false, true, false]);
    assert.match(await summary(page, 'conversion'), /Width must be between 1 and 9999/);
    assert.equal(await page.textContent('#status-text'), await summary(page, 'conversion'));
    assert.ok(await page.isDisabled('#convert-button'));
    await page.click(section('filename'));
    await expectSections(page, [false, false, true, true]);
    assert.equal(await page.inputValue('#prefix-input'), '_web');
    await expectSections(await app.restart(), [false, false, true, true]);
});

test('preview reuses loaded thumbnails, tracks rotated dimensions and preserves explicit settings on reset', async t => {
    const { page } = await appBrowser(t, {
        scenario: 'convert',
        width: 1680,
        initialize: () => {
            const invoke = window.__TAURI__.core.invoke;
            window.__TAURI__.core.invoke = async (command, args) => {
                const response = await invoke(command, args);
                if (command === 'probe_images_command' && args.paths.includes('/portrait.png')) {
                    const image = response.loaded[0];
                    return {
                        loaded: [
                            {
                                ...image,
                                path: '/portrait.png',
                                name: 'portrait.png',
                                width: 400,
                                height: 600,
                                previewDataUrl:
                                    'data:image/svg+xml,' +
                                    encodeURIComponent(
                                        '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="60"><rect width="20" height="60"/></svg>'
                                    ),
                            },
                        ],
                        rejected: [],
                    };
                }
                return response;
            };
        },
    });
    const sources = await page.$$('.thumb-wrap img');
    await page.click(section('transform'));
    await page.click(operation('rotate90'));
    assert.deepEqual(await dimensions(page), ['720', '1280']);
    for (const img of sources) {
        assert.ok(await img.evaluate(node => node.isConnected && node.classList.contains('swapped-axes')));
    }
    assert.equal(
        await page.evaluate(
            () => window.__BULKPIXEL_TEST_COMMANDS__.filter(c => c.command === 'probe_images_command').length
        ),
        1
    );
    await emitAppEvent(page, 'opened-files', ['/portrait.png']);
    await page.waitForSelector('.preview-card:nth-child(6)[data-transform="rotate90"]');
    assert.match(await page.textContent('.preview-card:last-child .preview-subtitle'), /600 × 400/);
    await page.click('.image-info-button');
    await page.waitForSelector('.image-inspector-section');
    const info = await page.innerText('#image-inspector');
    assert.match(info, /Original dimensions\s+1280 × 720/);
    assert.match(info, /Transformed dimensions\s+720 × 1280/);
    assert.ok(await page.isVisible('.inspector-thumbnail .swapped-axes'));
    await page.click('#resize-mode-toggle [value="none"] + span');
    await page.click(operation('rotate90'));
    assert.deepEqual(await dimensions(page), ['1280', '720']);
    await page.click(operation('rotate90'));
    assert.deepEqual(await dimensions(page), ['720', '1280']);
    await page.click('#resize-mode-toggle [value="height"] + span');
    await page.fill('#height-input', '800');
    assert.deepEqual(await dimensions(page), ['450', '800']);
    await page.click('#format-toggle [value="webp"] + span');
    await page.press('#quality-slider', 'ArrowLeft');
    await page.click(section('filename'));
    await page.click('#prefix-input');
    await page.fill('#prefix-input', 'batch_');
    const path = await page.textContent('#output-path');
    await page.click(operation('reset'));
    assert.deepEqual(await dimensions(page), ['1422', '800']);
    assert.equal(await page.inputValue('#prefix-input'), 'batch_');
    assert.equal(await page.textContent('#output-path'), path);
    assert.equal(await summary(page, 'conversion'), 'WebP · 800 px · 99%');
    assert.equal(await page.locator('.preview-card[data-transform="identity"]').count(), 6);
    assert.ok(await page.isDisabled(operation('reset')));
    assert.equal(await page.locator('.inspector-thumbnail .swapped-axes').count(), 0);
});

for (const language of ['en', 'de']) {
    test('fixed output, queue and inspector at desktop and minimum sizes in ' + language, async t => {
        const german = language === 'de';
        const { page } = await appBrowser(t, {
            scenario: 'convert',
            colorScheme: german ? 'dark' : 'light',
            initialize: () => {
                const invoke = window.__TAURI__.core.invoke;
                window.__TAURI__.core.invoke = async (command, args) => {
                    const result = await invoke(command, args);
                    if (command === 'get_default_output_directory') return '/Volumes/' + 'Long directory/'.repeat(20);
                    if (command === 'probe_images_command') {
                        const first = result.loaded[0];
                        result.loaded = Array.from({ length: 16 }, (_, i) => ({
                            ...first,
                            path: '/image-' + i + '.png',
                        }));
                    }
                    return result;
                };
            },
        });
        if (german) {
            await page.click('#app-settings-trigger');
            await page.click('.oj-app-settings input[value="de"] + span');
            await page.click('[data-view="convert"]');
        }
        await page.emulateMedia({ reducedMotion: 'reduce' });
        assert.equal(await page.textContent('#settings-title'), german ? 'Exporteinstellungen' : 'Export Settings');
        assert.equal(await page.getAttribute('html', 'data-oj-theme'), german ? 'dark' : 'light');
        await page.click(section('transform'));
        await page.click(section('crop'));
        await page.click(section('filename'));
        await expectSections(page, [true, true, true, true]);
        assert.equal(
            await page.$eval('#transform-section summary i', n => getComputedStyle(n).transitionDuration),
            '0s'
        );
        const label = german ? '90° nach links drehen' : 'Rotate 90° Left';
        await page.focus(operation('rotate270'));
        assert.equal(await page.getAttribute(operation('rotate270'), 'aria-label'), label);
        await page.waitForFunction(
            text => [...document.querySelectorAll('[role=tooltip]')].some(n => !n.hidden && n.textContent === text),
            label
        );
        await page.keyboard.press('Enter');
        assert.equal(await summary(page, 'transform'), german ? '90° links' : '90° Left');
        await page.keyboard.press('Escape');
        for (const [width, height] of [
            [1440, 1000],
            [1280, 800],
            [1024, 768],
            [640, 640],
        ]) {
            await page.setViewportSize({ width, height });
            const layout = await page.evaluate(() => {
                const select = selector => document.querySelector(selector);
                const queue = select('#preview-list');
                const middle = select('.settings-scroll');
                const output = select('.settings-output');
                const path = select('#output-path');
                const bounds = node => node.getBoundingClientRect();
                const top = node => bounds(node).top;
                const bottom = node => bounds(node).bottom;
                queue.scrollTop = 0;
                middle.scrollTop = 0;
                const start = top(output);
                const header = top(select('#settings-title'));
                middle.scrollTop = middle.scrollHeight;
                const offset = middle.scrollTop;
                const independent = offset > 0 && queue.scrollTop === 0;
                queue.scrollTop = queue.scrollHeight;
                const thumbs = [...queue.querySelectorAll('img')];
                return {
                    independent: independent && queue.scrollTop > 0 && middle.scrollTop === offset,
                    anchored: start === top(output) && header === top(select('#settings-title')),
                    separated:
                        bottom(middle) <= top(output) &&
                        bottom(output) <= top(select('#convert-action-bar')) &&
                        bottom(select('#prefix-input')) <= top(output) &&
                        top(select('#prefix-input')) >= top(middle) &&
                        bottom(select('#convert-action-bar')) <= innerHeight,
                    fits: [queue, middle, output, select('.settings-panel'), select('.upload-panel')].every(
                        n => n.scrollWidth <= n.clientWidth && n.clientHeight > 0
                    ),
                    truncated: path.scrollWidth > path.clientWidth && path.title === path.textContent,
                    thumbnails: thumbs.every(img => {
                        const box = bounds(img.parentElement);
                        return (
                            getComputedStyle(img).objectFit === 'contain' &&
                            Math.abs(box.width - bounds(img).width) <= 1 &&
                            Math.abs(box.height - bounds(img).height) <= 1
                        );
                    }),
                };
            });
            assert.deepEqual(
                layout,
                { independent: true, anchored: true, separated: true, fits: true, truncated: true, thumbnails: true },
                width + '×' + height
            );
            await page.click('#prefix-input');
            await page.fill('#prefix-input', 'long-'.repeat(60));
            await page.click(operation('flipHorizontal'));
            await page.click('.image-info-button');
            await page.waitForSelector('.image-inspector-section');
            assert.ok(await page.isVisible('.image-inspector-hero'));
            await page.click('#image-inspector-close');
            await page.click('#show-output-folder-button');
        }
    });
}
