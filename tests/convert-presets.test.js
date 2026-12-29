import assert from 'node:assert/strict';
import test from 'node:test';
import { buildConversionCommand, selectConvertPresets, validatePresetMarkers } from '../src/convert-presets.js';
import { buildConversionActionBar } from '../src/ui.js';

const custom = {
    format: 'jpeg', quality: 90, resizeMode: 'height', width: '1200', height: '600',
    filenameMode: 'prefix', filenameComponent: 'manual-', outputDirectory: '/manual',
};
const web = { ...custom, id: 1, name: 'Web', format: 'webp', outputDirectory: '/web', filenameComponent: 'web-' };
const archive = { ...custom, id: 2, name: 'Archive', format: 'png', filenameMode: 'postfix', filenameComponent: '-archive' };

test('only the single export uses edited settings, and clearing restores every custom field', () => {
    const state = {
        ...custom, presets: [web, archive], selectedPresetIds: [], convertDrafts: new Map(), images: [{ path: '/source.png' }],
    };
    const manual = buildConversionCommand(state);
    selectConvertPresets(state, ['1']);
    Object.assign(state, { quality: 75, height: '300', filenameComponent: 'edited-', outputDirectory: '/temporary' });
    const edited = buildConversionCommand(state);
    assert.deepEqual(edited, {
        command: 'bulk_convert_images',
        args: { request: {
            images: [{ path: '/source.png' }], format: 'webp', resize: { width: null, height: 300 },
            quality: 75, transform: 'identity', crop: {mode:'original'}, filenameMode: 'prefix', filenameComponent: 'edited-', outputDir: '/temporary',
        } },
    });
    selectConvertPresets(state, ['1', '2']);
    assert.deepEqual(buildConversionCommand(state), {
        command: 'bulk_convert_presets', args: { images: [{ path: '/source.png' }], presetIds: [1, 2] },
    });
    selectConvertPresets(state, ['2']);
    assert.equal(state.format, 'png');
    selectConvertPresets(state, ['1', '2']);
    selectConvertPresets(state, ['1']);
    assert.deepEqual(buildConversionCommand(state), edited);
    selectConvertPresets(state, []);
    assert.deepEqual(buildConversionCommand(state), manual);
    selectConvertPresets(state, ['1']);
    assert.equal(state.quality, 90);
    assert.equal(state.outputDirectory, '/web');
});

test('the marker rule applies only to multi-export and checks whitespace and duplicate markers', () => {
    const empty = { ...archive, filenameComponent: '   ' };
    assert.equal(validatePresetMarkers([empty]), '');
    assert.match(validatePresetMarkers([web, empty]), /Archive.*no prefix/);
    assert.match(validatePresetMarkers([web, { ...web, filenameComponent: ' web- ' }]), /same prefix/);
    assert.equal(validatePresetMarkers([web, archive]), '');
});

test('job size and completion use output counts, even when every file fails', () => {
    const state = { images: Array(10).fill({}), selectedPresetIds: ['1','2','3'], status: { kind: 'info' } };
    const ready = buildConversionActionBar(state);
    assert.equal(ready.primary, '10 images × 3 presets');
    assert.equal(ready.secondary, '30 files will be created');
    assert.equal(ready.convertLabel, 'Convert 30 Files');
    state.summary = { multi: true, successCount: 30, failureCount: 0 };
    assert.match(buildConversionActionBar(state).primary, /^30 files created/);
    state.summary = { multi: true, successCount: 0, failureCount: 30 };
    assert.equal(buildConversionActionBar(state).primary, 'No files were created.');
});
