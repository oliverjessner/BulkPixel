import { cp, readFile, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Tauri serves a static frontend. Copy the installed package, including its
// relative font/icon assets and licenses, without adding a frontend bundler.
const require = createRequire(import.meta.url);
const packageDirectory = path.dirname(require.resolve('oli-designsystem/package.json'));
const destination = fileURLToPath(new URL('../src/vendor/oli-designsystem/', import.meta.url));

// Several workflows prepare the UI. Leave unchanged files available to running webviews.
async function changed(source, target) {
    if ((await stat(source)).isDirectory()) return true;
    try {
        return !(await readFile(source)).equals(await readFile(target));
    } catch (error) {
        if (error.code === 'ENOENT') return true;
        throw error;
    }
}

await cp(path.join(packageDirectory, 'dist'), destination, { recursive: true, filter: changed });
for (const filename of ['LICENSE', 'THIRD-PARTY-NOTICES.md']) {
    await cp(path.join(packageDirectory, filename), path.join(destination, filename), { filter: changed });
}

// i18next ships a standalone ES module. Keep it local for Tauri's self-only CSP.
const i18next = path.dirname(require.resolve('i18next/package.json'));
await cp(path.join(i18next, 'dist/esm/i18next.js'), path.join(destination, '../i18next.js'), { filter: changed });
await cp(path.join(i18next, 'LICENSE'), path.join(destination, '../i18next-LICENSE'), { filter: changed });

// Remove the previous generated copy so Tauri never packages both versions.
await rm(path.join(destination, '../oj-designsystem'), { recursive: true, force: true });
