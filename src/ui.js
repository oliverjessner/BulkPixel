import { getLanguage, localizedMessage, metadataLabel, t } from './i18n.js';
import {
    buildPrivacySummary,
    buildResultTone,
    buildSummaryDeltaText,
    filterMetadataEntries,
    formatAspectRatio,
    formatBytes,
    formatDimensions,
    formatMegapixels,
    formatPercent,
    pluralize,
} from './formatters.js';
import { createMultiselect, initDropdowns } from './vendor/oli-designsystem/index.js';
import { renderExportSections } from './export-settings.js';
import { activeCrop, originalCrop, cropError, cropRect, cropSummary, exportDimensions } from './crop.js';
import { orientThumbnail, transformedDimensions, transformLabel } from './transform.js';

const presetDropdownCleanups = new WeakMap();
const presetListSnapshots = new WeakMap();
const presetPickerSnapshots = new WeakMap();

export function renderApp(state, elements) {
    renderGlobalWatcherStatus(state, elements);
    renderView(state, elements);
    renderControls(state, elements);
    renderPresetPicker(state, elements);
    renderPresetForm(state, elements);
    renderPresetList(state, elements);
    renderMagicDirectoryForm(state, elements);
    renderMagicDirectoryList(state, elements);
    renderConversionActionBar(state, elements);
    renderPreview(state, elements);
    renderImageInspector(state, elements);
}

function renderGlobalWatcherStatus(state, elements) {
    const watcherStatus = buildGlobalWatcherStatus(state);
    elements.globalWatcherStatus.dataset.kind = watcherStatus.kind;
    const activeTone =
        watcherStatus.kind === 'error'
            ? 'error'
            : watcherStatus.kind === 'watching'
              ? 'success'
              : watcherStatus.kind === 'processing'
                ? 'info'
                : '';
    for (const tone of ['success', 'error', 'info']) {
        elements.globalWatcherStatus.classList.toggle(`oj-status-${tone}`, activeTone === tone);
    }
    elements.globalWatcherStatus.title = watcherStatus.detail;
    elements.globalWatcherStatusLabel.textContent = watcherStatus.label;
}

function activityText(activity) {
    return activity.values ? t(activity.text, activity.values) : localizedMessage(activity.text);
}

export function buildGlobalWatcherStatus(state) {
    const directories = state.magicDirectories ?? [];
    const activeCount = directories.filter(directory => directory.enabled).length;
    const activity = state.magicActivity ?? { kind: 'info', text: '' };

    if (activity.kind === 'error') {
        return {
            kind: 'error',
            label: t('Watched folder error'),
            detail: activityText(activity) || t('Watched folder error.'),
            activeCount,
        };
    }

    if (state.magicDirectoryChangeDetected) {
        return {
            kind: 'processing',
            label: activeCount
                ? t('Processing · {folders}', { folders: pluralize('folder', activeCount) })
                : t('Processing'),
            detail: activityText(activity) || t('Processing files from watched folders.'),
            activeCount,
        };
    }

    if (activeCount > 0) {
        return {
            kind: 'watching',
            label: t('Watching {folders}', { folders: pluralize('folder', activeCount) }),
            detail: t('Watched folders are active while BulkPixel is open.'),
            activeCount,
        };
    }

    if (directories.length > 0) {
        return {
            kind: 'idle',
            label: t('No active folders'),
            detail: t('All configured watched folders are disabled.'),
            activeCount,
        };
    }

    return {
        kind: 'idle',
        label: t('No watched folders'),
        detail: t('No watched folders are configured.'),
        activeCount,
    };
}

function renderControls(state, elements) {
    renderExportSections(state, elements);
    const hasImages = state.images.length > 0;
    elements.renderCrop({
        busy: state.isProcessing,
        hasImages,
        summary: elements.cropSummary,
        message: state.selectedPresetIds.length > 1 ? '' : state.cropCheck.warning || state.cropCheck.error,
    });
    elements.dropzone.hidden = hasImages;
    elements.imagesView.hidden = !hasImages;
    elements.loadedDropOverlay.hidden = !hasImages || !state.dragActive;
    elements.dropzone.dataset.ojState = state.dragActive ? 'drag-active' : state.isImporting ? 'loading' : 'idle';
    elements.dropzone.disabled = state.isProcessing || state.isImporting;
    elements.dropzone.setAttribute('aria-disabled', String(elements.dropzone.disabled));
    elements.chooseImagesButton.disabled = elements.dropzone.disabled;
    for (const button of elements.urlImportButtons) button.disabled = elements.dropzone.disabled;
    elements.dropzoneTitle.textContent = state.dragActive ? t('Drop images to add them') : t('Drop images here');

    for (const option of elements.formatOptions) {
        const isActive = option.dataset.format === state.format;
        option.checked = isActive;
        option.disabled = state.isProcessing;
    }

    for (const option of elements.resizeModeOptions) {
        const isActive = option.dataset.mode === state.resizeMode;
        option.checked = isActive;
        option.disabled = state.isProcessing;
    }

    const resizeInputs = buildResizeInputState(state);
    elements.widthInput.value = resizeInputs.widthValue;
    elements.heightInput.value = resizeInputs.heightValue;
    elements.widthInput.readOnly = resizeInputs.widthReadOnly;
    elements.heightInput.readOnly = resizeInputs.heightReadOnly;
    elements.widthInput.disabled = state.isProcessing;
    elements.heightInput.disabled = state.isProcessing;

    elements.qualitySlider.value = String(state.quality);
    elements.qualitySlider.disabled = state.isProcessing || state.format === 'png';
    elements.qualityValue.textContent = state.format === 'png' ? t('Lossless') : String(state.quality);

    elements.prefixInput.value = state.filenameComponent;
    elements.prefixInput.disabled = state.isProcessing;
    elements.prefixInput.placeholder = state.filenameMode === 'prefix' ? t('Enter prefix') : t('Enter postfix');

    if (elements.filenameToggle) {
        const toggleButtons = elements.filenameToggle.querySelectorAll('.toggle-button');
        for (const button of toggleButtons) {
            const isActive = button.dataset.mode === state.filenameMode;
            button.checked = isActive;
            button.disabled = state.isProcessing;
        }
    }

    elements.outputPath.textContent = state.outputDirectory || t('Loading your default Downloads folder...');
    elements.outputPath.title = state.outputDirectory;
    elements.chooseFolderButton.disabled = state.isProcessing;
    elements.showOutputFolderButton.disabled = !state.outputDirectory;

    elements.addImagesButton.disabled = state.isProcessing || state.isImporting;
    elements.previewMeta.textContent = hasImages ? buildImageLibraryMeta(state.images) : '';
}

function renderView(state, elements) {
    const isConvertView = state.view === 'convert';

    elements.settingsView.hidden = state.view !== 'settings';
    elements.convertView.hidden = !isConvertView;
    elements.presetsView.hidden = state.view !== 'presets';
    elements.magicView.hidden = state.view !== 'magic';
    elements.convertActionBar.hidden = !isConvertView;

    for (const button of elements.appModeButtons) {
        const isActive = button.dataset.view === state.view;
        if (isActive) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
    }
}

function renderMagicDirectoryForm(state, elements) {
    const form = state.magicDirectoryForm;
    const isSaving = state.isMagicDirectorySaving;

    elements.magicFormTitle.textContent = form.id ? t('Edit Watched Folder') : t('Add Watched Folder');
    elements.magicNameInput.value = form.name;
    elements.magicNameInput.disabled = isSaving;
    elements.magicDirectoryPath.textContent = form.path || t('Choose a directory to watch...');
    elements.magicDirectoryPath.title = form.path;
    elements.magicChooseDirectoryButton.disabled = isSaving;
    elements.magicResetButton.disabled = isSaving;

    for (const option of elements.magicFormatOptions) {
        const isActive = form.formats.includes(option.dataset.format);
        option.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        option.disabled = isSaving;
    }

    if (!state.presets.length) {
        elements.magicPresetOptions.replaceChildren(
            buildPresetEmptyState(t('Create a preset before adding a watched folder.'))
        );
    } else {
        elements.magicPresetOptions.replaceChildren(
            ...state.presets.map(preset => buildMagicPresetOption(preset, form.presetIds.includes(preset.id), isSaving))
        );
    }

    elements.magicEnabledButton.checked = form.enabled;
    elements.magicEnabledButton.disabled = isSaving;
    elements.magicOverwriteButton.checked = form.overwrite;
    elements.magicOverwriteButton.disabled = isSaving;
    elements.magicSaveButton.disabled = isSaving || !state.presets.length;
    elements.magicSaveButton.textContent = isSaving
        ? t('Saving Watched Folder...')
        : form.id
          ? t('Update Watched Folder')
          : t('Save Watched Folder');
}

function renderMagicDirectoryList(state, elements) {
    elements.magicCount.textContent = String(state.magicDirectories.length);
    elements.magicActivity.textContent = activityText(state.magicActivity);
    elements.magicActivity.dataset.ojKind = state.magicActivity.kind;

    if (state.magicDirectoriesLoading) {
        elements.magicList.replaceChildren(buildPresetEmptyState(t('Loading watched folders...')));
        return;
    }
    if (!state.magicDirectories.length) {
        elements.magicList.replaceChildren(buildPresetEmptyState(t('No watched folders saved yet.')));
        return;
    }
    elements.magicList.replaceChildren(
        ...state.magicDirectories.map(directory => buildMagicDirectoryCard(directory, state.presets))
    );
}

function renderPresetPicker(state, elements) {
    const { presets, selectedPresetIds: ids } = state;
    const language = getLanguage();
    const previous = presetPickerSnapshots.get(elements.convertPresets);
    if (previous?.language === language && previous.presets === presets && previous.ids === ids) return;

    if (previous?.language !== language) {
        elements.presetPicker?.dispose();
        elements.presetPicker = createMultiselect({
            label: t('Presets'),
            labels: {
                placeholder: t('Custom'),
                search: t('Search presets'),
                searchPlaceholder: t('Search presets...'),
                reset: t('Reset selection'),
                empty: t('No presets saved yet.'),
                noResults: t('No matching presets.'),
            },
            formatSelection(options) {
                if (options.length > 1) return t('{count} presets selected', { count: options.length });
                return options[0]?.label ?? t('Custom');
            },
        });
        elements.convertPresets.replaceChildren(elements.presetPicker.node);
    }
    const picker = elements.presetPicker;
    if (previous?.language !== language || previous.presets !== presets) {
        picker.setOptions(presets.map(preset => ({ value: String(preset.id), label: preset.name })));
    }
    const checked = picker.value();
    if (checked.length !== ids.length || checked.some((id, index) => id !== ids[index])) {
        picker.setValue(ids);
    }
    const multi = ids.length > 1;
    const scroll = elements.exportPreview.parentElement;
    const wasMulti = previous?.ids.length > 1;
    const settingsOffset = wasMulti ? previous.settingsOffset : scroll.scrollTop;
    presetPickerSnapshots.set(elements.convertPresets, { presets, language, ids, settingsOffset });
    elements.conversionFields.inert = multi;
    elements.exportPreview.hidden = !multi;
    elements.outputPath.hidden = multi;
    elements.outputActions.hidden = multi;
    elements.presetDirectories.hidden = !multi;
    const selected = multi ? presets.filter(preset => ids.includes(String(preset.id))) : [];
    elements.exportPresets.replaceChildren(...selected.map(buildExportPreset));
    const paths = [...new Set(selected.map(preset => preset.outputDirectory))];
    elements.presetDirectories.title = paths.join('\n');
    elements.presetDirectories.textContent =
        paths.length > 1
            ? t('{count} output folders', { count: paths.length }) + ' · ' + paths.join(' · ')
            : (paths[0] ?? '');
    if (multi !== wasMulti) scroll.scrollTop = multi ? 0 : settingsOffset;
}

function buildExportPreset(preset) {
    const card = document.createElement('article');
    card.className = 'oj-panel oj-panel-compact export-preset';
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'oj-icon-button';
    remove.dataset.presetId = String(preset.id);
    remove.setAttribute('aria-label', t('Remove {name}', { name: preset.name }));
    remove.append(buildIcon('xmark'));
    card.append(buildPresetDetails(preset, true), remove);
    return card;
}

function renderPresetForm(state, elements) {
    const form = state.presetForm;
    const isSaving = state.isPresetSaving;
    elements.renderPresetTransform(form.transform, isSaving);
    elements.renderPresetCrop({ busy: isSaving, hasImages: state.images.length > 0 });

    elements.presetFormTitle.textContent = form.id ? t('Edit Preset') : t('Create Preset');
    elements.presetNameInput.value = form.name;
    elements.presetNameInput.disabled = isSaving;

    for (const option of elements.presetFormatOptions) {
        const isActive = option.dataset.format === form.format;
        option.checked = isActive;
        option.disabled = isSaving;
    }

    for (const button of elements.presetResizeModeOptions) {
        const isActive = button.dataset.mode === form.resizeMode;
        button.checked = isActive;
        button.disabled = isSaving;
    }

    elements.presetWidthInput.value = form.width;
    elements.presetHeightInput.value = form.height;
    elements.presetWidthInput.disabled = isSaving || form.resizeMode !== 'width';
    elements.presetHeightInput.disabled = isSaving || form.resizeMode !== 'height';
    elements.presetWidthInput.placeholder = form.resizeMode === 'width' ? t('Width') : t('Auto');
    elements.presetHeightInput.placeholder = form.resizeMode === 'height' ? t('Height') : t('Auto');

    elements.presetQualitySlider.value = String(form.quality);
    elements.presetQualitySlider.disabled = isSaving || form.format === 'png';
    elements.presetQualityValue.textContent = form.format === 'png' ? t('Lossless') : String(form.quality);

    for (const button of elements.presetFilenameModeOptions) {
        const isActive = button.dataset.mode === form.filenameMode;
        button.checked = isActive;
        button.disabled = isSaving;
    }

    elements.presetFilenameInput.value = form.filenameComponent;
    elements.presetFilenameInput.disabled = isSaving;
    elements.presetFilenameInput.placeholder = form.filenameMode === 'prefix' ? t('Enter prefix') : t('Enter postfix');
    elements.presetOutputPath.textContent = form.outputDirectory || t('Choose an output folder...');
    elements.presetOutputPath.title = form.outputDirectory;
    elements.presetChooseFolderButton.disabled = isSaving;
    elements.presetResetButton.disabled = isSaving;
    elements.presetSaveButton.disabled = isSaving || Boolean(cropError(activeCrop(form.cropDraft)));
    elements.presetSaveButton.textContent = isSaving
        ? t('Saving Preset...')
        : form.id
          ? t('Update Preset')
          : t('Save Preset');
}

function renderPresetList(state, elements) {
    elements.presetCount.textContent = String(state.presets.length);
    const previous = presetListSnapshots.get(elements.presetList);
    if (
        previous?.presets === state.presets &&
        previous.loading === state.presetsLoading &&
        previous.language === getLanguage()
    ) {
        return;
    }
    presetDropdownCleanups.get(elements.presetList)?.();
    presetDropdownCleanups.delete(elements.presetList);
    presetListSnapshots.set(elements.presetList, {
        presets: state.presets,
        loading: state.presetsLoading,
        language: getLanguage(),
    });

    if (state.presetsLoading) {
        elements.presetList.replaceChildren(buildPresetEmptyState(t('Loading presets...')));
        return;
    }

    if (!state.presets.length) {
        elements.presetList.replaceChildren(buildPresetEmptyState(t('No presets saved yet.')));
        return;
    }

    elements.presetList.replaceChildren(...state.presets.map(buildPresetCard));
    presetDropdownCleanups.set(elements.presetList, initDropdowns(elements.presetList));
}

export function renderConversionActionBar(state, elements) {
    const actionBar = buildConversionActionBar(state);

    elements.statusText.textContent = actionBar.primary;
    elements.statusText.dataset.ojKind = actionBar.tone;
    elements.statusMeta.textContent = actionBar.secondary;
    elements.statusMeta.hidden = !actionBar.secondary;
    elements.statusSymbol.replaceChildren(
        ...(actionBar.symbol
            ? [buildIcon(actionBar.tone === 'success' ? 'check' : actionBar.tone === 'error' ? 'xmark' : 'exclamation')]
            : [])
    );
    elements.statusSymbol.dataset.ojKind = actionBar.tone;
    elements.statusSymbol.hidden = !actionBar.symbol;
    elements.statusSpinner.hidden = !actionBar.showSpinner;

    elements.removeAllButton.hidden = !actionBar.showClear;
    elements.removeAllButton.disabled = state.isProcessing || state.isImporting;
    elements.actionShowOutputButton.hidden = !actionBar.showFinder;
    elements.actionShowOutputButton.disabled = state.isProcessing || !state.outputDirectory;
    elements.convertButton.textContent = actionBar.convertLabel;
    elements.convertButton.setAttribute('aria-busy', String(state.isProcessing));
    elements.convertButton.disabled = actionBar.convertDisabled;
}

export function buildConversionActionBar(state) {
    const imageCount = state.images.length;
    const hasImages = imageCount > 0;
    const presetCount = state.selectedPresetIds?.length ?? 0;
    const multi = presetCount > 1;
    const fileCount = imageCount * presetCount;
    const convertLabel = state.isProcessing
        ? t('Converting...')
        : !hasImages
          ? t('Convert')
          : multi
            ? t('Convert {count} Files', { count: fileCount })
            : t('Convert {images}', { images: pluralize('Image', imageCount) });
    const base = {
        tone: 'info',
        primary: '',
        secondary: '',
        symbol: '',
        showSpinner: false,
        showClear: hasImages,
        showFinder: false,
        convertLabel,
        convertDisabled: state.isProcessing || state.isImporting || !hasImages || Boolean(state.validationMessage),
    };

    if (state.isProcessing) {
        return {
            ...base,
            primary: state.conversionProgress
                ? t('Processing files · {completed} of {total}', state.conversionProgress)
                : t('Converting {images}...', { images: pluralize('image', imageCount) }),
            secondary: t('Please keep BulkPixel open.'),
            showSpinner: true,
        };
    }

    if (state.isImporting) {
        return {
            ...base,
            primary: localizedMessage(state.status.text),
            secondary: t('Please wait while BulkPixel checks the files.'),
            showSpinner: true,
        };
    }

    if (state.validationMessage) {
        return {
            ...base,
            tone: 'warning',
            primary: state.validationMessage,
            symbol: '!',
            showClear: hasImages,
        };
    }

    if (state.summary && Number(state.summary.successCount ?? 0) <= 0) {
        return buildConversionResultActionBar(state, base);
    }

    if (state.status.kind === 'error') {
        return {
            ...base,
            tone: 'error',
            primary: localizedMessage(state.status.text),
            secondary: hasImages ? t('Review the current settings or image results.') : '',
            symbol: '×',
        };
    }

    if (state.summary) {
        return buildConversionResultActionBar(state, base);
    }

    if (state.cropCheck?.warning)
        return {
            ...base,
            tone: 'warning',
            primary: state.cropCheck.warning,
            symbol: '!',
            secondary: t('Compatible images will still be exported.'),
            showClear: hasImages,
        };

    if (hasImages && multi) {
        return {
            ...base,
            primary: t('{images} × {count} presets', { images: pluralize('image', imageCount), count: presetCount }),
            secondary: t('{count} files will be created', { count: fileCount }),
        };
    }

    if (hasImages) {
        const totalInputSize = getTotalInputSize(state.images);
        return {
            ...base,
            primary: buildConversionJobSummary(state),
            secondary: totalInputSize === null ? '' : t('{size} input', { size: formatBytes(totalInputSize) }),
            showClear: true,
        };
    }

    if (state.status.kind === 'warning') {
        return {
            ...base,
            tone: 'warning',
            primary: localizedMessage(state.status.text),
            symbol: '!',
        };
    }

    return {
        ...base,
        primary: t('No images selected'),
        secondary: t('Add images to begin.'),
    };
}

function buildConversionResultActionBar(state, base) {
    const summary = state.summary;
    const successCount = Number(summary.successCount ?? 0);
    const failureCount = Number(summary.failureCount ?? 0);
    const totalCount = successCount + failureCount;

    if (successCount <= 0) {
        return {
            ...base,
            tone: 'error',
            primary: summary.multi ? t('No files were created.') : t('No images were converted.'),
            secondary: t('Review the errors in the image list.'),
            symbol: '×',
        };
    }

    const sizeChange = buildSummaryDeltaText(
        Number(summary.totalDeltaBytes ?? 0),
        Number(summary.totalPercentChange ?? 0)
    );
    const sizeComparison = buildSizeComparison(summary);

    if (failureCount > 0) {
        return {
            ...base,
            tone: 'warning',
            primary: t(
                summary.multi
                    ? '{success} of {total} files created · {failed} failed'
                    : '{success} of {total} images converted · {failed} failed',
                { success: successCount, total: totalCount, failed: failureCount }
            ),
            secondary: sizeComparison ? `${sizeComparison} · ${sizeChange}` : sizeChange,
            symbol: '!',
            showFinder: !summary.multi,
        };
    }

    return {
        ...base,
        tone: 'success',
        primary: summary.multi
            ? t('{count} files created · {change}', { count: successCount, change: sizeChange })
            : t('{images} converted · {change}', { images: pluralize('image', successCount), change: sizeChange }),
        secondary: sizeComparison,
        symbol: '✓',
        showFinder: !summary.multi,
    };
}

export function buildConversionJobSummary(state) {
    return [
        pluralize('image', state.images.length),
        `${buildInputFormatSummary(state.images)} → ${normalizeFormatLabel(state.format)}`,
        buildResizeSummary(state),
    ].join(' · ');
}

export function buildInputFormatSummary(images) {
    const formats = new Set(images.map(image => normalizeFormatLabel(image.fileType)).filter(Boolean));

    if (formats.size !== 1) {
        return t('Mixed');
    }

    return formats.values().next().value;
}

export function getTotalInputSize(images) {
    if (!images.length) {
        return null;
    }

    const sizes = images.map(image => Number(image.fileSize));
    if (sizes.some(size => !Number.isFinite(size) || size < 0)) {
        return null;
    }

    return sizes.reduce((total, size) => total + size, 0);
}

export function buildImageLibraryMeta(images) {
    const count = pluralize('Image', images.length);
    const totalSize = getTotalInputSize(images);
    return totalSize === null ? count : t('{images} · {size} total', { images: count, size: formatBytes(totalSize) });
}

export function buildResizeSummary(state) {
    if (state.resizeMode === 'width') {
        return t('Width {value} px', { value: state.width });
    }

    if (state.resizeMode === 'height') {
        return t('Height {value} px', { value: state.height });
    }

    return t('Original size');
}

function normalizeFormatLabel(value) {
    const format = String(value ?? '')
        .trim()
        .toUpperCase();
    return format === 'JPG' ? 'JPEG' : format;
}

function buildSizeComparison(summary) {
    const originalSize = Number(summary.totalOriginalSize);
    const convertedSize = Number(summary.totalConvertedSize);
    if (!Number.isFinite(originalSize) || originalSize < 0 || !Number.isFinite(convertedSize) || convertedSize < 0) {
        return '';
    }

    return `${formatBytes(originalSize)} → ${formatBytes(convertedSize)}`;
}

// Multiple exports have no shared crop or orientation. Their cards describe
// each preset independently, and the queue shows the unmodified source.
function previewSettings(state) {
    return state.selectedPresetIds.length > 1
        ? { transform: 'identity', crop: originalCrop }
        : { transform: state.transform, crop: activeCrop(state.cropDraft) };
}

function thumbnailFrame(image) {
    const clip = document.createElement('div');
    clip.className = 'preview-clip';
    const img = document.createElement('img');
    img.src = image.previewDataUrl;
    clip.append(img);
    return clip;
}

// Position the center of the original thumbnail in the cropped viewport.
// The CSS orientation matrix rotates around this same center.
function renderThumbnail(clip, image, transform, crop) {
    const img = clip.firstElementChild;
    orientThumbnail(img, transform);
    img.alt = t('{name} preview', { name: image.name });
    const source = transformedDimensions(image, transform);
    const rect = cropRect(source, crop);
    const cropped = !rect.error && (rect.width !== source.width || rect.height !== source.height);
    clip.classList.toggle('cropped', cropped);
    if (cropped) {
        const { style } = clip;
        style.setProperty('--crop-aspect', rect.width / rect.height);
        style.setProperty('--image-x', (100 * (source.width / 2 - rect.x)) / rect.width + '%');
        style.setProperty('--image-y', (100 * (source.height / 2 - rect.y)) / rect.height + '%');
        style.setProperty('--image-width', (100 * image.width) / rect.width + '%');
        style.setProperty('--image-height', (100 * image.height) / rect.height + '%');
    }
    return rect.error ? source : rect;
}

const previewSnapshots = new WeakMap();
function renderPreview(state, { previewList }) {
    const { transform, crop } = previewSettings(state);
    const key = JSON.stringify(crop);
    const language = getLanguage();
    const cards = new Map(Array.from(previewList.children, card => [card.dataset.imageId, card]));
    for (const image of state.images) {
        let card = cards.get(image.id);
        cards.delete(image.id);
        if (!card) {
            card = buildPreviewCard(image);
            previewList.append(card);
        }
        const selected = state.inspector.open && state.inspector.imageId === image.id;
        if (selected) {
            card.dataset.ojState = 'selected';
            card.setAttribute('aria-current', 'true');
        } else {
            delete card.dataset.ojState;
            card.removeAttribute('aria-current');
        }
        const snapshot = previewSnapshots.get(card);
        const issue = image.results.length ? '' : (state.cropCheck.issues.get(image.id) ?? '');
        const changedLanguage = card.lang !== language;
        if (card.dataset.transform !== transform || snapshot?.key !== key || changedLanguage) {
            const { width, height } = renderThumbnail(card.querySelector('.preview-clip'), image, transform, crop);
            card.querySelector('.preview-subtitle').textContent =
                `${image.fileType} · ${formatDimensions(width, height)} · ${formatBytes(image.fileSize)}`;
            card.dataset.transform = transform;
            card.dataset.crop = crop.mode;
        }
        if (changedLanguage) {
            card.lang = language;
            card.querySelector('.remove-image-button').setAttribute(
                'aria-label',
                t('Remove {name}', { name: image.name })
            );
            card.querySelector('.image-info-button').setAttribute(
                'aria-label',
                t('Show image information for {name}', { name: image.name })
            );
        }
        if (issue !== snapshot?.issue) {
            const warning = card.querySelector('.crop-warning');
            warning.hidden = !issue;
            warning.textContent = issue;
        }
        if (changedLanguage || snapshot?.results !== image.results) {
            const body = card.querySelector('.preview-body');
            body.querySelectorAll('.preview-result').forEach(result => result.remove());
            for (const result of image.results) body.append(buildPreviewResult(image, result));
        }
        previewSnapshots.set(card, { key, issue, results: image.results });
    }
    for (const card of cards.values()) card.remove();
}

function buildPresetDetails(preset, preview = false) {
    const body = document.createElement('div');
    body.className = 'preset-card-body';

    const name = document.createElement('h4');
    name.className = 'oj-heading-4';
    name.textContent = preset.name;

    const summary = document.createElement('p');
    summary.className = 'oj-small oj-muted preset-card-summary';
    summary.textContent = buildPresetLibrarySummary(preset);

    const filename = document.createElement('p');
    filename.className = 'oj-small oj-muted preset-card-filename';
    filename.textContent = buildPresetFilenameText(preset);
    filename.title = filename.textContent;

    const output = document.createElement('span');
    output.className = 'oj-path preset-card-path';
    output.title = preset.outputDirectory;
    output.textContent = preset.outputDirectory;

    const details = document.createElement('div');
    details.className = 'preset-card-details';

    if (preview || (preset.transform && preset.transform !== 'identity')) {
        const transform = document.createElement('p');
        transform.className = 'oj-small oj-muted';
        transform.textContent = `${t('Transform')} · ${transformLabel(preset.transform)}`;
        details.append(transform);
    }
    if (preview || (preset.crop && preset.crop.mode !== 'original')) {
        const crop = document.createElement('p');
        crop.className = 'oj-small oj-muted';
        crop.textContent = t('Crop') + ' · ' + cropSummary(preset.crop);
        details.append(crop);
    }
    details.append(filename, output);
    body.append(name, summary, details);
    return body;
}

function buildPresetCard(preset) {
    const card = document.createElement('article');
    card.className = 'oj-panel oj-panel-compact preset-card preset-library-card';
    const body = buildPresetDetails(preset);

    const actions = document.createElement('div');
    actions.className = 'oj-inline preset-card-actions';
    actions.append(buildPresetActionButton('apply', preset.id, t('Use'), 'preset-use-button'));

    const menuWrap = document.createElement('div');
    menuWrap.className = 'oj-dropdown';
    menuWrap.dataset.ojDropdown = '';

    const menuId = `preset-actions-${String(preset.id).replace(/[^a-zA-Z0-9_-]/g, '-')}`;
    const menuTrigger = document.createElement('button');
    menuTrigger.className = 'oj-icon-button preset-menu-trigger';
    menuTrigger.type = 'button';
    menuTrigger.setAttribute('aria-label', t('More actions for {name}', { name: preset.name }));
    menuTrigger.setAttribute('aria-haspopup', 'menu');
    menuTrigger.setAttribute('aria-expanded', 'false');
    menuTrigger.setAttribute('aria-controls', menuId);
    menuTrigger.dataset.ojDropdownTrigger = '';
    menuTrigger.append(buildIcon('ellipsis'));

    const menu = document.createElement('div');
    menu.id = menuId;
    menu.className = 'oj-menu';
    menu.dataset.ojDropdownMenu = '';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', t('Actions for {name}', { name: preset.name }));
    menu.hidden = true;
    menu.append(
        buildPresetMenuItem('edit', preset.id, t('Edit')),
        buildPresetMenuItem('duplicate', preset.id, t('Duplicate')),
        buildPresetMenuItem('delete', preset.id, t('Delete'), true)
    );

    menuWrap.append(menuTrigger, menu);
    actions.append(menuWrap);

    card.append(body, actions);
    return card;
}

function buildPresetActionButton(action, presetId, label, className) {
    const button = document.createElement('button');
    button.className = `oj-button oj-button-primary oj-button-compact preset-action-button ${className}`;
    button.type = 'button';
    button.dataset.action = action;
    button.dataset.presetId = String(presetId);
    button.textContent = label;
    return button;
}

function buildPresetMenuItem(action, presetId, label, destructive = false) {
    const button = document.createElement('button');
    button.className = `oj-menu-item${destructive ? ' oj-menu-item-danger' : ''}`;
    button.type = 'button';
    button.dataset.action = action;
    button.dataset.ojValue = action;
    button.dataset.presetId = String(presetId);
    button.setAttribute('role', 'menuitem');
    button.textContent = label;
    return button;
}

function buildMagicPresetOption(preset, selected, disabled) {
    const label = document.createElement('label');
    label.className = 'oj-check oj-panel oj-panel-compact oj-panel-interactive magic-preset-option';
    if (selected) {
        label.dataset.ojState = 'selected';
    }

    const input = document.createElement('input');
    input.className = 'oj-checkbox';
    input.type = 'checkbox';
    input.dataset.presetId = String(preset.id);
    input.checked = selected;
    input.disabled = disabled;

    const copy = document.createElement('span');
    const name = document.createElement('strong');
    name.textContent = preset.name;
    const details = document.createElement('small');
    details.className = 'oj-small oj-muted';
    details.textContent = `${preset.format.toUpperCase()} · ${buildPresetResolutionText(preset)}`;
    if (preset.transform && preset.transform !== 'identity')
        details.textContent += ` · ${transformLabel(preset.transform)}`;
    if (preset.crop && preset.crop.mode !== 'original')
        details.textContent += ' · ' + t('Crop') + ' · ' + cropSummary(preset.crop);
    copy.append(name, details);
    label.append(input, copy);
    return label;
}

function buildMagicDirectoryCard(directory, presets) {
    const card = document.createElement('article');
    card.className = 'oj-panel oj-stack magic-directory-card';

    const header = document.createElement('header');
    header.className = 'oj-toolbar magic-directory-header';
    const title = document.createElement('h4');
    title.id = `magic-directory-title-${directory.id}`;
    title.className = 'oj-heading-4 magic-directory-title';
    title.textContent = directory.name;
    card.setAttribute('aria-labelledby', title.id);
    const status = document.createElement('span');
    status.className = `oj-badge magic-directory-status${directory.enabled ? ' oj-badge-success' : ''}`;
    status.textContent = directory.enabled ? t('Watching') : t('Disabled');
    header.append(title, status);

    const path = document.createElement('span');
    path.className = 'oj-path';
    path.title = directory.path;
    path.textContent = directory.path;

    const metadata = document.createElement('dl');
    metadata.className = 'oj-definition-list magic-directory-metadata';
    const formatsLabel = document.createElement('dt');
    formatsLabel.textContent = t('Formats');
    const formats = document.createElement('dd');
    formats.textContent = directory.formats.map(format => format.toUpperCase()).join(', ');

    const overwriteLabel = document.createElement('dt');
    overwriteLabel.textContent = t('Overwrite');
    const overwrite = document.createElement('dd');
    overwrite.textContent = directory.overwrite ? t('Enabled') : t('Disabled');

    const presetsLabel = document.createElement('dt');
    presetsLabel.textContent = t('Presets');
    const presetsValue = document.createElement('dd');
    const selectedPresetNames = directory.presetIds
        .map(id => presets.find(preset => preset.id === id)?.name)
        .filter(Boolean);
    if (selectedPresetNames.length) {
        const presetList = document.createElement('ul');
        presetList.className = 'oj-list oj-stack magic-directory-preset-list';
        for (const name of selectedPresetNames) {
            const preset = document.createElement('li');
            preset.textContent = name;
            presetList.append(preset);
        }
        presetsValue.append(presetList);
    } else {
        presetsValue.textContent = t('No presets selected');
    }
    metadata.append(formatsLabel, formats, overwriteLabel, overwrite, presetsLabel, presetsValue);

    const actions = document.createElement('footer');
    actions.className = 'oj-cluster magic-directory-actions';
    actions.append(
        buildMagicActionButton('edit', directory.id, t('Edit'), directory.name),
        buildMagicActionButton('delete', directory.id, t('Delete'), directory.name)
    );
    card.append(header, path, metadata, actions);
    return card;
}

function buildMagicActionButton(action, id, label, directoryName) {
    const button = document.createElement('button');
    button.className = `oj-button oj-button-${action === 'delete' ? 'danger' : 'secondary'} magic-action-button`;
    button.type = 'button';
    button.dataset.action = action;
    button.dataset.magicDirectoryId = String(id);
    button.setAttribute('aria-label', `${label} ${directoryName}`);
    button.textContent = label;
    return button;
}

function buildPresetEmptyState(message) {
    const emptyState = document.createElement('div');
    emptyState.className = 'oj-empty-state preset-empty-state';

    const title = document.createElement('p');
    title.className = 'oj-empty-state-description';
    title.textContent = message;

    emptyState.append(title);
    return emptyState;
}

function buildPreviewCard(image) {
    const card = document.createElement('article');
    card.className = 'oj-card oj-panel-interactive preview-card';
    card.dataset.imageId = image.id;

    const thumbWrap = document.createElement('div');
    thumbWrap.className = 'thumb-wrap';

    const removeButton = document.createElement('button');
    removeButton.className = 'oj-icon-button thumb-remove-button remove-image-button';
    removeButton.type = 'button';
    removeButton.dataset.imageId = image.id;

    removeButton.append(buildIcon('xmark'));

    thumbWrap.append(thumbnailFrame(image), removeButton);

    const body = document.createElement('div');
    body.className = 'oj-card-body preview-body';

    const titleRow = document.createElement('div');
    titleRow.className = 'preview-title-row';

    const titleContent = document.createElement('div');

    const name = document.createElement('h3');
    name.className = 'oj-heading-4 preview-name';
    name.title = image.name;
    name.textContent = image.name;

    const subtitle = document.createElement('p');
    subtitle.className = 'oj-caption oj-muted preview-subtitle';

    titleContent.append(name, subtitle);

    const infoButton = document.createElement('button');
    infoButton.className = 'oj-icon-button image-info-button';
    infoButton.type = 'button';
    infoButton.dataset.imageId = image.id;
    infoButton.append(buildIcon('circle-info'));

    titleRow.append(titleContent, infoButton);
    const warning = document.createElement('p');
    warning.className = 'oj-caption crop-warning';
    body.append(titleRow, warning);

    card.append(thumbWrap, body);
    return card;
}

function renderImageInspector(state, elements) {
    const inspector = state.inspector ?? { open: false };
    const image = state.images.find(item => item.id === inspector.imageId);
    const isOpen = Boolean(inspector.open && image && state.view === 'convert');

    elements.convertView.classList.toggle('has-inspector', isOpen);
    elements.imageInspector.hidden = !isOpen;
    elements.imageInspectorScrim.hidden = !isOpen;
    elements.imageInspector.setAttribute('aria-busy', inspector.loading ? 'true' : 'false');
    elements.imageInspectorTitle.textContent = inspector.view === 'all' ? t('All Metadata') : t('Image Info');

    if (!isOpen) {
        elements.imageInspectorBody.replaceChildren();
        return;
    }

    const content = inspector.view === 'all' ? buildAllMetadataView(inspector) : buildInspectorSummary(image, state);
    elements.imageInspectorBody.replaceChildren(content);
}

function buildInspectorSummary(image, state) {
    const { inspector, images } = state;
    const { transform, crop } = previewSettings(state);
    const container = document.createElement('div');
    container.className = 'image-inspector-summary';

    const hero = document.createElement('div');
    hero.className = 'image-inspector-hero';
    const frame = document.createElement('div');
    frame.className = 'inspector-thumbnail';
    const clip = thumbnailFrame(image);
    frame.append(clip);
    const cropped = renderThumbnail(clip, image, transform, crop);
    const dimensions = transformedDimensions(image, transform);
    const output = exportDimensions(cropped, state);
    const error = cropError(crop) || state.cropCheck.issues.get(image.id);
    const filename = document.createElement('h3');
    filename.className = 'oj-heading-4';
    filename.title = image.name;
    filename.textContent = image.name;
    const summary = document.createElement('p');
    summary.className = 'oj-caption oj-muted';
    summary.textContent = [
        formatDimensions(cropped.width, cropped.height),
        formatMegapixels(cropped.width, cropped.height),
        formatBytes(image.fileSize),
    ].join(' · ');
    hero.append(frame, filename, summary);
    if (images.length > 1) {
        hero.append(buildInspectorImageNavigation(image, images));
    }
    container.append(hero);

    const metadata = inspector.data;
    const generalRows = [
        [t('Format'), metadata?.general?.format || image.fileType],
        metadata?.general?.mimeType && [t('MIME Type'), metadata.general.mimeType],
        [t('Original dimensions'), formatDimensions(image.width, image.height)],
        transform !== 'identity' && [
            t('Transformed dimensions'),
            formatDimensions(dimensions.width, dimensions.height),
        ],
        transform !== 'identity' && [t('Transform'), transformLabel(transform)],
        crop.mode !== 'original' && [t('Cropped dimensions'), error || formatDimensions(cropped.width, cropped.height)],
        state.selectedPresetIds.length < 2 &&
            !error &&
            !state.validationMessage &&
            (output.width !== cropped.width || output.height !== cropped.height) && [
                t('Final export dimensions'),
                formatDimensions(output.width, output.height),
            ],
        [t('Megapixels'), formatMegapixels(image.width, image.height)],
        [t('Aspect ratio'), formatAspectRatio(image.width, image.height)],
        [t('File size'), formatBytes(image.fileSize)],
        metadata?.general?.bitDepth && [t('Bit depth'), `${metadata.general.bitDepth} bit`],
        metadata?.general?.channels && [t('Channels'), String(metadata.general.channels)],
        metadata?.general?.animated !== null &&
            metadata?.general?.animated !== undefined && [
                t('Animation'),
                metadata.general.animated ? t('Yes') : t('No'),
            ],
        metadata?.general?.frameCount && [t('Frames'), String(metadata.general.frameCount)],
    ].filter(Boolean);
    container.append(buildInspectorSection(t('General'), generalRows));

    if (metadata) {
        const colorRows = [
            metadata.color.colorModel && [t('Color space'), metadata.color.colorModel],
            [
                t('ICC Profile'),
                metadata.color.iccProfileChecked
                    ? metadata.color.iccProfileEmbedded
                        ? metadata.color.iccProfileName || t('Embedded profile')
                        : t('None embedded')
                    : t('Not detected'),
            ],
            metadata.color.alpha !== null &&
                metadata.color.alpha !== undefined && [t('Alpha'), metadata.color.alpha ? t('Yes') : t('No')],
        ].filter(Boolean);
        container.append(buildInspectorSection(t('Color'), colorRows));
        container.append(buildMetadataSummarySection(metadata));
        container.append(buildPrivacySection(metadata.privacy));
        container.append(buildContentCredentialsSection(metadata.contentCredentials));
    }

    if (inspector.loading) {
        const loading = document.createElement('p');
        loading.className = 'oj-inline-message image-inspector-message';
        loading.textContent = t('Loading metadata...');
        container.append(loading);
    }
    if (inspector.error) {
        const error = document.createElement('p');
        error.className = 'oj-inline-message image-inspector-message';
        error.dataset.ojKind = 'error';
        error.textContent = t('Metadata could not be read.');
        error.title = localizedMessage(inspector.error);
        container.append(error);
    }
    for (const warningText of metadata?.warnings ?? []) {
        const warning = document.createElement('p');
        warning.className = 'oj-inline-message image-inspector-message';
        warning.dataset.ojKind = 'warning';
        warning.textContent = localizedMessage(warningText);
        container.append(warning);
    }

    if (metadata?.raw?.length) {
        const viewAllButton = document.createElement('button');
        viewAllButton.className = 'oj-button oj-button-secondary image-inspector-view-all';
        viewAllButton.type = 'button';
        viewAllButton.dataset.inspectorAction = 'view-all';
        viewAllButton.textContent = t('View all metadata ({total})', { total: metadata.raw.length });
        container.append(viewAllButton);
    }

    return container;
}

function buildInspectorImageNavigation(image, images) {
    const currentIndex = images.findIndex(item => item.id === image.id);
    const navigation = document.createElement('div');
    navigation.className = 'image-inspector-navigation';
    const previous = document.createElement('button');
    previous.className = 'oj-button oj-button-ghost oj-button-compact';
    previous.type = 'button';
    previous.dataset.inspectorImageDirection = 'previous';
    previous.setAttribute('aria-label', t('Show previous image information'));
    previous.append(buildIcon('arrow-left'), t('Previous'));
    const position = document.createElement('span');
    position.className = 'oj-caption oj-muted';
    position.textContent = t('{current} of {total}', { current: currentIndex + 1, total: images.length });
    const next = document.createElement('button');
    next.className = 'oj-button oj-button-ghost oj-button-compact';
    next.type = 'button';
    next.dataset.inspectorImageDirection = 'next';
    next.setAttribute('aria-label', t('Show next image information'));
    next.append(t('Next'), buildIcon('arrow-right'));
    navigation.append(previous, position, next);
    return navigation;
}

function buildInspectorSection(title, rows, className = '') {
    const section = document.createElement('section');
    section.className = `image-inspector-section${className ? ` ${className}` : ''}`;
    const heading = document.createElement('h3');
    heading.className = 'oj-heading-4';
    heading.textContent = title;
    const list = document.createElement('dl');
    list.className = 'oj-key-value image-metadata-rows';
    for (const [label, value, tone] of rows) {
        list.append(buildMetadataRow(label, value, tone));
    }
    section.append(heading, list);
    return section;
}

function buildMetadataRow(label, value, tone = '') {
    const row = document.createElement('div');
    row.className = 'image-metadata-row';
    const term = document.createElement('dt');
    term.textContent = label;
    const description = document.createElement('dd');
    if (tone) {
        description.className = 'oj-inline-message';
        description.dataset.ojKind = tone;
    }
    description.textContent = String(value);
    description.title = String(value);
    row.append(term, description);
    return row;
}

function buildMetadataSummarySection(metadata) {
    const section = document.createElement('section');
    section.className = 'image-inspector-section';
    const heading = document.createElement('h3');
    heading.className = 'oj-heading-4';
    heading.textContent = t('Metadata');
    section.append(heading);

    const accordions = document.createElement('div');
    accordions.className = 'metadata-accordions';
    accordions.append(
        buildMetadataAccordion('EXIF', metadata.exif),
        buildMetadataAccordion('IPTC', metadata.iptc),
        buildMetadataAccordion('XMP', metadata.xmp)
    );
    section.append(accordions);
    return section;
}

function buildMetadataAccordion(label, group) {
    const details = document.createElement('details');
    details.className = 'oj-accordion metadata-accordion';
    const summary = document.createElement('summary');
    const name = document.createElement('span');
    name.textContent = label;
    const status = document.createElement('span');
    status.className = 'oj-caption oj-muted';
    status.textContent = metadataGroupSummary(group);
    summary.append(name, status);
    details.append(summary);

    const content = document.createElement('div');
    content.className = 'oj-accordion-body';
    if (group.error) {
        const error = document.createElement('p');
        error.className = 'oj-inline-message';
        error.dataset.ojKind = 'warning';
        error.textContent = localizedMessage(group.error);
        content.append(error);
    } else if (group.entries.length) {
        const rows = document.createElement('dl');
        rows.className = 'oj-key-value image-metadata-rows';
        for (const entry of selectReadableEntries(group.entries)) {
            rows.append(buildMetadataRow(metadataLabel(entry.label), entry.value));
        }
        content.append(rows);
    }
    if (content.childElementCount) {
        details.append(content);
    }
    return details;
}

function metadataGroupSummary(group) {
    if (group.status === 'unreadable') {
        return t('Unreadable');
    }
    if (group.status === 'none') {
        return t('None');
    }
    if (group.status === 'notChecked') {
        return t('Not checked');
    }
    return group.entries.length ? pluralize('field', group.entries.length) : t('Present');
}

function selectReadableEntries(entries) {
    const preferred = [
        'make',
        'model',
        'lens model',
        'date time original',
        'exposure time',
        'f number',
        'photographic sensitivity',
        'iso',
        'focal length',
        'orientation',
        'creator',
        'copyright',
        'headline',
        'caption',
        'creator tool',
        'rating',
        'label',
        'gps latitude',
        'gps longitude',
    ];
    const selected = entries.filter(entry => preferred.some(label => entry.label.toLocaleLowerCase() === label));
    return (selected.length ? selected : entries).slice(0, 10);
}

function buildPrivacySection(privacy) {
    const summary = buildPrivacySummary(privacy);
    const section = document.createElement('section');
    section.className = 'image-inspector-section';
    const heading = document.createElement('h3');
    heading.className = 'oj-heading-4';
    heading.textContent = t('Privacy');
    section.append(heading);

    if (!summary.findings.length) {
        const empty = document.createElement('p');
        empty.className = 'oj-small oj-muted';
        empty.textContent = summary.emptyText;
        section.append(empty);
        return section;
    }

    const rows = document.createElement('dl');
    rows.className = 'oj-key-value image-metadata-rows';
    for (const finding of summary.findings) {
        rows.append(buildMetadataRow(finding.label, t('Present'), finding.warning ? 'warning' : ''));
    }
    section.append(rows);
    return section;
}

function buildContentCredentialsSection(credentials) {
    const section = buildInspectorSection(t('Content Credentials'), [
        ['C2PA', credentials.status === 'notChecked' ? t('Not checked') : credentials.status],
    ]);
    const helper = document.createElement('p');
    helper.className = 'oj-helper image-inspector-section-helper';
    helper.textContent = localizedMessage(credentials.summary);
    section.append(helper);
    return section;
}

function buildAllMetadataView(inspector) {
    const container = document.createElement('div');
    container.className = 'all-metadata-view';
    const backButton = document.createElement('button');
    backButton.className = 'oj-button oj-button-ghost oj-button-compact image-inspector-back';
    backButton.type = 'button';
    backButton.dataset.inspectorAction = 'summary';
    backButton.append(buildIcon('arrow-left'), t('Image Info'));

    const search = document.createElement('input');
    search.className = 'oj-input metadata-search-input';
    search.type = 'search';
    search.placeholder = t('Search metadata...');
    search.setAttribute('aria-label', t('Search metadata'));
    search.value = inspector.query;

    const modeToggle = document.createElement('div');
    modeToggle.className = 'oj-segmented metadata-view-toggle';
    modeToggle.setAttribute('role', 'radiogroup');
    modeToggle.setAttribute('aria-label', t('Metadata labels'));
    modeToggle.append(
        buildMetadataModeOption('readable', t('Readable'), inspector.metadataMode),
        buildMetadataModeOption('raw', t('Raw'), inspector.metadataMode)
    );

    container.append(backButton, search, modeToggle, buildMetadataResults(inspector));
    return container;
}

export function buildMetadataResults(inspector) {
    const container = document.createElement('div');
    container.className = 'metadata-results';
    const entries = filterMetadataEntries(inspector.data?.raw ?? [], inspector.query);
    const resultCount = document.createElement('p');
    resultCount.className = 'oj-caption oj-muted metadata-result-count';
    resultCount.textContent = pluralize('result', entries.length);
    container.append(resultCount);

    if (!entries.length) {
        const empty = document.createElement('p');
        empty.className = 'oj-inline-message image-inspector-message';
        empty.textContent = inspector.query ? t('No metadata matches this search.') : t('No metadata fields found.');
        container.append(empty);
        return container;
    }

    for (const groupName of ['EXIF', 'IPTC', 'XMP']) {
        const groupEntries = entries.filter(entry => entry.group === groupName);
        if (!groupEntries.length) {
            continue;
        }
        const section = document.createElement('section');
        section.className = 'image-inspector-section all-metadata-section';
        const heading = document.createElement('h3');
        heading.className = 'oj-heading-4';
        heading.textContent = groupName;
        const rows = document.createElement('dl');
        rows.className = 'oj-key-value image-metadata-rows all-metadata-rows';
        for (const entry of groupEntries) {
            rows.append(
                buildMetadataRow(inspector.metadataMode === 'raw' ? entry.key : metadataLabel(entry.label), entry.value)
            );
        }
        section.append(heading, rows);
        container.append(section);
    }
    return container;
}

function buildMetadataModeOption(mode, text, selectedMode) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'inspector-metadata-mode';
    input.dataset.inspectorMetadataMode = mode;
    input.checked = mode === selectedMode;
    const copy = document.createElement('span');
    copy.textContent = text;
    label.append(input, copy);
    return label;
}

function buildPreviewResult(image, result) {
    const resultElement = document.createElement('div');
    resultElement.className = 'preview-result';

    const chip = document.createElement('span');
    const tone = buildResultTone(result);
    chip.className = `oj-badge oj-badge-${tone === 'failure' ? 'danger' : tone === 'negative' ? 'warning' : 'success'}`;
    const message = buildResultChipText(image, result);
    chip.textContent = result.presetName ? `${result.presetName} · ${message}` : message;
    if (result.outputPath) chip.title = result.outputPath;

    resultElement.append(chip);
    return resultElement;
}

function buildIcon(name) {
    const icon = document.createElement('i');
    icon.className = `fa-solid fa-${name}`;
    icon.setAttribute('aria-hidden', 'true');
    return icon;
}

export function buildResizeInputState(state) {
    return {
        widthValue: state.width || '',
        heightValue: state.height || '',
        widthReadOnly: state.resizeMode !== 'width',
        heightReadOnly: state.resizeMode !== 'height',
    };
}

function buildPresetResolutionText(preset) {
    if (preset.resizeMode === 'width' && preset.width) {
        return t('Width {value}px', { value: preset.width });
    }

    if (preset.resizeMode === 'height' && preset.height) {
        return t('Height {value}px', { value: preset.height });
    }

    return t('Original resolution');
}

export function buildPresetLibrarySummary(preset) {
    const format = preset.format.toUpperCase();
    let resolution = t('Original size');
    if (preset.resizeMode === 'width' && preset.width) {
        resolution = t('Width {value} px', { value: preset.width });
    } else if (preset.resizeMode === 'height' && preset.height) {
        resolution = t('Height {value} px', { value: preset.height });
    }

    const quality = format === 'PNG' ? t('Lossless') : `Q${preset.quality}`;
    return `${format} · ${resolution} · ${quality}`;
}

function buildPresetFilenameText(preset) {
    const component = preset.filenameComponent?.trim();
    if (!component) {
        return t('No filename component');
    }

    const label = preset.filenameMode === 'postfix' ? t('Postfix') : t('Prefix');
    return `${label} ${component}`;
}

function buildDisplayDimensions(image, result) {
    if (result?.success && result.convertedWidth && result.convertedHeight) {
        return formatDimensions(result.convertedWidth, result.convertedHeight);
    }

    return formatDimensions(image.width, image.height);
}

function buildDisplayFileType(image, result) {
    const outputName = result?.success ? result.outputName : null;
    if (!outputName) {
        return image.fileType;
    }

    const extension = outputName.split('.').pop()?.toLowerCase();
    switch (extension) {
        case 'jpg':
        case 'jpeg':
            return 'JPEG';
        case 'png':
            return 'PNG';
        case 'webp':
            return 'WEBP';
        case 'avif':
            return 'AVIF';
        default:
            return image.fileType;
    }
}

function buildResultChipText(image, result) {
    if (!result?.success) {
        return localizedMessage(result?.message) ?? '';
    }

    const output = [
        buildDisplayFileType(image, result),
        buildDisplayDimensions(image, result),
        formatBytes(result.convertedSize),
    ].join(' · ');
    const delta = Number(result.deltaBytes);
    const change =
        result.deltaBytes == null || result.percentChange == null
            ? localizedMessage(result.message)
            : t(delta >= 0 ? '{size} saved ({percent})' : '{size} larger ({percent})', {
                  size: formatBytes(Math.abs(delta)),
                  percent: formatPercent(result.percentChange),
              });
    return `${output} · ${change}`;
}
