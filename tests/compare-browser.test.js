import assert from 'node:assert/strict';
import test from 'node:test';
import { appBrowser, emitAppEvent } from './support/app-browser.mjs';

// Exercise the real wire decoder including responses that omit Before.
// Delay individual replies explicitly so the tests never race an encoder.
function initialize() {
    const invoke = window.__TAURI__.core.invoke;
    window.calls = [];
    window.clears = 0;
    window.pending = [];
    window.__TAURI__.dialog.open = async () => ['/fixtures/first.webp'];
    window.__TAURI__.core.invoke = async (command, args) => {
        if (command === 'clear_compare_preview') {
            window.clears++;
            return;
        }
        if (command === 'compare_preview_current') return !window.stale;
        if (command !== 'compare_preview') return invoke(command, args);
        const { request } = args;
        window.calls.push(request);
        if (window.delay) await new Promise((resolve, reject) => window.pending.push({ resolve, reject }));
        const width = 64,
            height = 48;
        const hasReference = request.knownReferenceId === null;
        const header = new TextEncoder().encode(
            JSON.stringify({
                width,
                height,
                inputBytes: 1024,
                outputBytes: request.format === 'png' ? 2048 : 512,
                ssim: window.ssimError ? null : request.format === 'png' ? 1 : -0.02461,
                ssimError: window.ssimError,
                referenceId: 1,
                hasReference,
            })
        );
        const plane = width * height * 4;
        const result = new Uint8Array(4 + header.length + plane * (hasReference ? 2 : 1));
        new DataView(result.buffer).setUint32(0, header.length, true);
        result.set(header, 4);
        result.fill(255, 4 + header.length);
        for (let i = result.length - plane; i < result.length; i += 4) result[i] = request.quality;
        return result.buffer;
    };
}

const navigate = (page, view) => page.click('[data-view="' + view + '"]');
const ready = page => page.waitForSelector('#compare-apply:enabled');
const text = (page, selector) => page.locator(selector).textContent();
const quality = (page, value) => page.locator('#compare-quality').fill(String(value));
const last = page => page.evaluate(() => window.calls.at(-1));

test('Compare imports into the shared queue, follows selection and applies only format and quality', async t => {
    const { page } = await appBrowser(t, { initialize });
    await navigate(page, 'compare');
    assert.ok(await page.isVisible('#compare-empty'));
    assert.ok(await page.isHidden('#compare-workspace'));
    assert.equal(await page.evaluate(() => window.calls.length), 0);
    await page.evaluate(() => {
        const open = window.__TAURI__.dialog.open;
        window.__TAURI__.dialog.open = async () => {
            window.__TAURI__.dialog.open = open;
            throw new Error('Unable to open the image picker.');
        };
    });
    await page.click('#compare-import');
    assert.ok(await page.isVisible('#compare-import-status'));
    assert.equal(await text(page, '#compare-import-status'), 'Unable to open the image picker.');
    await page.click('#compare-import');
    await ready(page);
    assert.ok(await page.isHidden('#compare-empty'));
    assert.equal(await text(page, '#compare-position'), '1 / 5');
    assert.equal(await text(page, '#compare-ssim'), '-0.0246');
    await page.focus('[aria-describedby="compare-tip"]');
    assert.ok(
        await page.$eval('#compare-tip', tip => {
            const rect = tip.getBoundingClientRect();
            const bounds = tip.closest('main').getBoundingClientRect();
            return rect.width > 0 && rect.left >= bounds.left && rect.right <= bounds.right;
        })
    );
    assert.equal(await text(page, '#compare-change'), '−50.0%');
    await navigate(page, 'convert');
    await page.locator('.image-info-button').nth(3).click();
    await page.click('#image-inspector-close');
    await page.fill('#width-input', '523');
    await page.click('#filename-section summary');
    await page.fill('#prefix-input', 'keep-');
    await navigate(page, 'compare');
    await ready(page);
    assert.equal(await text(page, '#compare-position'), '4 / 5');
    assert.equal((await last(page)).resize.width, 523);
    assert.equal('outputDir' in (await last(page)), false);
    await page.selectOption('#compare-format', 'webp');
    await quality(page, 62);
    await ready(page);
    assert.equal((await last(page)).knownReferenceId, 1);
    await page.click('#compare-next');
    await ready(page);
    assert.equal((await last(page)).quality, 62);
    assert.equal(await page.isDisabled('#compare-next'), true);
    await page.click('#compare-previous');
    await page.selectOption('#compare-image', { index: 0 });
    await ready(page);
    assert.equal(await page.isDisabled('#compare-previous'), true);
    assert.equal((await last(page)).quality, 62);
    await navigate(page, 'convert');
    assert.equal(await page.inputValue('#quality-slider'), '100');
    assert.equal(await page.inputValue('#format-toggle input:checked'), 'jpeg');
    await navigate(page, 'compare');
    await ready(page);
    await quality(page, 76);
    await page.selectOption('#compare-format', 'avif');
    await ready(page);
    await page.click('#compare-apply');
    assert.ok(await page.isVisible('#convert-view'));
    assert.equal(await page.inputValue('#quality-slider'), '76');
    assert.equal(await page.inputValue('#format-toggle input:checked'), 'avif');
    assert.equal(await page.inputValue('#prefix-input'), 'keep-');
    assert.equal(await page.inputValue('#width-input'), '523');
    assert.equal(await page.locator('.preview-card').count(), 5);
    assert.equal(
        await page.evaluate(() =>
            window.__BULKPIXEL_TEST_COMMANDS__.some(({ command }) => /bulk_convert|save_preset/.test(command))
        ),
        false
    );
    await page.click('#remove-all-button');
    await emitAppEvent(page, 'navigate-view', 'compare');
    assert.ok(await page.isVisible('#compare-empty'));
});

test('Compare retains view controls across quality changes, skips encodes and handles PNG and unavailable SSIM', async t => {
    const { page } = await appBrowser(t, { initialize, scenario: 'convert' });
    await navigate(page, 'compare');
    await ready(page);
    const viewer = page.locator('#compare-viewer');
    const divider = page.locator('#compare-divider');
    assert.equal(await divider.getAttribute('aria-valuenow'), '50');
    for (const zoom of ['100', '200', '400']) {
        await page.selectOption('#compare-zoom', zoom);
        assert.equal(await viewer.getAttribute('data-zoom'), zoom);
    }
    await divider.press('Shift+ArrowLeft');
    assert.equal(await divider.getAttribute('aria-valuenow'), '40');
    await page.click('#compare-mode [value="side"] + span');
    assert.ok(await divider.isHidden());
    await viewer.focus();
    await page.keyboard.down('Space');
    assert.equal(await viewer.getAttribute('data-before'), '');
    await page.keyboard.up('Space');
    assert.equal(await viewer.getAttribute('data-before'), null);
    await page.keyboard.down('Space');
    await page.focus('#compare-quality');
    assert.equal(await viewer.getAttribute('data-before'), null);
    await page.keyboard.up('Space');
    await page.keyboard.down('Space');
    assert.equal(await viewer.getAttribute('data-before'), null);
    await page.keyboard.up('Space');
    assert.equal(await page.evaluate(() => window.calls.length), 1);
    await quality(page, 35);
    await ready(page);
    assert.equal(await viewer.getAttribute('data-zoom'), '400');
    assert.equal(await viewer.getAttribute('data-mode'), 'side');
    await page.click('#compare-mode [value="slider"] + span');
    assert.equal(await divider.getAttribute('aria-valuenow'), '40');
    await page.click('#compare-next');
    await ready(page);
    assert.equal(await viewer.getAttribute('data-zoom'), 'fit');
    await page.selectOption('#compare-format', 'png');
    await ready(page);
    assert.ok(await page.isDisabled('#compare-quality'));
    assert.equal(await text(page, '#compare-change'), '+100.0%');
    assert.equal(await text(page, '#compare-ssim'), '1.0000');
    await page.evaluate(() => {
        window.ssimError = 'dimensions';
    });
    await page.click('#compare-next');
    await ready(page);
    assert.equal(await text(page, '#compare-ssim'), '—');
    assert.match(await text(page, '#compare-reason'), /11 to 16,384/);
    assert.ok(await viewer.isVisible());
    await page.click('#compare-apply');
    assert.equal(await page.inputValue('#quality-slider'), '100');
    assert.equal(await page.inputValue('#format-toggle input:checked'), 'png');
});

test('Compare coalesces rapid input and ignores superseded successes and errors across view changes', async t => {
    const { page } = await appBrowser(t, { initialize, scenario: 'convert' });
    await navigate(page, 'compare');
    await ready(page);
    await page.evaluate(() => {
        window.delay = true;
        const control = document.querySelector('#compare-quality');
        for (let i = 1; i <= 80; i++) {
            control.value = String(i);
            control.dispatchEvent(new Event('input'));
        }
        if (window.calls.length !== 1) throw new Error('input was not debounced');
        control.dispatchEvent(new Event('change'));
        if (window.calls.length !== 2) throw new Error('release did not flush');
    });
    assert.equal((await last(page)).quality, 80);
    assert.ok(await page.isDisabled('#compare-apply'));
    assert.ok(await page.isVisible('#compare-status'));
    for (let i = 0; i < 3; i++) await page.click('#compare-next');
    await page.selectOption('#compare-format', 'webp');
    assert.equal(await page.evaluate(() => window.calls.length), 2);
    await page.evaluate(() => window.pending.shift().resolve());
    await page.waitForFunction(() => window.calls.length === 3);
    assert.equal((await last(page)).format, 'webp');
    assert.match((await last(page)).path, /razer.png$/);
    assert.equal(await text(page, '#compare-ssim'), '—');
    await page.selectOption('#compare-format', 'avif');
    await page.evaluate(() => window.pending.shift().reject('stale'));
    await page.waitForFunction(() => window.calls.length === 4);
    assert.doesNotMatch(await text(page, '#compare-status'), /stale/);
    await page.evaluate(() => window.pending.shift().reject('decoding failed'));
    await page.waitForSelector('#compare-status[role="alert"]');
    assert.equal(await text(page, '#compare-status'), 'decoding failed');
    assert.ok(await page.isDisabled('#compare-apply'));
    await page.click('#compare-previous');
    await navigate(page, 'settings');
    assert.equal(await page.locator('#compare-viewer canvas').count(), 0);
    await navigate(page, 'compare');
    await page.evaluate(() => {
        window.delay = false;
        window.pending.shift().reject('late');
    });
    await ready(page);
    assert.equal(await page.evaluate(() => window.clears), 1);
    assert.equal((await last(page)).knownReferenceId, null);
    assert.equal(await text(page, '#compare-status'), '');
    await page.evaluate(() => {
        window.stale = true;
    });
    await page.click('#compare-apply');
    await ready(page);
    assert.ok(await page.isVisible('#compare-view'));
    assert.match(await text(page, '#compare-status'), /source changed/);
});

test('German Compare fits 640 × 640 in dark mode, reads saved multi presets and protects single drafts', async t => {
    const { page } = await appBrowser(t, { initialize, scenario: 'convert', colorScheme: 'dark' });
    await navigate(page, 'settings');
    await page.click('.oj-app-settings input[value="de"] + span');
    await navigate(page, 'convert');
    const trigger = '#convert-presets .oj-multiselect-trigger';
    await page.click(trigger);
    await page.click('#convert-presets input[value="1"]');
    await page.keyboard.press('Escape');
    await page.fill('#quality-slider', '43');
    await navigate(page, 'compare');
    await ready(page);
    assert.equal((await last(page)).quality, 43);
    await quality(page, 60);
    await ready(page);
    await page.click('#compare-apply');
    assert.equal(await page.inputValue('#quality-slider'), '60');
    await page.click(trigger);
    await page.click('#convert-presets input[value="2"]');
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 640, height: 640 });
    await navigate(page, 'compare');
    await page.waitForSelector('#compare-viewer[data-ready]');
    assert.equal((await last(page)).quality, 86);
    assert.equal(await text(page, '[data-view="compare"] span'), 'Vergleichen');
    assert.equal(await text(page, '#compare-apply'), 'Für Stapel übernehmen');
    assert.equal(await text(page, '#compare-ssim'), '-0,0246');
    assert.ok(await page.isVisible('#compare-hint'));
    assert.ok(await page.isDisabled('#compare-apply'));
    await page.selectOption('#compare-preset', '2');
    await page.waitForFunction(() => document.querySelector('#compare-ssim').textContent === '1,0000');
    assert.equal((await last(page)).resize.width, 1080);
    assert.ok(await page.isDisabled('#compare-apply'));
    for (let i = 0; i < 2; i++) {
        assert.ok(
            await page.$eval(
                '#compare-view',
                el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1
            )
        );
        await page.click('[data-oj-sidebar-toggle]');
        await page.evaluate(() => Promise.all(document.getAnimations().map(a => a.finished)));
    }
    await navigate(page, 'convert');
    await page.click('#export-presets button[data-preset-id="2"]');
    assert.equal(await page.inputValue('#quality-slider'), '60');
});
