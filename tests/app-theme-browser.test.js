import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import { appBrowser, qaDirectory } from './support/app-browser.mjs';

const theme = page => page.$eval('html', node => node.dataset.ojTheme);
async function openSettings(page) {
    await page.press('#app-settings-trigger', 'Enter');
    await page.waitForSelector('#settings-view:not([hidden])');
}

test('shared theme follows the system, styles all views and restores a saved choice after a browser restart', async t => {
    const app = await appBrowser(t, { persist:true, scenario:'convert', initialize:() => {
        document.addEventListener('DOMContentLoaded', () => {
            window.__INITIAL_THEME__ = document.documentElement.dataset.ojTheme;
        });
    } });
    let page = app.page;
    assert.equal(await page.evaluate(() => window.__INITIAL_THEME__), 'light', 'the classic bootstrap runs before app initialization');
    assert.equal(await theme(page), 'light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => document.documentElement.dataset.ojTheme === 'dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForFunction(() => document.documentElement.dataset.ojTheme === 'light');
    await fs.mkdir(qaDirectory, {recursive:true});

    for (const scheme of ['light', 'dark']) {
        if (scheme === 'dark') {
            await openSettings(page);
            await page.click('.oj-app-settings input[value="dark"] + span');
            assert.equal(await page.$eval('.oj-app-settings-themes input:checked', node => node.value), 'dark');
        }
        assert.equal(await theme(page), scheme);
        for (const view of ['convert', 'presets', 'magic']) {
            await page.click(`[data-view="${view}"]`);
            const colors = await page.evaluate(view => {
                const css = getComputedStyle(document.documentElement);
                const panel = document.querySelector(`#${view}-view .oj-panel`);
                return {background:getComputedStyle(panel).backgroundColor,canvas:getComputedStyle(document.body).backgroundColor,
                    accent:css.getPropertyValue('--oj-accent').trim(),scheme:css.colorScheme};
            }, view);
            assert.equal(colors.accent, '#22c55e');
            assert.equal(colors.scheme, scheme);
            assert.notEqual(colors.background, colors.canvas);
            await page.screenshot({path:`${qaDirectory}/theme-${scheme}-${view}.png`});
            if (view === 'convert') {
                await page.click('.image-info-button');
                await page.waitForSelector('#image-inspector:not([hidden])');
                await page.screenshot({path:`${qaDirectory}/theme-${scheme}-inspector.png`});
                await page.click('#image-inspector-close');
                await page.click('#images-view [data-add-from-url]');
                await page.waitForSelector('#url-import-dialog[open]');
                await page.click('#url-import-input', {clickCount:3});
                await page.keyboard.press('Backspace');
                await page.type('#url-import-input', 'https://example.com/image.jpg');
                assert.equal(await page.$eval('#url-import-submit', node => node.disabled), false);
                await page.screenshot({path:`${qaDirectory}/theme-${scheme}-url-import.png`});
                await page.click('#url-import-cancel');
            }
            if (view === 'magic') {
                await page.click('.magic-action-button[data-action="delete"]');
                await page.waitForSelector('dialog[open] .oj-button-danger');
                await page.screenshot({path:`${qaDirectory}/theme-${scheme}-confirm.png`});
                await page.keyboard.press('Escape');
            }
        }
        await page.click('#statistics-trigger');
        await page.waitForSelector('#statistics-content:not([hidden])');
        await page.screenshot({path:`${qaDirectory}/theme-${scheme}-statistics.png`});
        // The native close event is queued. Wait for the design system to
        // restore focus before sending Enter to the next navigation link.
        await page.evaluate(() => {
            window.statisticsClosed = new Promise(resolve => {
                document.querySelector('#statistics-dialog').addEventListener('oj:close', () => resolve(), { once: true });
            });
        });
        await page.keyboard.press('Escape');
        await page.evaluate(() => window.statisticsClosed);
        assert.equal(await page.evaluate(() => document.activeElement.id), 'statistics-trigger');
        await openSettings(page);
        await page.screenshot({path:`${qaDirectory}/theme-${scheme}-settings.png`});
    }
    assert.equal(await page.evaluate(() => localStorage.getItem('bulkpixel-theme')), 'dark');
    page = await app.restart();
    assert.equal(await page.evaluate(() => window.__INITIAL_THEME__), 'dark', 'saved theme wins before app initialization after a full restart');
    assert.equal(await theme(page), 'dark', 'saved dark choice overrides the light system preference');
    await openSettings(page);
    await page.focus('.oj-app-settings-themes input:checked');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await theme(page), 'light');
    assert.equal(await page.evaluate(() => localStorage.getItem('bulkpixel-theme')), 'light');
    await page.emulateMedia({ colorScheme: 'dark' });
    assert.equal(await theme(page), 'light');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await theme(page), 'dark');
    assert.equal(await page.evaluate(() => localStorage.getItem('bulkpixel-theme')), null);
    await page.click('[data-view="convert"]');
    await page.setViewportSize({width:640,height:700});
    await openSettings(page);
    assert.equal(await page.$eval('#app-settings-trigger', node => node.getAttribute('aria-current')), 'page');
    assert.equal(await page.$eval('.oj-app-settings-themes input:checked', node => node.value), 'system');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'app-settings-trigger');
});
