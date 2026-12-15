import assert from 'node:assert/strict';
import test from 'node:test';
import { appBrowser, emitAppEvent } from './support/app-browser.mjs';

async function navigate(page, view) {
    const link = '[data-view="' + view + '"]';
    if (await page.$eval(link, node => Boolean(node.closest('[hidden]')))) {
        await page.click('.oj-app-header-more [data-oj-dropdown-trigger]');
    }
    await page.click(link);
    await page.waitForSelector('#' + view + '-view:not([hidden])');
}

// The native dialog restores focus before the library handles the queued close event.
async function closeAbout(page) {
    await page.$eval(
        '.oj-about-modal[open]',
        dialog =>
            new Promise(resolve => {
                dialog.addEventListener('oj:close', () => resolve(), { once: true });
                dialog.querySelector('[data-oj-dialog-close]').click();
            })
    );
    assert.ok(await page.evaluate(() => document.activeElement.matches('[data-about-open]')));
}

const text = (page, selector) => page.$eval(selector, node => node.textContent.trim());

test('language changes live across views and dialogs, preserves the batch and survives restart', async t => {
    const app = await appBrowser(t, { persist: true, scenario: 'convert' });
    let page = app.page;
    assert.equal(await page.$eval('html', node => node.lang), 'en');
    await page.type('#prefix-input', 'Settings & {name}');
    const images = await page.$$eval('.preview-card', nodes => nodes.map(node => node.dataset.imageId));
    assert.ok(images.length > 1);
    await navigate(page, 'settings');
    await page.click('[data-about-open]');
    await page.waitForSelector('.oj-about-modal[open]');
    await closeAbout(page);
    await page.focus('input[name="language"]:checked');
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.$eval('html', node => node.lang), 'de');
    assert.equal(await text(page, '#app-settings-title'), 'Einstellungen');
    assert.equal(await text(page, '#language-title'), 'Sprache');
    assert.equal(await page.evaluate(() => localStorage.getItem('bulkpixel-language')), 'de');
    const labels = await page.evaluate(
        () => window.__BULKPIXEL_TEST_COMMANDS__.filter(c => c.command === 'set_menu_labels').at(-1).args
    );
    assert.deepEqual(labels, {
        views: ['Konvertieren', 'Vorlagen', 'Überwachte Ordner', 'Einstellungen'],
        about: 'Über BulkPixel',
    });
    await page.click('[data-about-open]');
    await page.waitForSelector('.oj-about-modal[open]');
    assert.equal(await text(page, '.oj-about-modal [data-oj-dialog-close]'), 'Schließen');
    assert.match(await text(page, '.oj-about-modal'), /Quellcode/);
    await closeAbout(page);
    await navigate(page, 'presets');
    assert.match(await text(page, '#preset-list'), /Breite 1600 px/);
    assert.match(await text(page, '#preset-list'), /Website WEBP/);
    await navigate(page, 'magic');
    assert.match(await text(page, '#magic-list'), /Über|Bearbeiten/);
    await page.click('.magic-action-button[data-action="delete"]');
    await page.waitForSelector('dialog[open] .oj-button-danger');
    assert.match(await text(page, 'dialog[open]'), /Überwachung für „Incoming Photos“ löschen/);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('dialog[open]'));
    await navigate(page, 'convert');
    assert.deepEqual(await page.$$eval('.preview-card', nodes => nodes.map(node => node.dataset.imageId)), images);
    assert.equal(await page.$eval('#prefix-input', node => node.value), 'Settings & {name}');
    assert.match(await text(page, '#convert-button'), /Bilder konvertieren/);
    assert.equal(await text(page, '#preset-select-label'), 'Benutzerdefiniert');
    await page.click('.image-info-button');
    await page.waitForSelector('#image-inspector:not([hidden])');
    assert.match(await text(page, '#image-inspector'), /Bildinformationen/);
    await page.click('[data-inspector-action="view-all"]');
    await page.type('.metadata-search-input', 'Objektivmodell');
    assert.match(await text(page, '#image-inspector'), /Objektivmodell/);
    assert.equal(await text(page, '.metadata-result-count'), '1 Treffer');
    await page.click('#image-inspector-close');
    await page.click('#images-view [data-add-from-url]');
    await page.type('#url-import-input', 'file:///test.png');
    assert.match(await text(page, '#url-import-validation'), /Zeile 1/);
    await page.click('#url-import-cancel');
    await page.click('#statistics-trigger');
    await page.waitForSelector('#statistics-content:not([hidden])');
    assert.match(await text(page, '#statistics-title'), /Statistik/);
    await page.keyboard.press('Escape');
    page = await app.restart();
    assert.equal(await page.$eval('html', node => node.lang), 'de');
    assert.equal(await text(page, '#global-watcher-status-label'), 'Überwachung: 1 Ordner');
    await page.setViewport({ width: 640, height: 640 });
    await page.waitForFunction(() =>
        document.querySelector('#app-settings-trigger').closest('[data-oj-dropdown-menu]')
    );
    await navigate(page, 'settings');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.click('input[value="en"] + span');
    assert.equal(await text(page, '#preset-select-label'), 'Custom');
    assert.match(await text(page, '#preset-list'), /Width 1600 px/);
    await emitAppEvent(page, 'navigate-view', 'convert');
    assert.equal(await text(page, '#app-settings-title'), 'Settings');
    await emitAppEvent(page, 'navigate-view', 'settings');
    assert.equal(await page.$eval('#settings-view', node => node.hidden), false);
});

test('unavailable storage keeps both settings usable and reports the temporary choice', async t => {
    const { page } = await appBrowser(t, {
        initialize: () => {
            Object.defineProperty(window, 'localStorage', {
                get() {
                    throw new Error('disabled');
                },
            });
        },
    });
    await navigate(page, 'settings');
    await page.click('input[value="de"] + span');
    await page.click('input[value="dark"] + span');
    assert.equal(await page.$eval('html', node => node.dataset.ojTheme), 'dark');
    assert.equal(await page.$eval('#preference-error', node => node.hidden), false);
    assert.match(await text(page, '#preference-error'), /lokale Speicher/);
    await navigate(page, 'convert');
    assert.equal(await text(page, '#status-text'), 'Keine Bilder ausgewählt');
    await navigate(page, 'settings');
    await page.click('input[value="system"] + span');
    assert.equal(await page.$eval('html', node => node.dataset.ojTheme), 'light');
});
