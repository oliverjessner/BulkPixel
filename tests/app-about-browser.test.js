import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import { appBrowser, chromePath, emitAppEvent } from './support/app-browser.mjs';

async function nativeAbout(page) {
    await page.evaluate(() => { window.__BULKPIXEL_ABOUT_PENDING__ = true; });
    await emitAppEvent(page, 'show-about', null);
    await page.waitForSelector('#about-dialog[open] .oj-about-panel');
}

test('one shared About modal uses Tauri metadata, contains focus, inherits themes and routes links through the native handler', {skip:!chromePath}, async t => {
    const {page} = await appBrowser(t, {initialize:() => {
        window.__TAURI__.app.getName = async () => 'Native App Name';
        window.__TAURI__.app.getVersion = async () => '9.8.7';
    }});
    await page.click('#app-settings-trigger');
    await page.waitForSelector('#app-settings-dialog[open]');
    await page.click('[data-about-open]');
    await page.waitForSelector('#about-dialog[open] .oj-about-panel');
    const panel = await page.$('#about-dialog .oj-about-panel');
    const text = await panel.evaluate(node => node.textContent);
    for (const value of ['Native App Name','9.8.7','Convert and resize','Oliver Jessner','MIT','Website','Source code']) assert.ok(text.includes(value), value);
    assert.equal(await panel.$eval('img', node => node.complete && node.naturalWidth > 0), true);
    for (let index = 0; index < 6; index += 1) {
        await page.keyboard.press('Tab');
        assert.ok(await page.evaluate(() => document.querySelector('#about-dialog').contains(document.activeElement)
            || document.activeElement === document.body), 'Tab must not focus background controls (the browser chrome may receive focus)');
    }
    const actions = await panel.$$('button');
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
    assert.equal(await page.$$eval('#about-dialog .oj-about-panel', nodes => nodes.length), 1);
    assert.equal(await panel.evaluate(node => node.isConnected), true, 'menu and button reuse the same panel');
    assert.equal(await page.$eval('#about-dialog', node => getComputedStyle(node).colorScheme), 'dark');
    assert.equal(await page.$eval('html', node => getComputedStyle(node).getPropertyValue('--oj-accent').trim()), '#22c55e');
    await page.screenshot({path:'/tmp/bulkpixel-3.3.0-qa/about-dark.png'});
    await page.setViewport({width:640,height:640});
    assert.equal(await page.$eval('#about-dialog', node => node.scrollWidth <= node.clientWidth), true);
    await page.screenshot({path:'/tmp/bulkpixel-3.3.0-qa/about-narrow.png'});
    await page.click('#about-dialog [data-oj-dialog-close]');
    await page.waitForFunction(() => !document.querySelector('#about-dialog').open);
    await nativeAbout(page);
    await page.mouse.click(10, 10);
    await page.waitForFunction(() => !document.querySelector('#about-dialog').open);
});

test('About retains early native requests and reports native link failures without navigating', {skip:!chromePath}, async t => {
    const {page} = await appBrowser(t, {initialize:() => {
        window.__BULKPIXEL_ABOUT_PENDING__ = true;
        const invoke = window.__TAURI__.core.invoke;
        window.__TAURI__.core.invoke = (command, args) => command === 'open_external_url'
            ? Promise.reject(new Error('No browser available')) : invoke(command, args);
    }});
    await page.waitForSelector('#about-dialog[open] .oj-about-panel');
    await page.click('.oj-about-panel-action');
    await page.waitForFunction(() => document.querySelector('#about-message').dataset.ojKind === 'error');
    assert.match(await page.$eval('#about-message', node => node.textContent), /could not be opened/);
    assert.equal(await page.$eval('#about-dialog', node => node.open), true);
    assert.match(page.url(), /index\.html/);
});
