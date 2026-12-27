import { spawnSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const [mode, ...extra] = process.argv.slice(2);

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
        const env = { ...process.env };
        if (mode === 'ui') {
            const { requireChromeExecutable } = await import('./ui-browser.mjs');
            env.CHROME_PATH = requireChromeExecutable();
        }
        const flags = mode === 'unit' ? ['--test', '--test-timeout=30000'] : ['--test'];
        const result = spawnSync(process.execPath, [...flags, ...files], { cwd: root, env, stdio: 'inherit' });
        if (result.error) throw result.error;
        process.exitCode = result.status ?? 1;
    }
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
