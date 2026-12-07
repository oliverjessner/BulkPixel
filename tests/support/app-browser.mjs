import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFixtureData, buildTauriMock, readWebsiteImportFixture } from '../../scripts/screenshots.mjs';

const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const require = createRequire(import.meta.url);
// Reuse the browser driver already shipped with the pinned Fetchary package.
const puppeteer = createRequire(require.resolve('fetchary'))('puppeteer-core');
export const chromePath = [process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
].find(candidate => candidate && fs.existsSync(candidate));

export async function appBrowser(t, { width = 1380, height = 1000, scenario = 'empty', initialize, colorScheme = 'light', persist = false } = {}) {
    let browser;
    const userDataDir = persist ? await fs.promises.mkdtemp(path.join(os.tmpdir(), 'bulkpixel-browser-')) : undefined;
    const server = http.createServer((request, response) => {
        const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
        if (pathname === '/favicon.ico') { response.writeHead(204).end(); return; }
        const candidates = [path.resolve(root, `src/.${pathname === '/' ? '/index.html' : pathname}`), path.resolve(root, `.${pathname}`)];
        const filename = candidates.find(candidate => candidate.startsWith(`${root}${path.sep}`) && fs.existsSync(candidate) && fs.statSync(candidate).isFile());
        if (!filename) { response.writeHead(404).end(); return; }
        const mime = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.png':'image/png', '.webp':'image/webp', '.woff2':'font/woff2' };
        response.writeHead(200, { 'content-type':mime[path.extname(filename)] || 'application/octet-stream', 'cache-control':'no-store' });
        fs.createReadStream(filename).pipe(response);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
        await browser?.close();
        await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
        if (userDataDir) await fs.promises.rm(userDataDir, { recursive:true, force:true });
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const errors = [];
    async function launchPage() {
        browser = await puppeteer.launch({ executablePath:chromePath, headless:true, userDataDir });
        const page = await browser.newPage();
        await page.setViewport({ width, height });
        await page.emulateMediaFeatures([{ name:'prefers-color-scheme', value:colorScheme }]);
        page.on('pageerror', error => errors.push(error.message));
        await page.evaluateOnNewDocument(buildTauriMock(origin, buildFixtureData(), readWebsiteImportFixture()) + `
            window.__BULKPIXEL_TEST_EVENTS__ = screenshotEventListeners;
            window.__BULKPIXEL_TEST_COMMANDS__ = [];
            const originalInvoke = window.__TAURI__.core.invoke;
            window.__TAURI__.core.invoke = (command, args) => {
                window.__BULKPIXEL_TEST_COMMANDS__.push({ command, args });
                return originalInvoke(command, args);
            };
        `);
        if (initialize) await page.evaluateOnNewDocument(initialize);
        const response = await page.goto(`${origin}/index.html?screenshot=${scenario}`);
        assert.equal(response.status(), 200, 'the test server must serve the real app');
        try {
            await page.waitForFunction(() => document.querySelector('[data-oj-app-header-ready]')
                && document.querySelector('#global-watcher-status-label')?.textContent.includes('Watching'), {timeout:10000});
        } catch (cause) {
            const state = await page.evaluate(() => ({ready:document.readyState,header:document.querySelector('header')?.outerHTML,status:document.querySelector('#global-watcher-status-label')?.textContent}));
            throw new Error(JSON.stringify({errors,state}), {cause});
        }
        await page.evaluate(() => document.fonts.ready);
        return page;
    }
    const page = await launchPage();
    t.after(() => assert.deepEqual(errors, [], 'app initialization and navigation must not raise browser errors'));
    return { browser, page, origin, async restart() {
        await browser.close();
        return launchPage();
    } };
}

export async function emitAppEvent(page, name, payload) {
    await page.evaluate((name, payload) => {
        for (const listener of window.__BULKPIXEL_TEST_EVENTS__.get(name) || []) listener({ payload });
    }, name, payload);
}
