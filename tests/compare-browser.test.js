import assert from 'node:assert/strict';
import test from 'node:test';
import { appBrowser, emitAppEvent } from './support/app-browser.mjs';

// Exercise the real wire decoder including responses that omit Before.
// Delay individual replies explicitly so the tests never race an encoder.
function initialize() {
    const invoke = window.__TAURI__.core.invoke;
    window.calls = [];
    window.checks = [];
    window.clears = 0;
    window.pending = [];
    window.__TAURI__.dialog.open = async () => ['/fixtures/first.webp'];
    window.__TAURI__.core.invoke = async (command, args) => {
        if (command === 'clear_compare_preview') {
            window.clears++;
            return;
        }
        if (command === 'compare_preview_current') {
            window.checks.push(args.referenceId);
            return !window.stale;
        }
        if (command === 'probe_images_command' && window.singleName) {
            const result = await invoke(command, args);
            return { ...result, loaded: [{ ...result.loaded[0], name: window.singleName }] };
        }
        if (command === 'list_presets') {
            const presets = await invoke(command, args);
            return [...presets, { ...presets[0], id: 4, name: 'Legacy', width: null, filenameComponent: 'legacy-' }];
        }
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
                referenceId: window.referenceId ?? 1,
                hasReference,
                ...window.measurements,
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
const format = (page, value) => page.click(`#compare-format [value="${value}"] + span`);
const summary = page => page.locator('#compare-summary').innerText();

async function checkTooltip(page) {
    const info = page.locator('[aria-describedby="compare-tip"]');
    const tip = page.locator('#compare-tip');
    await info.hover();
    await tip.waitFor({ state: 'visible' });
    await page.mouse.move(0, 0);
    await tip.waitFor({ state: 'hidden' });
    await info.focus();
    await tip.waitFor({ state: 'visible' });
    assert.ok(
        await tip.evaluate(el => {
            const rect = el.getBoundingClientRect();
            const bounds = document.querySelector('#compare-view').getBoundingClientRect();
            return (
                rect.width > 0 &&
                rect.left >= bounds.left &&
                rect.right <= bounds.right &&
                rect.top >= 0 &&
                rect.bottom <= innerHeight
            );
        })
    );
    await page.focus('#compare-apply');
    await tip.waitFor({ state: 'hidden' });
}

async function checkMinimumWindow(page) {
    await page.setViewportSize({ width: 640, height: 640 });
    for (const expanded of ['true', 'false']) {
        assert.equal(await page.getAttribute('[data-oj-sidebar-toggle]', 'aria-expanded'), expanded);
        assert.ok(
            await page.$eval(
                '#compare-view',
                el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1
            )
        );
        for (const selector of ['#compare-toggle', '#compare-apply', '#compare-viewer']) {
            const box = await page.locator(selector).boundingBox();
            assert.ok(
                box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 640 && box.y + box.height <= 640,
                selector
            );
        }
        await page.click('[data-oj-sidebar-toggle]');
        await page.evaluate(() => Promise.all(document.getAnimations().map(a => a.finished)));
    }
}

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
    assert.ok(await page.isVisible('#compare-image'));
    assert.equal(await summary(page), '5 images · JPEG · Quality 100');
    assert.equal(await page.locator('#compare-apply').innerText(), 'Apply Settings');
    assert.equal(await text(page, '#compare-ssim'), '-0.0246');
    await checkTooltip(page);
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
    await format(page, 'webp');
    await quality(page, 62);
    await ready(page);
    assert.equal((await last(page)).knownReferenceId, 1);
    await page.click('#compare-next');
    await ready(page);
    assert.equal((await last(page)).quality, 62);
    assert.equal(await summary(page), '5 images · WEBP · Quality 62');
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
    await format(page, 'avif');
    await ready(page);
    assert.equal(await summary(page), '5 images · AVIF · Quality 76');
    await page.click('#compare-apply');
    assert.deepEqual(await page.evaluate(() => window.checks), [1]);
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

test('one image needs no navigation and settings can be toggled without encoding', async t => {
    const { page } = await appBrowser(t, { initialize, width: 1280, height: 800 });
    const filename = 'comparison-'.repeat(14) + 'photo.webp';
    await page.evaluate(name => {
        window.singleName = name;
    }, filename);
    await navigate(page, 'compare');
    await page.click('#compare-import');
    await ready(page);
    const name = page.locator('#compare-filename');
    assert.ok(await name.isVisible());
    assert.equal(await name.textContent(), filename);
    assert.equal(await name.getAttribute('title'), filename);
    assert.equal(await name.evaluate(el => getComputedStyle(el).textOverflow), 'ellipsis');
    for (const id of ['previous', 'next', 'position', 'image']) assert.ok(await page.isHidden('#compare-' + id));
    assert.equal(await summary(page), '1 image · JPEG · Quality 100');
    const toggle = page.locator('#compare-toggle');
    const panel = page.locator('#compare-settings');
    const viewer = page.locator('#compare-viewer');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.ok(await panel.isVisible());
    const preview = await page.locator('#compare-preview.oj-panel').boundingBox();
    const settings = await panel.boundingBox();
    const bar = await page.locator('#compare-workspace .action-bar').boundingBox();
    assert.ok(settings.width >= 310 && settings.width <= 365);
    assert.equal(preview.y, settings.y);
    assert.equal(preview.height, settings.height);
    assert.equal(bar.x, preview.x);
    assert.equal(bar.x + bar.width, settings.x + settings.width);
    assert.ok(bar.y > preview.y + preview.height);
    const width = (await viewer.boundingBox()).width;
    await toggle.press('Space');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.ok(await panel.isHidden());
    assert.ok((await viewer.boundingBox()).width > width);
    assert.equal(await viewer.getAttribute('data-before'), null);
    await toggle.press('Enter');
    assert.ok(await panel.isVisible());
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    await checkMinimumWindow(page);
    await checkTooltip(page);
    assert.equal(await page.evaluate(() => window.calls.length), 1);
    for (const value of ['webp', 'avif', 'png', 'jpeg']) {
        await format(page, value);
        await ready(page);
        assert.equal((await last(page)).format, value);
        assert.equal(await page.inputValue('#compare-format input:checked'), value);
        assert.equal(await page.isDisabled('#compare-quality'), value === 'png');
        const detail = value === 'png' ? 'Lossless' : 'Quality 100';
        assert.equal(await summary(page), `1 image · ${value.toUpperCase()} · ${detail}`);
    }
    await page.click('#compare-apply');
    assert.ok(await page.isVisible('#convert-view'));
    assert.equal(await page.locator('.preview-card').count(), 1);
});

test('Compare retains view controls across quality changes, skips encodes and handles PNG and unavailable SSIM', async t => {
    const { page } = await appBrowser(t, { initialize, scenario: 'convert' });
    await navigate(page, 'compare');
    await ready(page);
    const viewer = page.locator('#compare-viewer');
    const divider = page.locator('#compare-divider');
    assert.equal(await divider.getAttribute('aria-valuenow'), '50');
    await divider.dblclick();
    assert.equal(await viewer.getAttribute('data-zoom'), 'fit');
    for (const zoom of ['100', 'fit']) {
        const image = await viewer.locator('canvas').first().boundingBox();
        await page.mouse.dblclick(image.x + image.width * 0.1, image.y + image.height / 2);
        assert.equal(await viewer.getAttribute('data-zoom'), zoom);
        assert.equal(await page.getAttribute('#compare-' + zoom, 'aria-pressed'), 'true');
    }
    await page.click('#compare-100');
    assert.equal(await viewer.getAttribute('data-zoom'), '100');
    await page.click('#compare-fit');
    assert.equal(await viewer.getAttribute('data-zoom'), 'fit');
    const menu = page.locator('#compare-zoom-menu');
    await menu.press('Enter');
    assert.equal(await menu.getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    assert.equal(await menu.getAttribute('aria-expanded'), 'false');
    await menu.press('ArrowUp');
    await page.keyboard.press('Enter');
    assert.equal(await viewer.getAttribute('data-zoom'), '400');
    assert.equal(await menu.getAttribute('aria-expanded'), 'false');
    for (const zoom of ['200', '400']) {
        await menu.click();
        await page.click(`#compare-zoom-options [data-zoom="${zoom}"]`);
        assert.equal(await menu.getAttribute('aria-expanded'), 'false');
        assert.equal(await menu.innerText(), zoom + '%');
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
    await viewer.focus();
    await page.keyboard.down('Space');
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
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
    assert.equal(await page.getAttribute('#compare-fit', 'aria-pressed'), 'true');
    await format(page, 'png');
    await ready(page);
    assert.ok(await page.isDisabled('#compare-quality'));
    assert.equal(await text(page, '#compare-value'), 'Lossless');
    assert.equal(await text(page, '#compare-change'), '+100.0%');
    assert.equal(await page.locator('#compare-warning').innerText(), '1.0 KB larger than input');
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

test('size notes follow unrounded byte counts and clear on equal or unknown sizes', async t => {
    const { page } = await appBrowser(t, { initialize, scenario: 'convert' });
    await navigate(page, 'compare');
    await ready(page);
    const warning = page.locator('#compare-warning');
    const savings = page.locator('#compare-savings');
    const change = page.locator('#compare-change');
    const color = el => getComputedStyle(el).color;
    const sizes = async (inputBytes, outputBytes) => {
        await page.evaluate(
            values => {
                window.measurements = values;
            },
            { inputBytes, outputBytes }
        );
        await quality(page, Number(await page.inputValue('#compare-quality')) - 1);
        await ready(page);
    };
    assert.ok(await warning.isHidden());
    assert.equal(await savings.innerText(), '512 B smaller than input');
    await sizes(10240, 2355);
    assert.equal(await savings.innerText(), '7.7 KB smaller than input');
    const success = await savings.evaluate(color);
    assert.equal(await change.evaluate(color), success);
    await sizes(1025, 1024);
    assert.equal(await savings.innerText(), '1 B smaller than input');
    assert.equal(await change.textContent(), '−0.1%');
    await sizes(1024, 1025);
    assert.ok(await savings.isHidden());
    assert.equal(await text(page, '#compare-input'), '1.0 KB');
    assert.equal(await text(page, '#compare-output'), '1.0 KB');
    assert.equal(await change.textContent(), '+0.1%');
    const growth = await warning.evaluate(color);
    assert.equal(await change.evaluate(color), growth);
    assert.notEqual(growth, success);
    assert.equal(await warning.innerText(), '1 B larger than input');
    assert.ok(await warning.isVisible());
    await sizes(1024, 1024);
    assert.equal(await change.textContent(), '0.0%');
    assert.ok(await warning.isHidden());
    assert.ok(await savings.isHidden());
    const neutral = await change.evaluate(color);
    assert.notEqual(neutral, growth);
    assert.notEqual(neutral, success);
    await sizes(0, 2048);
    assert.equal(await text(page, '#compare-input'), '0 B');
    assert.equal(await change.textContent(), '—');
    assert.equal(await warning.innerText(), '2.0 KB larger than input');
    await sizes(1024, 0);
    assert.equal(await text(page, '#compare-output'), '0 B');
    assert.equal(await change.textContent(), '−100.0%');
    assert.ok(await warning.isHidden());
    assert.equal(await savings.innerText(), '1.0 KB smaller than input');
    for (const [input, output, missing] of [
        [undefined, 1024, 'input'],
        [1024, undefined, 'output'],
    ]) {
        await sizes(input, output);
        assert.equal(await text(page, '#compare-' + missing), '—');
        assert.equal(await change.textContent(), '—');
        assert.ok(await warning.isHidden());
        assert.ok(await savings.isHidden());
    }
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
    assert.equal(await summary(page), '5 images · JPEG · Quality 80');
    for (const id of ['input', 'output', 'change', 'ssim']) assert.equal(await text(page, '#compare-' + id), '—');
    assert.ok(await page.isHidden('#compare-warning'));
    assert.ok(await page.isHidden('#compare-savings'));
    for (let i = 0; i < 3; i++) await page.click('#compare-next');
    await format(page, 'webp');
    assert.equal(await page.evaluate(() => window.calls.length), 2);
    await page.evaluate(() => window.pending.shift().resolve());
    await page.waitForFunction(() => window.calls.length === 3);
    assert.equal((await last(page)).format, 'webp');
    assert.match((await last(page)).path, /razer.png$/);
    assert.equal(await text(page, '#compare-ssim'), '—');
    await format(page, 'avif');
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
    const count = await page.evaluate(() => window.calls.length);
    await page.evaluate(() => {
        window.stale = true;
        window.referenceId = 2;
    });
    await page.click('#compare-apply');
    await ready(page);
    assert.ok(await page.isVisible('#compare-view'));
    assert.match(await text(page, '#compare-status'), /source changed/);
    assert.equal(await page.evaluate(() => window.calls.length), count + 1);
    assert.equal((await last(page)).knownReferenceId, null);
    assert.deepEqual(await page.evaluate(() => window.checks), [1]);
    await page.evaluate(() => {
        window.stale = false;
    });
    await page.click('#compare-apply');
    assert.deepEqual(await page.evaluate(() => window.checks), [1, 2]);
    assert.ok(await page.isVisible('#convert-view'));
});

test('switching to an incomplete legacy preset discards a pending preview', async t => {
    const { page } = await appBrowser(t, { initialize, scenario: 'convert' });
    await page.click('#convert-presets .oj-multiselect-trigger');
    await page.click('#convert-presets input[value="1"]');
    await page.click('#convert-presets input[value="4"]');
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
        window.delay = true;
    });
    await navigate(page, 'compare');
    await page.waitForFunction(() => window.pending.length === 1);
    await page.selectOption('#compare-preset', '4');
    await page.evaluate(() => {
        window.delay = false;
        window.pending.shift().resolve();
    });
    await page.waitForFunction(() => window.clears === 1);
    assert.equal(await text(page, '#compare-status'), 'Check the resize settings in Convert.');
    assert.equal(await text(page, '#compare-ssim'), '—');
    assert.ok(await page.isHidden('#compare-viewer'));
    assert.ok(await page.isDisabled('#compare-apply'));
    await page.selectOption('#compare-preset', '1');
    await page.waitForSelector('#compare-viewer[data-ready]');
    assert.equal(await text(page, '#compare-ssim'), '-0.0246');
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
    assert.equal(await page.locator('#compare-apply').innerText(), 'Einstellungen übernehmen');
    assert.equal(await summary(page), '5 Bilder · WEBP · Qualität 86');
    assert.equal(await page.locator('#compare-savings').innerText(), '512 B kleiner als die Eingabedatei');
    assert.equal(await text(page, '#compare-ssim'), '-0,0246');
    assert.ok(await page.isVisible('#compare-hint'));
    assert.ok(await page.isDisabled('#compare-apply'));
    await page.click('#compare-zoom-menu');
    await page.click('#compare-zoom-options [data-zoom="400"]');
    const pane = await page.locator('#compare-preview').boundingBox();
    const toggle = await page.locator('#compare-toggle').boundingBox();
    assert.ok(toggle.y >= pane.y && toggle.y + toggle.height <= pane.y + pane.height);
    assert.equal(await page.getAttribute('#compare-viewer', 'data-zoom'), '400');
    await page.click('#compare-toggle');
    assert.ok(await page.isHidden('#compare-settings'));
    assert.ok(await page.isVisible('#compare-preset'));
    assert.ok(await page.isVisible('#compare-hint'));
    assert.ok(await page.isDisabled('#compare-apply'));
    await page.selectOption('#compare-preset', '2');
    await page.waitForFunction(() => document.querySelector('#compare-ssim').textContent === '1,0000');
    assert.equal((await last(page)).resize.width, 1080);
    await page.click('#compare-toggle');
    assert.equal(await summary(page), '5 Bilder · PNG · Verlustfrei');
    assert.match(await page.locator('#compare-warning').innerText(), /1,0 KB/);
    assert.ok(await page.isDisabled('#compare-apply'));
    await checkMinimumWindow(page);
    await navigate(page, 'convert');
    await page.click('#export-presets button[data-preset-id="2"]');
    assert.equal(await page.inputValue('#quality-slider'), '60');
});
