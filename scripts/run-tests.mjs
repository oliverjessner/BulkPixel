import { spawnSync } from 'node:child_process';
import { accessSync, constants, globSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const [mode, ...extra] = process.argv.slice(2);

function run(files, flags, env = process.env) {
    const result = spawnSync(process.execPath, ['--test', ...flags, ...files], { cwd: root, env, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exitCode = result.status ?? 1;
}

try {
    if (extra.length || !['unit', 'ui', 'install'].includes(mode))
        throw new Error('Usage: node scripts/run-tests.mjs unit|ui|install');
    if (mode === 'install') {
        const { installChrome } = await import('./ui-browser.mjs');
        await installChrome();
    } else {
        const files = globSync('tests/**/*.test.js', { cwd: root })
            .filter(name => name.endsWith('-browser.test.js') === (mode === 'ui'))
            .sort();
        if (!files.length) throw new Error(`No ${mode} tests found.`);
        if (mode === 'unit') {
            run(files, ['--test-timeout=30000']);
        } else {
            const { requireChromeExecutable } = await import('./ui-browser.mjs');
            const { webkit } = await import('playwright');
            const chrome = requireChromeExecutable();
            try {
                accessSync(webkit.executablePath(), constants.X_OK);
            } catch (cause) {
                throw new Error('WebKit is required. Run npm run test:ui:install.', { cause });
            }
            // Report both engines even if the first suite fails. A later pass must not clear the failure.
            for (const engine of ['chromium', 'webkit']) {
                console.log(`Running ${files.length} UI suites on ${engine}`);
                run(files, [], { ...process.env, CHROME_PATH: chrome, BULKPIXEL_UI_ENGINE: engine });
            }
        }
    }
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
