import { cp, mkdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Tauri serves a static frontend. Copy the installed package, including its
// relative font/icon assets and licenses, without adding a frontend bundler.
const require = createRequire(import.meta.url);
const packageDirectory = path.dirname(require.resolve('oli-designsystem/package.json'));
const destination = fileURLToPath(new URL('../src/vendor/oli-designsystem/', import.meta.url));

await rm(destination, { recursive: true, force: true });
await mkdir(destination, { recursive: true });
await cp(path.join(packageDirectory, 'dist'), destination, { recursive: true });
for (const filename of ['LICENSE', 'THIRD-PARTY-NOTICES.md']) {
    await cp(path.join(packageDirectory, filename), path.join(destination, filename));
}

// i18next ships a standalone ES module. Keep it local for Tauri's self-only CSP.
const i18next = path.dirname(require.resolve('i18next/package.json'));
await cp(path.join(i18next, 'dist/esm/i18next.js'), path.join(destination, '../i18next.js'));
await cp(path.join(i18next, 'LICENSE'), path.join(destination, '../i18next-LICENSE'));

// Remove the previous generated copy so Tauri never packages both versions.
await rm(path.join(destination, '../oj-designsystem'), { recursive: true, force: true });
