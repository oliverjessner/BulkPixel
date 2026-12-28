import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { syncDesignSystem } from '../scripts/sync-designsystem.mjs';

function fixture(t) {
    const root = mkdtempSync(join(tmpdir(), 'bulkpixel-ui-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const script = join(root, 'scripts/sync-designsystem.mjs');
    const design = join(root, 'node_modules/oli-designsystem');
    const i18next = join(root, 'node_modules/i18next');
    const vendor = join(root, 'src/vendor');
    const installed = join(vendor, 'oli-designsystem');
    mkdirSync(dirname(script));
    copyFileSync(new URL('../scripts/sync-designsystem.mjs', import.meta.url), script);
    for (const dir of [design, i18next]) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'package.json'), '{}');
        writeFileSync(join(dir, 'LICENSE'), 'license');
    }
    mkdirSync(join(design, 'dist/assets/fonts'), { recursive: true });
    mkdirSync(join(design, 'dist/licenses'));
    for (const file of ['index.js', 'styles.css', 'theme-init.js', 'assets/fonts/ui.woff2', 'licenses/font.txt'])
        writeFileSync(join(design, 'dist', file), 'original');
    writeFileSync(join(design, 'THIRD-PARTY-NOTICES.md'), 'notices');
    mkdirSync(join(i18next, 'dist/esm'), { recursive: true });
    writeFileSync(join(i18next, 'dist/esm/i18next.js'), 'translations');
    const run = () => execFileSync(process.execPath, [script], { cwd: root, stdio: 'pipe' });
    run();
    return { root, design, i18next, vendor, installed, run };
}

test('sync removes obsolete files and directories and leaves unrelated vendor files alone', t => {
    const { design, vendor, installed, run } = fixture(t);
    mkdirSync(join(vendor, 'oj-designsystem'));
    writeFileSync(join(vendor, 'other.js'), 'unrelated');
    rmSync(join(design, 'dist/assets/fonts'), { recursive: true });
    writeFileSync(join(design, 'dist/assets/icon.svg'), 'new icon');
    run();
    assert.deepEqual(readdirSync(join(installed, 'assets')), ['icon.svg']);
    assert.equal(readFileSync(join(installed, 'assets/icon.svg'), 'utf8'), 'new icon');
    assert.equal(readFileSync(join(vendor, 'other.js'), 'utf8'), 'unrelated');
    assert.ok(!existsSync(join(vendor, 'oj-designsystem')));
});

test('repeating a sync does not replace files used by a running webview', t => {
    const { installed, vendor, run } = fixture(t);
    const files = [join(installed, 'index.js'), join(vendor, 'i18next.js')];
    const identity = () => files.map(file => statSync(file).ino);
    const before = identity();
    run();
    assert.deepEqual(identity(), before);
});

test('a missing dependency file leaves both installed packages intact', t => {
    const { design, i18next, installed, vendor, run } = fixture(t);
    writeFileSync(join(design, 'dist/index.js'), 'updated');
    writeFileSync(join(i18next, 'dist/esm/i18next.js'), 'new translations');
    rmSync(join(i18next, 'LICENSE'));
    assert.throws(run, /LICENSE/);
    assert.equal(readFileSync(join(installed, 'index.js'), 'utf8'), 'original');
    assert.equal(readFileSync(join(vendor, 'i18next.js'), 'utf8'), 'translations');
});

test('a distribution missing a required entry point cannot replace a working copy', t => {
    const { design, installed, run } = fixture(t);
    rmSync(join(design, 'dist/theme-init.js'));
    assert.throws(run, /theme-init\.js/);
    assert.equal(readFileSync(join(installed, 'theme-init.js'), 'utf8'), 'original');
});

test('a failed swap restores both packages and a later retry succeeds', t => {
    const { root, design, i18next, installed, vendor, run } = fixture(t);
    writeFileSync(join(design, 'dist/index.js'), 'updated');
    writeFileSync(join(i18next, 'dist/esm/i18next.js'), 'new translations');
    const translations = join(vendor, 'i18next.js');
    let failed = false;
    function failOnce(from, to) {
        if (!failed && to === translations) {
            failed = true;
            throw new Error('simulated rename failure');
        }
        renameSync(from, to);
    }
    assert.throws(() => syncDesignSystem(root, failOnce), /simulated rename failure/);
    assert.equal(readFileSync(join(installed, 'index.js'), 'utf8'), 'original');
    assert.equal(readFileSync(translations, 'utf8'), 'translations');
    assert.deepEqual(
        readdirSync(root).filter(name => name.startsWith('.bulkpixel-ui-')),
        []
    );
    run();
    assert.equal(readFileSync(join(installed, 'index.js'), 'utf8'), 'updated');
    assert.equal(readFileSync(translations, 'utf8'), 'new translations');
});

test('if restoration itself fails, the original directory remains available for recovery', t => {
    const { root, design, installed } = fixture(t);
    writeFileSync(join(design, 'dist/index.js'), 'updated');
    let backup;
    function failInstallAndRestore(from, to) {
        if (from === installed) backup = to;
        if (to === installed) throw new Error('destination unavailable');
        renameSync(from, to);
    }
    assert.throws(() => syncDesignSystem(root, failInstallAndRestore), /Backups retained/);
    assert.equal(readFileSync(join(backup, 'index.js'), 'utf8'), 'original');
});
