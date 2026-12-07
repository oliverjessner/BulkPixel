import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = filename => readFile(new URL(`../${filename}`, import.meta.url), 'utf8');

test('npm, Tauri and Cargo share the release version, including both lockfiles', async () => {
    const [manifest, lockfile, tauri, cargo, cargoLock] = await Promise.all([
        read('package.json'), read('package-lock.json'), read('src-tauri/tauri.conf.json'),
        read('src-tauri/Cargo.toml'), read('src-tauri/Cargo.lock'),
    ]);
    const expected = JSON.parse(manifest).version;
    assert.equal(JSON.parse(lockfile).version, expected);
    assert.equal(JSON.parse(lockfile).packages[''].version, expected);
    assert.equal(JSON.parse(tauri).version, expected);
    assert.equal(cargo.match(/\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m)?.[1], expected);
    assert.equal(cargoLock.match(/\[\[package\]\]\nname = "bulkpixel"\nversion = "([^"]+)"/)?.[1], expected);
});
