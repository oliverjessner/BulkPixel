import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { getLanguage, localizedMessage, setLanguage, t } from '../src/i18n.js';
import { buildDeletePresetConfirmation, formatBytes, formatDuration, formatMegapixels } from '../src/formatters.js';
import { buildConversionActionBar, buildGlobalWatcherStatus } from '../src/ui.js';
import { parseImageUrls } from '../src/url-import.js';
import labels from '../src/locales/labels.js';
import widgets from '../src/locales/widgets.js';
import messages from '../src/locales/messages.js';
import metadata from '../src/locales/metadata.js';
import native from '../src/locales/native.js';
import plurals from '../src/locales/plurals.js';

afterEach(() => setLanguage('en'));

test('translation catalogs preserve every placeholder and have unique source keys', () => {
    const seen = new Set();
    const fields = text => (text.match(/\{\w+\}/g) ?? []).sort();
    for (const catalog of [labels, widgets, messages, native, metadata]) {
        for (const [source, german] of Object.entries(catalog)) {
            assert.ok(!seen.has(source), source);
            seen.add(source);
            assert.ok(german.trim());
            assert.deepEqual(fields(source), fields(german), source);
        }
    }
    assert.deepEqual(Object.keys(plurals.en).sort(), Object.keys(plurals.de).sort());
    for (const key of Object.keys(plurals.en)) {
        assert.deepEqual(fields(plurals.en[key]), fields(plurals.de[key]), key);
    }
});

test('formats German amounts, plural forms, validation and partial conversion results', () => {
    setLanguage('de');
    assert.equal(t('image', { count: 0 }), '0 Bilder');
    assert.equal(t('image', { count: 1 }), '1 Bild');
    assert.equal(t('image', { count: 3 }), '3 Bilder');
    assert.equal(formatBytes(1536), '1,5 KB');
    assert.equal(formatMegapixels(1500, 1000), '1,5 MP');
    assert.equal(formatDuration(61000), '1 Min. 1 Sek.');
    assert.equal(parseImageUrls('file:///test.png').errors[0], 'Zeile 1: Nur HTTP- und HTTPS-URLs werden unterstützt.');
    assert.equal(buildGlobalWatcherStatus({ magicDirectories: [{ enabled: true }] }).label, 'Überwachung: 1 Ordner');
    const bar = buildConversionActionBar({
        images: [{}, {}],
        status: { kind: 'warning' },
        summary: { successCount: 1, failureCount: 1, totalDeltaBytes: -1536, totalPercentChange: -12.5 },
    });
    assert.equal(bar.primary, '1 von 2 Bildern konvertiert · 1 fehlgeschlagen');
    assert.equal(bar.secondary, 'Ausgabe um 1,5 KB größer (12,5%)');
    setLanguage('fr');
    assert.equal(getLanguage(), 'en');
    assert.equal(formatBytes(1536), '1.5 KB');
});

test('interpolates names and translated native errors as text and preserves unknown diagnostics', () => {
    setLanguage('de');
    const name = '<b>{name} $t(Settings) & "Test"</b>';
    assert.equal(buildDeletePresetConfirmation(name), 'Vorlage „' + name + '“ löschen?');
    assert.equal(
        localizedMessage('Output file already exists: /tmp/' + name),
        'Ausgabedatei existiert bereits: /tmp/' + name
    );
    assert.equal(localizedMessage('The image server returned HTTP 404.'), 'Der Bildserver meldet HTTP 404.');
    assert.equal(localizedMessage('Custom error: ' + name), 'Custom error: ' + name);
});
