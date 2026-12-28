import {
    copyFileSync,
    cpSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    renameSync,
    rmSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));

// Prepare everything outside Tauri's frontend directory before touching the live assets.
function prepare(root, next) {
    const require = createRequire(join(root, 'package.json'));
    const design = dirname(require.resolve('oli-designsystem/package.json'));
    const i18next = dirname(require.resolve('i18next/package.json'));
    const target = join(next, 'oli-designsystem');
    cpSync(join(design, 'dist'), target, { recursive: true });
    for (const name of ['index.js', 'styles.css', 'theme-init.js']) {
        if (!lstatSync(join(target, name)).isFile()) throw new Error(`Invalid design-system file: ${name}`);
    }
    for (const name of ['assets', 'licenses']) {
        if (!lstatSync(join(target, name)).isDirectory()) throw new Error(`Invalid design-system directory: ${name}`);
    }
    for (const name of ['LICENSE', 'THIRD-PARTY-NOTICES.md']) {
        copyFileSync(join(design, name), join(target, name));
    }
    copyFileSync(join(i18next, 'dist/esm/i18next.js'), join(next, 'i18next.js'));
    copyFileSync(join(i18next, 'LICENSE'), join(next, 'i18next-LICENSE'));
}

// Repeated prepare:ui calls must leave an unchanged distribution in place for running webviews.
function matches(source, destination) {
    const current = lstatSync(destination, { throwIfNoEntry: false });
    if (!current) return false;
    if (lstatSync(source).isFile()) return current.isFile() && readFileSync(source).equals(readFileSync(destination));
    if (!current.isDirectory()) return false;
    const entries = readdirSync(source).sort();
    const installed = readdirSync(destination).sort();
    if (entries.length !== installed.length || entries.some((name, i) => name !== installed[i])) return false;
    return entries.every(name => matches(join(source, name), join(destination, name)));
}

export function syncDesignSystem(root = projectRoot, rename = renameSync) {
    const vendor = join(root, 'src/vendor');
    const staging = mkdtempSync(join(root, '.bulkpixel-ui-'));
    const next = join(staging, 'next');
    const undo = [];
    let keepBackup = false;
    function move(from, to) {
        rename(from, to);
        undo.push([to, from]);
    }
    try {
        prepare(root, next);
        mkdirSync(vendor, { recursive: true });
        if (!lstatSync(vendor).isDirectory()) throw new Error('Expected src/vendor to be a local directory.');
        // Replace only managed entries. Replacing the complete distribution also removes obsolete files.
        for (const name of ['oli-designsystem', 'i18next.js', 'i18next-LICENSE', 'oj-designsystem']) {
            const live = join(vendor, name);
            const staged = join(next, name);
            const legacy = name === 'oj-designsystem';
            if (!legacy && matches(staged, live)) continue;
            if (lstatSync(live, { throwIfNoEntry: false })) move(live, join(staging, name));
            if (!legacy) move(staged, live);
        }
    } catch (error) {
        try {
            for (const [from, to] of undo.reverse()) rename(from, to);
        } catch (rollbackError) {
            keepBackup = true;
            throw new AggregateError([error, rollbackError], `UI rollback failed. Backups retained at ${staging}`);
        }
        throw error;
    } finally {
        if (!keepBackup) rmSync(staging, { recursive: true, force: true });
    }
}

if (import.meta.main) syncDesignSystem();
