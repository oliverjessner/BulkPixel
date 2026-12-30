import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('npm dev resolves Blood before starting Tauri, including in a new shell', t => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'BulkPixel tools ')));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const bin = join(root, 'bin');
    const cache = join(root, '.blood-cache/0.0.28-macos-arm64');
    const scripts = join(root, 'scripts');
    const env = { PATH: bin + ':/usr/bin:/bin' };
    for (const dir of [scripts, bin, join(cache, 'std-store')]) mkdirSync(dir, { recursive: true });
    for (const file of ['with-blood.sh', 'install-blood.sh']) {
        copyFileSync(new URL('../scripts/' + file, import.meta.url), join(scripts, file));
    }

    // Use real resolution and a local fixture. No network, compiler or GUI.
    function tool(file, body) {
        writeFileSync(file, '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
    }
    tool(join(bin, 'uname'), 'if [ "$1" = -s ]; then echo Darwin; else echo arm64; fi');
    tool(join(bin, 'rustc'), 'echo "host: aarch64-apple-darwin"');
    tool(join(bin, 'curl'), 'exit 1');
    tool(join(bin, 'tauri'), 'printf "%s\\n" "$BLOOD" "$@"');
    tool(join(cache, 'blood'), 'echo "blood 0.0.28"');
    writeFileSync(join(cache, 'std-store/sysroot.k2'), 'fixture');
    const args = [...pkg.scripts.dev.split(' ').slice(1), '--config', 'two words'];
    function dev(overrides = {}) {
        return execFileSync('/bin/sh', args, { cwd: root, env: { ...env, ...overrides }, encoding: 'utf8' });
    }

    const expected = path => path + '\ndev\n--config\ntwo words\n';
    const local = join(cache, 'blood');
    assert.equal(dev(), expected(local));
    const onPath = join(bin, 'blood');
    tool(onPath, 'echo "blood 0.0.27"');
    assert.equal(dev(), expected(local));
    tool(onPath, 'echo "blood 0.0.28"');
    assert.equal(dev(), expected(onPath));
    assert.equal(dev({ BLOOD: local }), expected(local));
    const missing = spawnSync('/bin/sh', args, {
        cwd: root,
        env: { ...env, BLOOD: join(root, 'missing') },
        encoding: 'utf8',
    });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Unset BLOOD/);
});
