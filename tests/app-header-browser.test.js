import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import { appBrowser, chromePath, emitAppEvent } from './support/app-browser.mjs';

test('shared app header preserves navigation, status and statistics across wide and narrow windows', { skip: !chromePath }, async t => {
    const { page } = await appBrowser(t);
    const originalLinks = await page.$$('.app-mode-button');
    assert.equal(originalLinks.length, 4);
    const layout = await page.evaluate(() => {
        const header = document.querySelector('header');
        const status = document.querySelector('#global-watcher-status').getBoundingClientRect();
        return {height:header.getBoundingClientRect().height, top:header.getBoundingClientRect().top,
            border:getComputedStyle(header).borderBottomWidth,
            name:header.querySelector('.oj-app-header-name').textContent,
            centered:Math.abs((status.left + status.right) / 2 - innerWidth / 2) < 1};
    });
    assert.deepEqual(layout, {height:64,top:0,border:'0px',name:'BulkPixel',centered:true});
    for (const view of ['presets', 'magic', 'settings', 'convert']) {
        await page.click(`[data-view="${view}"]`);
        assert.equal(await page.$eval(`[data-view="${view}"]`, node => node.getAttribute('aria-current')), 'page');
        assert.equal(await page.$eval(`#${view}-view`, node => node.hidden), false);
        assert.equal(await page.$$eval('[aria-current="page"]', nodes => nodes.length), 1);
    }
    assert.match(await page.$eval('#global-watcher-status-label', node => node.textContent), /Watching 1 folder/);
    await page.click('#statistics-trigger');
    await page.waitForSelector('#statistics-dialog[open]');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#statistics-dialog').open);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'statistics-trigger');
    await fs.mkdir('/tmp/bulkpixel-3.3.0-qa', { recursive:true });
    await page.screenshot({path:'/tmp/bulkpixel-3.3.0-qa/header-wide.png'});

    await page.setViewport({width:640,height:700});
    await page.waitForFunction(() => !document.querySelector('.oj-app-header-more').hidden);
    const navigation = await page.evaluate(() => ({
        overflow:document.documentElement.scrollWidth > innerWidth,
        count:document.querySelectorAll('.app-mode-button').length,
        logo:document.querySelector('.oj-app-header-logo').getBoundingClientRect().width,
        accent:getComputedStyle(document.documentElement).getPropertyValue('--oj-accent').trim(),
    }));
    assert.deepEqual(navigation, {overflow:false,count:4,logo:32,accent:'#22c55e'});
    await page.click('.oj-app-header-more [data-oj-dropdown-trigger]');
    await page.waitForSelector('.oj-app-header-more [data-oj-dropdown-menu]:not([hidden])');
    const overflowView = await page.$eval('.oj-app-header-more [data-view]', node => node.dataset.view);
    await page.click(`.oj-app-header-more [data-view="${overflowView}"]`);
    assert.equal(await page.$eval(`#${overflowView}-view`, node => node.hidden), false);
    await emitAppEvent(page, 'navigate-view', 'presets');
    assert.equal(await page.$eval('[data-view="presets"]', node => node.getAttribute('aria-current')), 'page');
    assert.ok(await page.evaluate(() => document.activeElement.getClientRects().length > 0));
    await page.screenshot({path:'/tmp/bulkpixel-3.3.0-qa/header-narrow.png'});

    await page.setViewport({width:1380,height:1000});
    await page.waitForFunction(() => document.querySelector('.oj-app-header-more').hidden);
    assert.equal(await page.$$eval('[data-oj-app-header-links] > .app-mode-button', nodes => nodes.length), 4);
    for (const original of originalLinks) assert.equal(await original.evaluate(node => node.isConnected), true);
});
