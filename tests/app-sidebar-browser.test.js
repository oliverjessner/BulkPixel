import assert from 'node:assert/strict';
import test from 'node:test';
import { appBrowser, emitAppEvent } from './support/app-browser.mjs';

const toggle = '[data-oj-sidebar-toggle]';
const tooltip = '[role="tooltip"]';
const views = ['convert', 'compare', 'presets', 'magic', 'settings'];

async function checkLayout(page, collapsed) {
    await page.evaluate(async () => {
        await new Promise(requestAnimationFrame);
        await Promise.all(
            document
                .querySelector('[data-oj-sidebar]')
                .getAnimations({ subtree: true })
                .map(animation => animation.finished)
        );
    });
    const layout = await page.evaluate(() => {
        const sidebar = document.querySelector('[data-oj-sidebar]');
        const button = sidebar.querySelector('[data-oj-sidebar-toggle]');
        const nav = sidebar.querySelector('nav');
        const shell = document.querySelector('.app-shell');
        const content = document.querySelector('.app-view:not([hidden])');
        const bounds = node => node.getBoundingClientRect();
        const center = node => bounds(node).left + bounds(node).width / 2;
        const icons = sidebar.querySelectorAll('img, .oj-nav-link i');
        const labels = [...sidebar.querySelectorAll('[data-view] span')];
        return {
            left: bounds(sidebar).left,
            fullHeight: bounds(sidebar).top === 0 && bounds(sidebar).bottom === innerHeight,
            fillsSpace: bounds(shell).left === bounds(sidebar).right && bounds(shell).right === innerWidth,
            centered: Math.abs(bounds(nav).top + bounds(nav).bottom - innerHeight) < 2,
            footer: bounds(button).bottom >= innerHeight - 16 && bounds(button).bottom <= innerHeight,
            controlled: Boolean(nav.id) && button.getAttribute('aria-controls') === nav.id,
            expanded: button.getAttribute('aria-expanded'),
            iconsCentered: [...icons].every(icon => Math.abs(center(icon) - center(sidebar)) < 1),
            labels: labels.map(label => getComputedStyle(label).opacity),
            overflow: [document.documentElement, sidebar, shell, content].some(
                node => node.scrollWidth > node.clientWidth
            ),
            width: bounds(shell).width,
        };
    });
    const { width, ...actual } = layout;
    assert.deepEqual(actual, {
        left: 0,
        fullHeight: true,
        fillsSpace: true,
        centered: true,
        footer: true,
        controlled: true,
        expanded: String(!collapsed),
        iconsCentered: collapsed,
        labels: views.map(() => (collapsed ? '0' : '1')),
        overflow: false,
    });
    return width;
}

test('sidebar retains the active view, watcher status, statistics and Dock focus at desktop and minimum sizes', async t => {
    const { page } = await appBrowser(t, { scenario: 'convert' });
    const links = await page.$$('[data-oj-sidebar] [data-view]');
    assert.equal(links.length, views.length);
    assert.deepEqual(
        await page.$$eval('.oj-sidebar-nav [data-view]', nodes => nodes.map(n => n.dataset.view)),
        views.slice(0, -1)
    );
    assert.ok(await page.$('.oj-sidebar-footer #app-settings-trigger'));
    assert.equal(await page.$('.oj-app-header'), null);
    for (const viewport of [
        { width: 1380, height: 1000 },
        { width: 640, height: 640 },
    ]) {
        await page.setViewportSize(viewport);
        const initialWidth = await checkLayout(page, false);
        for (const collapsed of [false, true]) {
            if (collapsed) await page.click(toggle);
            for (const view of views) {
                await page.click(`[data-view="${view}"]`);
                const width = await checkLayout(page, collapsed);
                if (collapsed) assert.ok(width > initialWidth);
                assert.deepEqual(await page.$$eval('[aria-current="page"]', nodes => nodes.map(n => n.dataset.view)), [
                    view,
                ]);
                assert.deepEqual(await page.$$eval('.app-view:not([hidden])', nodes => nodes.map(n => n.id)), [
                    view + '-view',
                ]);
            }
            assert.match(
                await page.$eval('#global-watcher-status-label', node => node.textContent),
                /Watching 1 folder/
            );
            await page.click('#statistics-trigger');
            await page.waitForSelector('#statistics-dialog[open]');
            if (!collapsed) {
                await page.evaluate(() => {
                    window.statisticsClosed = new Promise(resolve => {
                        document
                            .querySelector('#statistics-dialog')
                            .addEventListener('oj:close', () => resolve(), { once: true });
                    });
                });
                await page.keyboard.press('Escape');
                await page.evaluate(() => window.statisticsClosed);
                assert.equal(await page.evaluate(() => document.activeElement.id), 'statistics-trigger');
            }
            await emitAppEvent(page, 'navigate-view', 'convert');
            await page.waitForFunction(
                () =>
                    !document.querySelector('#statistics-dialog').open &&
                    document.activeElement.dataset.view === 'convert'
            );
            assert.equal(await page.$$eval('.preview-card', nodes => nodes.length), 5);
        }
        await page.click(toggle);
        await checkLayout(page, false);
    }
    for (const link of links) assert.ok(await link.evaluate(node => node.isConnected));
});

test('a short window keeps navigation and output controls reachable when storage is disabled', async t => {
    const { page } = await appBrowser(t, {
        width: 640,
        height: 320,
        initialize: () => {
            Object.defineProperty(window, 'localStorage', {
                get() {
                    throw new Error('Storage disabled');
                },
            });
        },
    });
    for (const expanded of ['true', 'false']) {
        assert.equal(await page.$eval(toggle, node => node.getAttribute('aria-expanded')), expanded);
        await page.focus('#choose-folder-button');
        await page.waitForFunction(() => {
            const button = document.querySelector('#choose-folder-button');
            const rect = button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        }, undefined, { timeout: 5000 });
        await page.click('#app-settings-trigger');
        assert.ok(await page.$('#settings-view:not([hidden])'));
        await page.click('[data-view="convert"]');
        await page.click(toggle);
        await checkLayout(page, expanded === 'true');
    }
});

test('keyboard collapse, translated tooltips and the saved preference survive a restart', async t => {
    const app = await appBrowser(t, { persist: true });
    let page = app.page;
    await checkLayout(page, false);
    await page.focus(toggle);
    await page.keyboard.press('Space');
    await checkLayout(page, true);
    assert.equal(await page.evaluate(() => document.activeElement.hasAttribute('data-oj-sidebar-toggle')), true);
    assert.equal(await page.evaluate(() => localStorage.getItem('bulkpixel.sidebar.collapsed')), 'true');
    await page.keyboard.press('Tab');
    await page.hover('[data-view="magic"]');
    await page.waitForFunction(() =>
        [...document.querySelectorAll('[role="tooltip"]')].some(
            node => node.getClientRects().length && node.textContent.trim() === 'Watched Folders'
        )
    );
    await page.keyboard.press('Escape');
    await page.waitForSelector(tooltip, { state: 'hidden' });
    await page.click('#app-settings-trigger');
    await page.click('.oj-app-settings input[value="de"] + span');
    await page.focus('[data-view="magic"]');
    await page.waitForFunction(() =>
        [...document.querySelectorAll('[role="tooltip"]')].some(
            node => node.getClientRects().length && node.textContent.trim() === 'Überwachte Ordner'
        )
    );
    await page.keyboard.press('Enter');
    assert.ok(await page.$('#magic-view:not([hidden])'));
    page = await app.restart();
    await checkLayout(page, true);
    assert.equal(await page.$eval('.oj-sidebar-expand-label', node => node.textContent), 'Leiste ausklappen');
    await page.focus(toggle);
    await page.keyboard.press('Enter');
    await checkLayout(page, false);
    assert.equal(await page.evaluate(() => localStorage.getItem('bulkpixel.sidebar.collapsed')), 'false');
    await page.hover('[data-view="magic"]');
    await page.waitForSelector(tooltip, { state: 'hidden' });
});
