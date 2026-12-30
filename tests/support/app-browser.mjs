import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFixtureData, buildTauriMock, readWebsiteImportFixture } from '../../scripts/screenshots.mjs';
import { chromium, webkit } from 'playwright';
import { requireChromeExecutable } from '../../scripts/ui-browser.mjs';

const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const engineName = process.env.BULKPIXEL_UI_ENGINE ?? 'chromium';
const engine = { chromium, webkit }[engineName];
export const qaDirectory = path.join(os.tmpdir(), 'bulkpixel-3.3.0-qa', engineName);

async function captureFailure(t, page, origin) {
    const directory = process.env.BROWSER_EVIDENCE_DIR;
    if (!directory || !page) return;
    try {
        if (page.isClosed() || !page.url().startsWith(`${origin}/index.html?`)) return;
        const name = t.name.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 100);
        await fs.promises.mkdir(directory, { recursive: true });
        await page.screenshot({ path: path.join(directory, `${engineName}-${name}.png`) });
    } catch {
        t.diagnostic('Could not capture the failed browser test screenshot.');
    }
}

export async function appBrowser(
    t,
    {
        width = 1380,
        height = 1000,
        deviceScaleFactor,
        scenario = 'empty',
        initialize,
        colorScheme = 'light',
        persist = false,
    } = {}
) {
    let context;
    let activePage;
    const userDataDir = persist ? await fs.promises.mkdtemp(path.join(os.tmpdir(), 'bulkpixel-browser-')) : undefined;
    const server = http.createServer((request, response) => {
        const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
        if (pathname === '/favicon.ico') {
            response.writeHead(204).end();
            return;
        }
        const candidates = [
            path.resolve(root, `src/.${pathname === '/' ? '/index.html' : pathname}`),
            path.resolve(root, `.${pathname}`),
        ];
        const filename = candidates.find(
            candidate =>
                candidate.startsWith(`${root}${path.sep}`) &&
                fs.existsSync(candidate) &&
                fs.statSync(candidate).isFile()
        );
        if (!filename) {
            response.writeHead(404).end();
            return;
        }
        const mime = {
            '.html': 'text/html',
            '.js': 'text/javascript',
            '.css': 'text/css',
            '.png': 'image/png',
            '.svg': 'image/svg+xml',
            '.webp': 'image/webp',
            '.woff2': 'font/woff2',
        };
        response.writeHead(200, {
            'content-type': mime[path.extname(filename)] || 'application/octet-stream',
            'cache-control': 'no-store',
        });
        fs.createReadStream(filename).pipe(response);
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const errors = [];
    t.after(async () => {
        // The page-error assertion runs after teardown, so check those errors here too.
        if (!t.passed || errors.length) await captureFailure(t, activePage, origin);
        await context?.close();
        await new Promise(resolve => {
            server.closeAllConnections();
            server.close(resolve);
        });
        if (userDataDir) await fs.promises.rm(userDataDir, { recursive: true, force: true });
    });
    async function launchPage() {
        context = await engine.launchPersistentContext(userDataDir ?? '', {
            ...(engine === chromium ? { executablePath: requireChromeExecutable(), chromiumSandbox: true } : {}),
            viewport: { width, height },
            deviceScaleFactor,
            locale: 'en-US',
            colorScheme,
        });
        const page = context.pages()[0] ?? (await context.newPage());
        activePage = page;
        page.on('pageerror', error => errors.push(error.message));
        // Keep the mock and scenario in one script so scenario overrides always run last.
        await page.addInitScript({
            content:
                buildTauriMock(origin, buildFixtureData(), readWebsiteImportFixture()) +
                `
            window.__BULKPIXEL_TEST_EVENTS__ = screenshotEventListeners;
            window.__BULKPIXEL_TEST_COMMANDS__ = [];
            const originalInvoke = window.__TAURI__.core.invoke;
            window.__TAURI__.core.invoke = (command, args) => {
                window.__BULKPIXEL_TEST_COMMANDS__.push({ command, args });
                return originalInvoke(command, args);
            };
            ${initialize ? `(${initialize})();` : ''}
        `,
        });
        const response = await page.goto(`${origin}/index.html?screenshot=${scenario}`);
        assert.equal(response.status(), 200, 'the test server must serve the real app');
        try {
            await page.waitForFunction(
                () =>
                    document.querySelector('[data-oj-sidebar-toggle][aria-expanded]') &&
                    document.querySelector('#global-watcher-status')?.dataset.kind === 'watching',
                undefined,
                { timeout: 10000 }
            );
        } catch (cause) {
            const state = await page.evaluate(() => ({
                ready: document.readyState,
                sidebar: document.querySelector('[data-oj-sidebar]')?.outerHTML,
                status: document.querySelector('#global-watcher-status-label')?.textContent,
            }));
            throw new Error(JSON.stringify({ errors, state }), { cause });
        }
        await page.evaluate(() => document.fonts.ready);
        return page;
    }
    const page = await launchPage();
    t.after(() => assert.deepEqual(errors, [], 'app initialization and navigation must not raise browser errors'));
    return {
        page,
        origin,
        async restart() {
            await context.close();
            return launchPage();
        },
    };
}

export async function emitAppEvent(page, name, payload) {
    await page.evaluate(
        ([name, payload]) => {
            for (const listener of window.__BULKPIXEL_TEST_EVENTS__.get(name) || []) listener({ payload });
        },
        [name, payload]
    );
}
