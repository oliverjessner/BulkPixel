import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import { appBrowser, chromePath, emitAppEvent } from './support/app-browser.mjs';

async function nativeAbout(page) {
    await page.evaluate(() => { window.__BULKPIXEL_ABOUT_PENDING__ = true; });
    await emitAppEvent(page, 'show-about', null);
    await page.waitForSelector('.oj-about-modal[open] .oj-about-panel');
}

test('one shared About modal uses Tauri metadata, contains focus, inherits themes and routes links through the native handler', {skip:!chromePath}, async t => {
    const {page} = await appBrowser(t, {initialize:() => {
        window.__TAURI__.app.getName = async () => 'Native App Name';
        window.__TAURI__.app.getVersion = async () => '9.8.7';
    }});
    await page.click('#app-settings-trigger');
    await page.waitForSelector('#app-settings-dialog[open]');
    await page.click('[data-about-open]');
    await page.waitForSelector('.oj-about-modal[open] .oj-about-panel');
    const panel = await page.$('.oj-about-modal .oj-about-panel');
    assert.deepEqual(await panel.$$eval('button', nodes => nodes.map(node => node.textContent.trim())), ['Website', 'Source code', 'Close']);
    assert.equal(await panel.evaluate(node => getComputedStyle(node).borderTopWidth), '0px', 'only the library dialog supplies a frame');
    assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()), 'Close');
    const text = await panel.evaluate(node => node.textContent);
    for (const value of ['Native App Name','9.8.7','Convert and resize','Oliver Jessner','MIT','Website','Source code']) assert.ok(text.includes(value), value);
    assert.equal(await panel.$eval('img', node => node.complete && node.naturalWidth > 0), true);
    for (let index = 0; index < 6; index += 1) {
        await page.keyboard.press('Tab');
        assert.ok(await page.evaluate(() => document.querySelector('.oj-about-modal').contains(document.activeElement)
            || document.activeElement === document.body), 'Tab must not focus background controls (the browser chrome may receive focus)');
    }
    const actions = (await panel.$$('button')).slice(0, 2);
    for (const action of actions) await action.click();
    const links = await page.evaluate(() => window.__BULKPIXEL_TEST_COMMANDS__.filter(entry => entry.command === 'open_external_url').map(entry => entry.args.url));
    assert.deepEqual(links, ['https://oliverjessner.at/bulkpixel','https://github.com/oliverjessner/BulkPixel']);
    assert.match(page.url(), /index\.html/);
    await fs.mkdir('/tmp/bulkpixel-3.3.0-qa', {recursive:true});
    await page.screenshot({path:'/tmp/bulkpixel-3.3.0-qa/about-light.png'});
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement.matches('[data-about-open]'));
    assert.equal(await page.$eval('#app-settings-dialog', node => node.open), true);
    await page.click('[data-oj-theme-toggle]');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#app-settings-dialog').open);
    await nativeAbout(page);
    await nativeAbout(page);
    assert.equal(await page.$$eval('.oj-about-modal .oj-about-panel', nodes => nodes.length), 1);
    assert.equal(await panel.evaluate(node => node.isConnected), true, 'menu and button reuse the same panel');
    assert.equal(await page.$eval('.oj-about-modal', node => getComputedStyle(node).colorScheme), 'dark');
    assert.equal(await page.$eval('html', node => getComputedStyle(node).getPropertyValue('--oj-accent').trim()), '#22c55e');
    await page.screenshot({path:'/tmp/bulkpixel-3.3.0-qa/about-dark.png'});
    await page.setViewport({width:640,height:640});
    assert.equal(await page.$eval('.oj-about-modal', node => node.scrollWidth <= node.clientWidth), true);
    await page.screenshot({path:'/tmp/bulkpixel-3.3.0-qa/about-narrow.png'});
    await page.click('.oj-about-modal [data-oj-dialog-close]');
    await page.waitForFunction(() => !document.querySelector('.oj-about-modal').open);
    await nativeAbout(page);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.oj-about-modal').open);
    await page.setViewport({width:420,height:280});
    await nativeAbout(page);
    assert.equal(await page.$eval('.oj-about-modal', node => node.getBoundingClientRect().height <= innerHeight && node.scrollWidth <= node.clientWidth), true);
    await page.screenshot({path:'/tmp/bulkpixel-3.3.0-qa/about-short.png'});
    await page.focus('.oj-about-modal [data-oj-dialog-close]');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('.oj-about-modal').open);
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    assert.equal(await page.$('.oj-about-modal'), null, 'host disposal removes the library-owned node');
});

test('About retains early native requests and reports native link failures without navigating', {skip:!chromePath}, async t => {
    const {page} = await appBrowser(t, {initialize:() => {
        window.__BULKPIXEL_ABOUT_PENDING__ = true;
        const invoke = window.__TAURI__.core.invoke;
        window.__TAURI__.core.invoke = (command, args) => command === 'open_external_url'
            ? Promise.reject(new Error('No browser available')) : invoke(command, args);
    }});
    await page.waitForSelector('.oj-about-modal[open] .oj-about-panel');
    await page.click('.oj-about-panel-action');
    await page.waitForSelector('.oj-toast-error');
    assert.match(await page.$eval('.oj-toast-error', node => node.textContent), /could not be opened/);
    assert.equal(await page.$eval('.oj-about-modal', node => node.open), true);
    assert.match(page.url(), /index\.html/);
});
