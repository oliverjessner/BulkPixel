import { t } from './i18n.js';
import { activeCrop, cropDraft } from './crop.js';

function settingsSnapshot(settings) {
    return {
        format: settings.format,
        quality: Number(settings.quality),
        transform: settings.transform ?? 'identity',
        cropDraft: settings.cropDraft ? structuredClone(settings.cropDraft) : cropDraft(settings.crop),
        autoWidth: settings.autoWidth ?? false,
        resizeMode: settings.resizeMode,
        width: String(settings.width ?? ''),
        height: String(settings.height ?? ''),
        filenameComponent: settings.filenameComponent ?? '',
        filenameMode: settings.filenameMode,
        outputDirectory: settings.outputDirectory,
    };
}

// Drafts belong to the current selection session. A multi-export always uses
// the stored presets, including when a single preset has an unsaved draft.
export function selectConvertPresets(state, ids, { reload = false } = {}) {
    const previous = state.selectedPresetIds;
    if (previous.length <= 1) {
        state.convertDrafts.set(previous[0] ?? 'custom', settingsSnapshot(state));
    }
    state.selectedPresetIds = ids;
    if (ids.length > 1) return;

    const id = ids[0] ?? 'custom';
    if (reload) state.convertDrafts.delete(id);
    const draft = state.convertDrafts.get(id);
    const preset = state.presets.find(item => String(item.id) === id);
    Object.assign(state, draft ?? settingsSnapshot(preset));
    if (!ids.length) state.convertDrafts.clear();
}

export function validatePresetMarkers(presets) {
    if (presets.length < 2) return '';
    const markers = new Set();
    for (const preset of presets) {
        const component = preset.filenameComponent?.trim();
        if (!component) {
            return t('Preset collision risk: "{name}" has no prefix or postfix.', { name: preset.name });
        }
        const marker = `${preset.filenameMode}:${component}`;
        if (markers.has(marker)) {
            return t('Preset collision risk: selected presets use the same prefix or postfix.');
        }
        markers.add(marker);
    }
    return '';
}

// Compare takes the same effective image settings as an export, without paths or destinations.
export function exportSettings(state) {
    return {
        format: state.format,
        resize: {
            width: state.resizeMode === 'width' && state.width ? Number(state.width) : null,
            height: state.resizeMode === 'height' && state.height ? Number(state.height) : null,
        },
        quality: state.quality,
        transform: state.transform ?? 'identity',
        crop: state.cropDraft ? activeCrop(state.cropDraft) : activeCrop(cropDraft(state.crop)),
    };
}

export function buildConversionCommand(state) {
    const images = state.images.map(image => ({ path: image.path }));
    if (state.selectedPresetIds.length > 1) {
        return {
            command: 'bulk_convert_presets',
            args: { images, presetIds: state.selectedPresetIds.map(Number) },
        };
    }

    const request = {
        images,
        ...exportSettings(state),
        filenameComponent: state.filenameComponent,
        filenameMode: state.filenameMode,
        outputDir: state.outputDirectory,
    };
    return { command: 'bulk_convert_images', args: { request } };
}
