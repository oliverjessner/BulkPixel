import { accessSync, constants } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
// Reuse the browser tools already locked through Fetchary.
const fetcharyRequire = createRequire(require.resolve('fetchary'));
export const puppeteer = fetcharyRequire('puppeteer-core');
const { Browser, computeExecutablePath, install } = fetcharyRequire('@puppeteer/browsers');
const cacheDir = path.join(root, 'node_modules/.cache/ui-browser');
const buildId = puppeteer.PUPPETEER_REVISIONS.chrome;

function executable(filename) {
    if (!filename) return false;
    try {
        accessSync(filename, constants.X_OK);
        return true;
    } catch {
        return false;
    }
}

export function requireChromeExecutable() {
    const candidates = process.env.CHROME_PATH
        ? [process.env.CHROME_PATH]
        : [
              computeExecutablePath({ cacheDir, browser: Browser.CHROME, buildId }),
              '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
              '/Applications/Chromium.app/Contents/MacOS/Chromium',
              '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
              '/usr/bin/google-chrome',
              '/usr/bin/google-chrome-stable',
              '/usr/bin/chromium',
              '/usr/bin/chromium-browser',
          ];
    const filename = candidates.find(executable);
    if (!filename) {
        throw new Error(
            'UI tests require an executable Chrome browser. Run npm run test:ui:install or set CHROME_PATH to a Chrome/Chromium executable.'
        );
    }
    return filename;
}

export async function installChrome() {
    const browser = await install({ cacheDir, browser: Browser.CHROME, buildId });
    if (!executable(browser.executablePath))
        throw new Error('Chrome installation did not produce an executable browser.');
    console.log(`Installed Chrome ${buildId}: ${browser.executablePath}`);
}
