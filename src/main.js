import { localizedMessage, t } from './i18n.js';
import {
    buildDeletePresetConfirmation,
    buildStatisticsTitle,
    formatBytes,
    formatDate,
    formatDuration,
    pluralize,
    sanitizeNumberInput,
} from './formatters.js';
import { initPreferences } from './preferences.js';
import { buildConversionCommand, selectConvertPresets, validatePresetMarkers } from './convert-presets.js';
import { initExportSections } from './export-settings.js';
import { createCompare } from './compare.js';
import { activeCrop, checkCrops, cropDraft, cropError, cropRect, exportDimensions } from './crop.js';
import { createCropControls } from './crop-controls.js';
import { createCropEditor } from './crop-editor.js';
import { composeTransform, createTransformControls, transformedDimensions } from './transform.js';
import { buildMetadataResults, renderApp, renderConversionActionBar } from './ui.js';
import { createUrlImporter } from './url-import.js';
import { createBrowserImports } from './browser-import.js';
import { createAppAbout } from './about.js';
import { closeDialog, confirmDialog, initDialogs, initSidebars, openDialog } from './vendor/oli-designsystem/index.js';

// This module runs after parsing. Restore the width before first layout, even in a static preview.
const cleanupSidebar = initSidebars(document);
window.addEventListener('pagehide', cleanupSidebar, { once: true });
document.body.hidden = false;

const { invoke } = window.__TAURI__.core;
const dialogApi = window.__TAURI__.dialog;
const eventApi = window.__TAURI__.event;
const webviewApi = window.__TAURI__.webview;

const MAX_RESIZE_DIMENSION = 9999;

const state = {
    view: 'convert',
    selectedImageId: null,
    images: [],
    summary: null,
    format: 'jpeg',
    width: '',
    height: '',
    resizeMode: 'width',
    resizeReference: null,
    autoWidth: true,
    transform: 'identity',
    cropDraft: cropDraft(),
    cropCheck: { issues: new Map() },
    quality: 100,
    filenameComponent: '',
    filenameMode: 'prefix',
    outputDirectory: '',
    defaultOutputDirectory: '',
    presets: [],
    presetsLoading: false,
    isPresetSaving: false,
    magicDirectories: [],
    magicDirectoriesLoading: false,
    isMagicDirectorySaving: false,
    magicDirectoryForm: buildEmptyMagicDirectoryForm(),
    magicActivity: {
        kind: 'info',
        text: 'Watching starts when BulkPixel opens.',
    },
    magicDirectoryChangeDetected: false,
    statistics: null,
    appVersion: '',
    statisticsLoading: false,
    statisticsError: '',
    selectedPresetIds: [],
    convertDrafts: new Map(),
    conversionProgress: null,
    presetForm: buildEmptyPresetForm(),
    isProcessing: false,
    isImporting: false,
    dragActive: false,
    metadataByImageId: new Map(),
    inspector: {
        open: false,
        imageId: null,
        data: null,
        loading: false,
        error: '',
        view: 'summary',
        query: '',
        metadataMode: 'readable',
    },
    validationMessage: '',
    status: {
        kind: 'info',
        text: t('Choose images to begin.'),
    },
};

const elements = {};
let inspectorRequestSerial = 0;
let inspectorReturnFocusImageId = null;
let browserImports;
let compare;

window.addEventListener('DOMContentLoaded', async () => {
    cacheElements();
    bindCropControls();
    compare = createCompare({
        state,
        invoke,
        pickImages,
        apply(format, quality) {
            state.format = format;
            if (format !== 'png') state.quality = quality;
            clearResults();
            validateState();
            selectAppView('convert');
            elements.appModeButtons.find(button => button.dataset.view === 'convert').focus();
        },
    });
    const appInfo = await loadAppInfo();
    state.appVersion = appInfo.version;
    const about = createAppAbout({ appInfo, eventApi, invoke });
    const cleanupPreferences = initPreferences({
        container: elements.settingsView,
        appInfo,
        onAbout: about.show,
        invoke,
        onLanguageChange() {
            // Rephrase an existing warning without validating an untouched form.
            if (state.validationMessage || state.cropCheck.warning) validateState();
            renderStatistics();
            render();
        },
    });
    const cleanupDialogs = initDialogs(document);
    window.addEventListener('pagehide', cleanupDialogs, { once: true });
    window.addEventListener(
        'pagehide',
        () => {
            about.dispose();
            compare.leave();
            cleanupPreferences();
        },
        { once: true }
    );
    bindEvents();
    const urlImporter = createUrlImporter({
        invoke,
        eventApi,
        isBusy: () => state.isProcessing || state.isImporting,
        loadedUrls: () => new Set(state.images.map(image => image.sourceUrl).filter(Boolean)),
        onBusy: importing => {
            state.isImporting = importing;
            validateState();
            render();
        },
        onImages: (images, sourceUrl) => {
            if (appendLoadedImages(images, sourceUrl).length) {
                selectAppView('convert');
            }
        },
        onStatus: (kind, text) => {
            setStatus(kind, text);
            render();
        },
    });
    browserImports = createBrowserImports({
        invoke,
        eventApi,
        isBusy: () => state.isProcessing || state.isImporting || Boolean(document.querySelector('dialog[open]')),
        importImages: urls => {
            selectAppView('convert');
            return urlImporter.importImages(urls);
        },
        onError: text => {
            setStatus('error', text);
            render();
        },
    });
    document.addEventListener('close', browserImports.notifyIdle, true);
    window.addEventListener(
        'pagehide',
        () => {
            document.removeEventListener('close', browserImports.notifyIdle, true);
            browserImports.destroy();
        },
        { once: true }
    );
    render();
    window.addEventListener('pagehide', () => elements.presetPicker.dispose(), { once: true });
    await bindAppNavigation();
    await about.start().catch(error => console.error('Unable to initialize the About menu:', error));
    await bindOpenedFiles();
    await hydrateDefaultOutputDirectory();
    resetPresetFormToCurrentSettings();
    await loadPresets();
    await loadMagicDirectories();
    await bindMagicDirectoryEvents();
    await bindNativeDragDrop();
    await browserImports.start();
});

function cacheElements() {
    elements.convertView = document.querySelector('#convert-view');
    elements.presetsView = document.querySelector('#presets-view');
    elements.settingsView = document.querySelector('#settings-view');
    elements.magicView = document.querySelector('#magic-view');
    elements.globalWatcherStatus = document.querySelector('#global-watcher-status');
    elements.globalWatcherStatusLabel = document.querySelector('#global-watcher-status-label');
    elements.statisticsTrigger = document.querySelector('#statistics-trigger');
    elements.statisticsDialog = document.querySelector('#statistics-dialog');
    elements.statisticsTitle = document.querySelector('#statistics-title');
    elements.statisticsMessage = document.querySelector('#statistics-message');
    elements.statisticsContent = document.querySelector('#statistics-content');
    elements.statisticsTotal = document.querySelector('#statistics-total');
    elements.statisticsWebp = document.querySelector('#statistics-webp');
    elements.statisticsPng = document.querySelector('#statistics-png');
    elements.statisticsAvif = document.querySelector('#statistics-avif');
    elements.statisticsJpeg = document.querySelector('#statistics-jpeg');
    elements.statisticsCliUses = document.querySelector('#statistics-cli-uses');
    elements.statisticsUiUses = document.querySelector('#statistics-ui-uses');
    elements.statisticsWatchedFolderConversions = document.querySelector('#statistics-watched-folder-conversions');
    elements.statisticsInput = document.querySelector('#statistics-input');
    elements.statisticsOutput = document.querySelector('#statistics-output');
    elements.statisticsSaved = document.querySelector('#statistics-saved');
    elements.statisticsProcessingTime = document.querySelector('#statistics-processing-time');
    elements.statisticsFirstConversion = document.querySelector('#statistics-first-conversion');
    elements.statisticsLastConversion = document.querySelector('#statistics-last-conversion');
    elements.convertActionBar = document.querySelector('#convert-action-bar');
    elements.appModeButtons = [...document.querySelectorAll('[data-oj-sidebar] [data-view]')];
    elements.dropzone = document.querySelector('#dropzone');
    elements.chooseImagesButton = document.querySelector('#choose-images-button');
    elements.urlImportButtons = [...document.querySelectorAll('[data-add-from-url]')];
    elements.dropzoneTitle = document.querySelector('#dropzone-title');
    elements.imagesView = document.querySelector('#images-view');
    elements.loadedDropOverlay = document.querySelector('#loaded-drop-overlay');
    elements.convertPresets = document.querySelector('#convert-presets');
    elements.presetDefault = document.querySelector('#preset-default');
    elements.conversionFields = document.querySelector('#conversion-fields');
    elements.conversionSummary = document.querySelector('#conversion-summary');
    elements.transformSummary = document.querySelector('#transform-summary');
    elements.filenameSummary = document.querySelector('#filename-summary');
    elements.presetDirectories = document.querySelector('#preset-directories');
    elements.outputActions = document.querySelector('.settings-output .output-folder-actions');
    elements.exportPreview = document.querySelector('#export-preview');
    elements.exportPresets = document.querySelector('#export-presets');
    elements.formatOptions = [...document.querySelectorAll('#format-toggle .format-option')];
    elements.resizeModeOptions = [...document.querySelectorAll('#resize-mode-toggle .toggle-button')];
    elements.widthInput = document.querySelector('#width-input');
    elements.heightInput = document.querySelector('#height-input');
    elements.qualitySlider = document.querySelector('#quality-slider');
    elements.qualityValue = document.querySelector('#quality-value');
    elements.prefixInput = document.querySelector('#prefix-input');
    elements.filenameToggle = document.querySelector('#filename-toggle');
    elements.outputPath = document.querySelector('#output-path');
    elements.chooseFolderButton = document.querySelector('#choose-folder-button');
    elements.showOutputFolderButton = document.querySelector('#show-output-folder-button');
    elements.actionShowOutputButton = document.querySelector('#action-show-output-button');
    elements.addImagesButton = document.querySelector('#add-images-button');
    elements.removeAllButton = document.querySelector('#remove-all-button');
    elements.previewMeta = document.querySelector('#preview-meta');
    elements.previewList = document.querySelector('#preview-list');
    elements.imageInspector = document.querySelector('#image-inspector');
    elements.imageInspectorTitle = document.querySelector('#image-inspector-title');
    elements.imageInspectorClose = document.querySelector('#image-inspector-close');
    elements.imageInspectorBody = document.querySelector('#image-inspector-body');
    elements.imageInspectorScrim = document.querySelector('#image-inspector-scrim');
    elements.statusSpinner = document.querySelector('#status-spinner');
    elements.statusSymbol = document.querySelector('#status-symbol');
    elements.statusText = document.querySelector('#status-text');
    elements.statusMeta = document.querySelector('#status-meta');
    elements.convertButton = document.querySelector('#convert-button');
    elements.presetForm = document.querySelector('#preset-form');
    elements.presetFormTitle = document.querySelector('#preset-form-title');
    elements.presetNameInput = document.querySelector('#preset-name-input');
    elements.presetFormatOptions = [...document.querySelectorAll('#preset-format-toggle .format-option')];
    elements.presetResizeModeOptions = [...document.querySelectorAll('#preset-resize-mode-toggle .toggle-button')];
    elements.presetWidthInput = document.querySelector('#preset-width-input');
    elements.presetHeightInput = document.querySelector('#preset-height-input');
    elements.presetQualitySlider = document.querySelector('#preset-quality-slider');
    elements.presetQualityValue = document.querySelector('#preset-quality-value');
    elements.presetFilenameToggle = document.querySelector('#preset-filename-toggle');
    elements.presetFilenameModeOptions = [...document.querySelectorAll('#preset-filename-toggle .toggle-button')];
    elements.presetFilenameInput = document.querySelector('#preset-filename-input');
    elements.presetOutputPath = document.querySelector('#preset-output-path');
    elements.presetChooseFolderButton = document.querySelector('#preset-choose-folder-button');
    elements.presetResetButton = document.querySelector('#preset-reset-button');
    elements.presetSaveButton = document.querySelector('#preset-save-button');
    elements.presetCount = document.querySelector('#preset-count');
    elements.presetList = document.querySelector('#preset-list');
    elements.magicForm = document.querySelector('#magic-form');
    elements.magicFormTitle = document.querySelector('#magic-form-title');
    elements.magicResetButton = document.querySelector('#magic-reset-button');
    elements.magicNameInput = document.querySelector('#magic-name-input');
    elements.magicDirectoryPath = document.querySelector('#magic-directory-path');
    elements.magicChooseDirectoryButton = document.querySelector('#magic-choose-directory-button');
    elements.magicFormatOptions = [...document.querySelectorAll('.magic-format-option')];
    elements.magicPresetOptions = document.querySelector('#magic-preset-options');
    elements.magicEnabledButton = document.querySelector('#magic-enabled-button');
    elements.magicOverwriteButton = document.querySelector('#magic-overwrite-button');
    elements.magicSaveButton = document.querySelector('#magic-save-button');
    elements.magicCount = document.querySelector('#magic-count');
    elements.magicActivity = document.querySelector('#magic-activity');
    elements.magicList = document.querySelector('#magic-list');
}

function bindCropControls() {
    elements.cropSummary = document.querySelector('#crop-summary');
    const adjust = createCropEditor(document.querySelector('#crop-dialog'), invoke);
    function bind(selector, settings, commit) {
        return createCropControls(
            document.querySelector(selector),
            () => settings().cropDraft,
            commit,
            trigger =>
                adjust(trigger, state.images, settings(), state.selectedImageId, commit, id => {
                    state.selectedImageId = id;
                })
        );
    }
    elements.renderCrop = bind(
        '#convert-crop',
        () => state,
        draft => {
            state.cropDraft = draft;
            refreshImageSettings();
        }
    );
    elements.renderPresetCrop = bind(
        '#preset-crop',
        () => state.presetForm,
        draft => {
            state.presetForm.cropDraft = draft;
            render();
        }
    );
}

function refreshImageSettings() {
    if (state.images.length) syncResizeReference();
    clearResults();
    validateState();
    render();
}

function bindEvents() {
    initExportSections(elements.conversionFields);
    elements.renderTransform = createTransformControls(document.querySelector('#convert-transform'), operation => {
        state.transform = composeTransform(state.transform, operation);
        refreshImageSettings();
    });
    elements.renderPresetTransform = createTransformControls(document.querySelector('#preset-transform'), operation => {
        state.presetForm.transform = composeTransform(state.presetForm.transform, operation);
        render();
    });

    elements.statisticsTrigger.addEventListener('click', () => {
        void openStatistics();
    });

    elements.statisticsDialog.addEventListener('click', event => {
        if (event.target === elements.statisticsDialog) {
            closeDialog(elements.statisticsDialog);
        }
    });

    elements.appModeButtons.forEach(button => {
        button.addEventListener('click', event => {
            event.preventDefault();
            selectAppView(button.dataset.view);
        });
    });

    elements.dropzone.addEventListener('click', event => {
        if (!event.target.closest('button') && !state.isProcessing && !state.isImporting) {
            void pickImages();
        }
    });

    [elements.chooseImagesButton, elements.addImagesButton].forEach(button => {
        button.addEventListener('click', () => void pickImages());
    });

    elements.removeAllButton.addEventListener('click', () => {
        releaseUrlImages(state.images);
        state.images = [];
        state.selectedImageId = null;
        state.metadataByImageId.clear();
        closeImageInspector({ restoreFocus: false, renderAfter: false });
        if (!state.selectedPresetIds.length) state.filenameComponent = '';
        syncResizeReference();
        clearResults();
        validateState();
        setStatus('info', t('All images were removed.'));
        render();
    });

    elements.formatOptions.forEach(option => {
        option.addEventListener('change', () => {
            if (state.isProcessing) {
                return;
            }

            state.format = option.dataset.format;
            clearResults();
            validateState();
            render();
        });
    });

    elements.convertPresets.addEventListener('oj:change', event => applyPresetSelection(event.detail.value));
    elements.presetDefault.addEventListener('click', applyDefaultPresetToConvert);
    elements.exportPresets.addEventListener('click', event => {
        const button = event.target.closest('button[data-preset-id]');
        if (!button) return;
        const remaining = state.selectedPresetIds.filter(id => id !== button.dataset.presetId);
        elements.presetPicker.setValue(remaining, { emit: true });
        elements.convertPresets.querySelector('button').focus();
    });

    elements.resizeModeOptions.forEach(button => {
        button.addEventListener('change', () => {
            selectResizeMode(button.dataset.mode);
        });
    });

    elements.widthInput.addEventListener('input', event => {
        const nextValue = sanitizeNumberInput(event.target.value);
        state.autoWidth = false;
        state.resizeMode = 'width';
        state.width = nextValue;
        state.height = nextValue ? derivePairedDimension('width', nextValue) : '';

        clearResults();
        validateState();
        render();
    });

    elements.heightInput.addEventListener('input', event => {
        const nextValue = sanitizeNumberInput(event.target.value);
        state.autoWidth = false;
        state.resizeMode = 'height';
        state.height = nextValue;
        state.width = nextValue ? derivePairedDimension('height', nextValue) : '';

        clearResults();
        validateState();
        render();
    });

    elements.qualitySlider.addEventListener('input', event => {
        state.quality = Number(event.target.value);
        clearResults();
        render();
    });

    elements.prefixInput.addEventListener('input', event => {
        state.filenameComponent = event.target.value;
        clearResults();
        render();
    });

    elements.filenameToggle.addEventListener('change', event => {
        const button = event.target.closest('.toggle-button');
        if (!button || state.isProcessing) {
            return;
        }

        state.filenameMode = button.dataset.mode;
        clearResults();
        render();
    });

    elements.chooseFolderButton.addEventListener('click', () => {
        void chooseOutputDirectory();
    });

    elements.showOutputFolderButton.addEventListener('click', () => {
        void showOutputDirectoryInFinder();
    });

    elements.actionShowOutputButton.addEventListener('click', () => {
        void showOutputDirectoryInFinder(state.summary?.outputDirectory);
    });

    elements.previewList.addEventListener('click', event => {
        const removeButton = event.target.closest('.remove-image-button');
        if (removeButton) {
            if (!state.isProcessing) {
                removeImage(removeButton.dataset.imageId);
            }
            return;
        }

        const infoButton = event.target.closest('.image-info-button');
        if (infoButton) {
            openImageInspector(infoButton.dataset.imageId, infoButton);
            return;
        }

        const card = event.target.closest('.preview-card');
        if (card) {
            state.selectedImageId = card.dataset.imageId;
            if (state.inspector.open) selectInspectorImage(card.dataset.imageId);
        }
    });

    elements.imageInspectorClose.addEventListener('click', () => {
        closeImageInspector();
    });

    elements.imageInspectorScrim.addEventListener('click', () => {
        closeImageInspector();
    });

    elements.imageInspectorBody.addEventListener('click', event => {
        const imageNavigation = event.target.closest('[data-inspector-image-direction]');
        if (imageNavigation) {
            navigateInspectorImages(imageNavigation.dataset.inspectorImageDirection);
            requestAnimationFrame(() => {
                elements.imageInspectorBody
                    .querySelector(
                        `[data-inspector-image-direction="${imageNavigation.dataset.inspectorImageDirection}"]`
                    )
                    ?.focus();
            });
            return;
        }

        const actionButton = event.target.closest('[data-inspector-action]');
        if (actionButton?.dataset.inspectorAction === 'view-all') {
            state.inspector.view = 'all';
            state.inspector.query = '';
            render();
            requestAnimationFrame(() => elements.imageInspectorBody.querySelector('.metadata-search-input')?.focus());
            return;
        }
        if (actionButton?.dataset.inspectorAction === 'summary') {
            state.inspector.view = 'summary';
            state.inspector.query = '';
            render();
            return;
        }
    });

    elements.imageInspectorBody.addEventListener('change', event => {
        const modeInput = event.target.closest('[data-inspector-metadata-mode]');
        if (!modeInput) {
            return;
        }
        state.inspector.metadataMode = modeInput.dataset.inspectorMetadataMode;
        render();
        requestAnimationFrame(() => {
            elements.imageInspectorBody.querySelector('[data-inspector-metadata-mode]:checked')?.focus();
        });
    });

    elements.imageInspectorBody.addEventListener('input', event => {
        if (!event.target.matches('.metadata-search-input')) {
            return;
        }
        // Preserve the active input, selection and composition while filtering localized labels.
        state.inspector.query = event.target.value;
        elements.imageInspectorBody
            .querySelector('.metadata-results')
            .replaceWith(buildMetadataResults(state.inspector));
    });

    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !state.inspector.open || document.querySelector('dialog[open]')) {
            return;
        }
        event.preventDefault();
        if (state.inspector.view === 'all') {
            state.inspector.view = 'summary';
            state.inspector.query = '';
            render();
        } else {
            closeImageInspector();
        }
    });

    elements.convertButton.addEventListener('click', () => {
        void handleBulkConvert();
    });

    bindPresetEvents();
}

function openImageInspector(imageId, trigger = null) {
    const image = state.images.find(item => item.id === imageId);
    if (!image) {
        return;
    }

    if (trigger) {
        inspectorReturnFocusImageId = imageId;
    }
    state.inspector.open = true;
    state.selectedImageId = imageId;
    state.inspector.imageId = imageId;
    state.inspector.view = 'summary';
    state.inspector.query = '';
    state.inspector.metadataMode = 'readable';
    const cached = state.metadataByImageId.get(imageId);
    state.inspector.data = cached ?? null;
    state.inspector.error = '';
    state.inspector.loading = !cached;
    render();

    if (trigger) {
        requestAnimationFrame(() => elements.imageInspectorClose.focus());
    }
    if (!cached) {
        void loadInspectorMetadata(image);
    }
}

function selectInspectorImage(imageId) {
    if (state.inspector.imageId === imageId) {
        return;
    }
    openImageInspector(imageId);
}

function navigateInspectorImages(direction) {
    const currentIndex = state.images.findIndex(image => image.id === state.inspector.imageId);
    if (currentIndex < 0 || state.images.length < 2) {
        return;
    }
    const offset = direction === 'previous' ? -1 : 1;
    const nextIndex = (currentIndex + offset + state.images.length) % state.images.length;
    selectInspectorImage(state.images[nextIndex].id);
}

async function loadInspectorMetadata(image) {
    const requestSerial = ++inspectorRequestSerial;
    try {
        const metadata = await invoke('inspect_image_metadata_command', { path: image.path });
        state.metadataByImageId.set(image.id, metadata);
        if (requestSerial !== inspectorRequestSerial || state.inspector.imageId !== image.id) {
            return;
        }
        state.inspector.data = metadata;
        state.inspector.error = '';
    } catch (error) {
        if (requestSerial !== inspectorRequestSerial || state.inspector.imageId !== image.id) {
            return;
        }
        state.inspector.error = normaliseError(error, 'Metadata could not be read.');
    } finally {
        if (requestSerial === inspectorRequestSerial && state.inspector.imageId === image.id) {
            state.inspector.loading = false;
            render();
        }
    }
}

function closeImageInspector(options = {}) {
    const restoreFocus = options.restoreFocus ?? true;
    const renderAfter = options.renderAfter ?? true;
    inspectorRequestSerial += 1;
    state.inspector.open = false;
    state.inspector.imageId = null;
    state.inspector.data = null;
    state.inspector.loading = false;
    state.inspector.error = '';
    state.inspector.view = 'summary';
    state.inspector.query = '';
    if (renderAfter) {
        render();
    }
    if (restoreFocus && inspectorReturnFocusImageId) {
        const returnButton = [...elements.previewList.querySelectorAll('.image-info-button')].find(
            button => button.dataset.imageId === inspectorReturnFocusImageId
        );
        returnButton?.focus();
    }
    inspectorReturnFocusImageId = null;
}

function removeImage(imageId) {
    const removedIndex = state.images.findIndex(image => image.id === imageId);
    if (removedIndex < 0) {
        return;
    }
    const removedSelectedImage = state.inspector.imageId === imageId;
    releaseUrlImages([state.images[removedIndex]]);
    state.images = state.images.filter(image => image.id !== imageId);
    if (state.selectedImageId === imageId) {
        state.selectedImageId = state.images[Math.min(removedIndex, state.images.length - 1)]?.id ?? null;
    }
    state.metadataByImageId.delete(imageId);
    syncResizeReference();
    clearResults();
    validateState();
    setStatus('info', t('Image removed.'));

    if (removedSelectedImage && state.images.length) {
        const nextImage = state.images[Math.min(removedIndex, state.images.length - 1)];
        openImageInspector(nextImage.id);
    } else if (removedSelectedImage) {
        closeImageInspector({ restoreFocus: false });
    } else {
        render();
    }
}

async function openStatistics() {
    state.statisticsLoading = true;
    state.statisticsError = '';

    openDialog(elements.statisticsDialog, { trigger: elements.statisticsTrigger });
    renderStatistics();

    try {
        state.statistics = await invoke('get_statistics');
    } catch (error) {
        state.statisticsError = normaliseError(error, 'Unable to load statistics.');
    } finally {
        state.statisticsLoading = false;
        renderStatistics();
    }
}

async function loadAppInfo() {
    const { app } = window.__TAURI__;
    const [appName, version] = await Promise.all([
        app.getName().catch(() => 'BulkPixel'),
        app
            .getVersion()
            .catch(() => invoke('get_app_version'))
            .catch(() => ''),
    ]);
    return { appName, version, logo: '/assets/logo.svg' };
}

function renderStatistics() {
    elements.statisticsTitle.textContent = buildStatisticsTitle(state.appVersion);
    elements.statisticsMessage.hidden = !state.statisticsLoading && !state.statisticsError;
    elements.statisticsMessage.dataset.ojKind = state.statisticsError ? 'error' : 'info';
    elements.statisticsMessage.textContent = localizedMessage(state.statisticsError) || t('Loading statistics...');
    elements.statisticsContent.hidden = state.statisticsLoading || Boolean(state.statisticsError) || !state.statistics;

    if (!state.statistics) {
        return;
    }

    const statistics = state.statistics;
    elements.statisticsTotal.textContent = String(statistics.amount);
    elements.statisticsWebp.textContent = String(statistics.webp);
    elements.statisticsPng.textContent = String(statistics.png);
    elements.statisticsAvif.textContent = String(statistics.avif);
    elements.statisticsJpeg.textContent = String(statistics.jpeg);
    elements.statisticsCliUses.textContent = String(statistics.cliUses);
    elements.statisticsUiUses.textContent = String(statistics.uiUses);
    elements.statisticsWatchedFolderConversions.textContent = String(statistics.watchedFolderConversions);
    elements.statisticsInput.textContent = formatBytes(statistics.inputBytes);
    elements.statisticsOutput.textContent = formatBytes(statistics.outputBytes);
    elements.statisticsSaved.textContent = formatBytes(statistics.savedBytes);
    elements.statisticsProcessingTime.textContent = formatDuration(statistics.processingTimeMs);
    elements.statisticsFirstConversion.textContent = formatDate(statistics.createdAt);
    elements.statisticsLastConversion.textContent = formatDate(statistics.lastConversionAt);
}

function bindPresetEvents() {
    elements.presetForm.addEventListener('submit', event => {
        event.preventDefault();
        void savePresetForm();
    });

    elements.presetResetButton.addEventListener('click', () => {
        state.presetForm = buildEmptyPresetForm({
            outputDirectory: state.outputDirectory || state.defaultOutputDirectory,
        });
        render();
    });

    elements.presetFormatOptions.forEach(option => {
        option.addEventListener('change', () => {
            if (state.isPresetSaving) {
                return;
            }

            state.presetForm.format = option.dataset.format;
            render();
        });
    });

    elements.presetResizeModeOptions.forEach(button => {
        button.addEventListener('change', () => {
            if (state.isPresetSaving) {
                return;
            }

            state.presetForm.resizeMode = button.dataset.mode;
            if (state.presetForm.resizeMode !== 'width') {
                state.presetForm.width = '';
            }
            if (state.presetForm.resizeMode !== 'height') {
                state.presetForm.height = '';
            }
            render();
        });
    });

    elements.presetNameInput.addEventListener('input', event => {
        state.presetForm.name = event.target.value;
        render();
    });

    elements.presetWidthInput.addEventListener('input', event => {
        state.presetForm.width = sanitizeNumberInput(event.target.value);
        render();
    });

    elements.presetHeightInput.addEventListener('input', event => {
        state.presetForm.height = sanitizeNumberInput(event.target.value);
        render();
    });

    elements.presetQualitySlider.addEventListener('input', event => {
        state.presetForm.quality = Number(event.target.value);
        render();
    });

    elements.presetFilenameToggle.addEventListener('change', event => {
        const button = event.target.closest('.toggle-button');
        if (!button || state.isPresetSaving) {
            return;
        }

        state.presetForm.filenameMode = button.dataset.mode;
        render();
    });

    elements.presetFilenameInput.addEventListener('input', event => {
        state.presetForm.filenameComponent = event.target.value;
        render();
    });

    elements.presetChooseFolderButton.addEventListener('click', () => {
        void choosePresetOutputDirectory();
    });

    elements.presetList.addEventListener('click', event => {
        const button = event.target.closest('.preset-action-button');
        if (!button) {
            return;
        }
        handlePresetAction(button.dataset.action, button.dataset.presetId);
    });

    elements.presetList.addEventListener('oj:select', event => {
        const { item, value } = event.detail;
        const presetId = item.dataset.presetId;
        // Let the menu close and restore its trigger before rendering or opening a dialog.
        queueMicrotask(() => handlePresetAction(value, presetId));
    });

    elements.magicForm.addEventListener('submit', event => {
        event.preventDefault();
        void saveMagicDirectoryForm();
    });

    elements.magicResetButton.addEventListener('click', () => {
        state.magicDirectoryForm = buildEmptyMagicDirectoryForm();
        render();
    });

    elements.magicNameInput.addEventListener('input', event => {
        state.magicDirectoryForm.name = event.target.value;
        render();
    });

    elements.magicChooseDirectoryButton.addEventListener('click', () => {
        void chooseMagicDirectory();
    });

    for (const option of elements.magicFormatOptions) {
        option.addEventListener('click', () => {
            if (state.isMagicDirectorySaving) {
                return;
            }
            toggleMagicFormat(option.dataset.format);
            render();
        });
    }

    elements.magicPresetOptions.addEventListener('change', event => {
        const input = event.target.closest('input[data-preset-id]');
        if (!input || state.isMagicDirectorySaving) {
            return;
        }
        toggleMagicPreset(Number(input.dataset.presetId), input.checked);
        render();
    });

    elements.magicEnabledButton.addEventListener('change', () => {
        if (state.isMagicDirectorySaving) {
            return;
        }
        state.magicDirectoryForm.enabled = elements.magicEnabledButton.checked;
        render();
    });

    elements.magicOverwriteButton.addEventListener('change', () => {
        if (state.isMagicDirectorySaving) {
            return;
        }
        state.magicDirectoryForm.overwrite = elements.magicOverwriteButton.checked;
        render();
    });

    elements.magicList.addEventListener('click', event => {
        const button = event.target.closest('.magic-action-button');
        if (!button) {
            return;
        }
        handleMagicDirectoryAction(button.dataset.action, button.dataset.magicDirectoryId);
    });
}

async function hydrateDefaultOutputDirectory() {
    try {
        state.outputDirectory = await invoke('get_default_output_directory');
        state.defaultOutputDirectory = state.outputDirectory;
        render();
    } catch (error) {
        setStatus('error', normaliseError(error, 'Unable to load the default output folder.'));
        render();
    }
}

async function loadPresets() {
    state.presetsLoading = true;
    render();

    try {
        state.presets = await invoke('list_presets');
    } catch (error) {
        setStatus('error', normaliseError(error, 'Unable to load presets.'));
    } finally {
        state.presetsLoading = false;
        render();
    }
}

async function loadMagicDirectories(options = {}) {
    if (options.showLoading !== false) {
        state.magicDirectoriesLoading = true;
        render();
    }

    try {
        state.magicDirectories = await invoke('list_magic_directories');
    } catch (error) {
        setMagicActivity('error', normaliseError(error, 'Unable to load watched folders.'));
    } finally {
        state.magicDirectoriesLoading = false;
        render();
    }
}

function selectAppView(view, { fromDock = false } = {}) {
    if (!['convert', 'compare', 'presets', 'magic', 'settings'].includes(view)) {
        return;
    }
    state.view = view;
    if (view !== 'convert' && state.inspector.open) {
        closeImageInspector({ restoreFocus: false });
    }
    if (view === 'presets' && !state.presetForm.id && !state.presetForm.name.trim()) {
        resetPresetFormToCurrentSettings();
    }
    render();
    if (fromDock) {
        const focusView = () => elements.appModeButtons.find(button => button.dataset.view === state.view)?.focus();
        if (elements.statisticsDialog.open) {
            // Let the dialog restore its opener before moving focus to the Dock destination.
            elements.statisticsDialog.addEventListener('oj:close', focusView, { once: true });
            closeDialog(elements.statisticsDialog);
        } else {
            focusView();
        }
    }
}

async function bindAppNavigation() {
    if (!eventApi?.listen) {
        return;
    }
    try {
        const unlisten = await eventApi.listen('navigate-view', event => {
            selectAppView(event.payload, { fromDock: true });
        });
        window.addEventListener('pagehide', unlisten, { once: true });
        const initialView = await invoke('get_initial_view');
        if (initialView) {
            selectAppView(initialView, { fromDock: true });
        }
    } catch (error) {
        console.error('Unable to initialize Dock navigation:', error);
    }
}

async function bindMagicDirectoryEvents() {
    if (!eventApi?.listen) {
        return;
    }

    try {
        await eventApi.listen('magic-directory-event', event => {
            const payload = event.payload ?? {};
            setMagicActivity(payload.kind ?? 'info', payload.message ?? 'Watched folder activity updated.');
            state.magicDirectoryChangeDetected = Boolean(payload.active);
            render();
        });
    } catch (error) {
        setMagicActivity('error', normaliseError(error, 'Watched folder activity is unavailable.'));
        render();
    }
}

async function bindOpenedFiles() {
    if (eventApi?.listen) {
        try {
            await eventApi.listen('opened-files', event => {
                const paths = normalizePathPayload(event.payload);
                if (paths.length) {
                    void addImagePaths(paths, { source: 'Finder' });
                }
            });
        } catch (error) {
            setStatus('warning', normaliseError(error, 'Finder imports are unavailable in this environment.'));
            render();
        }
    }

    await importInitialOpenedFiles();
}

async function importInitialOpenedFiles() {
    try {
        const paths = normalizePathPayload(await invoke('get_opened_files'));
        if (paths.length) {
            await addImagePaths(paths, { source: 'Finder' });
        }
    } catch (error) {
        setStatus('error', normaliseError(error, 'Unable to import images opened from Finder.'));
        render();
    }
}

async function bindNativeDragDrop() {
    if (!webviewApi?.getCurrentWebview) {
        return;
    }

    try {
        const currentWebview = webviewApi.getCurrentWebview();
        await currentWebview.onDragDropEvent(event => {
            if (event.payload.type === 'over') {
                state.dragActive = true;
                render();
                return;
            }

            if (event.payload.type === 'drop') {
                state.dragActive = false;
                render();
                void addImagePaths(event.payload.paths ?? []);
                return;
            }

            state.dragActive = false;
            render();
        });
    } catch (error) {
        setStatus('warning', normaliseError(error, 'Drag and drop is unavailable in this environment.'));
        render();
    }
}

async function pickImages() {
    if (state.isProcessing || state.isImporting) return;
    try {
        const selection = await dialogApi.open({
            directory: false,
            multiple: true,
            filters: [
                {
                    name: t('Images'),
                    extensions: [
                        'jpg',
                        'jpeg',
                        'png',
                        'webp',
                        'avif',
                        'svg',
                        'heic',
                        'heif',
                        'tif',
                        'tiff',
                        'gif',
                        'jxl',
                        'jp2',
                        'ico',
                    ],
                },
            ],
        });
        const paths = normalizeDialogSelection(selection);

        if (!paths.length) {
            return;
        }

        await addImagePaths(paths);
    } catch (error) {
        setStatus('error', normaliseError(error, 'Unable to open the image picker.'));
        render();
    }
}

async function chooseOutputDirectory() {
    try {
        const selection = await dialogApi.open({
            directory: true,
            multiple: false,
            defaultPath: state.outputDirectory || undefined,
        });

        const [path] = normalizeDialogSelection(selection);
        if (!path) {
            return;
        }

        state.outputDirectory = path;
        clearResults();
        setStatus('info', t('Output folder updated.'));
        render();
    } catch (error) {
        setStatus('error', normaliseError(error, 'Unable to choose an output folder.'));
        render();
    }
}

async function showOutputDirectoryInFinder(path = state.outputDirectory) {
    if (!path) {
        return;
    }

    try {
        await invoke('show_in_finder', { path });
    } catch (error) {
        setStatus('error', normaliseError(error, 'Unable to show the output folder in Finder.'));
        render();
    }
}

async function choosePresetOutputDirectory() {
    try {
        const selection = await dialogApi.open({
            directory: true,
            multiple: false,
            defaultPath: state.presetForm.outputDirectory || state.outputDirectory || undefined,
        });

        const [path] = normalizeDialogSelection(selection);
        if (!path) {
            return;
        }

        state.presetForm.outputDirectory = path;
        render();
    } catch (error) {
        setStatus('error', normaliseError(error, 'Unable to choose an output folder.'));
        render();
    }
}

async function chooseMagicDirectory() {
    try {
        const selection = await dialogApi.open({
            directory: true,
            multiple: false,
            defaultPath: state.magicDirectoryForm.path || undefined,
        });
        const [path] = normalizeDialogSelection(selection);
        if (!path) {
            return;
        }

        state.magicDirectoryForm.path = path;
        render();
    } catch (error) {
        setMagicActivity('error', normaliseError(error, 'Unable to choose a watched folder.'));
        render();
    }
}

async function savePresetForm() {
    const validationMessage = validatePresetForm();
    if (validationMessage) {
        setStatus('error', validationMessage);
        render();
        return;
    }

    state.isPresetSaving = true;
    render();

    try {
        const savedPreset = await invoke('save_preset', { request: buildPresetRequest() });
        upsertPreset(savedPreset);
        state.presetForm = buildPresetFormFromPreset(savedPreset);
        state.convertDrafts.delete(String(savedPreset.id));
        if (state.selectedPresetIds.length > 1) {
            clearResults();
            validateState();
        } else {
            applyPresetSelection([String(savedPreset.id)], { reload: true });
        }
        setStatus('success', t('Preset "{name}" saved.', { name: savedPreset.name }));
    } catch (error) {
        setStatus('error', normaliseError(error, 'Unable to save preset.'));
    } finally {
        state.isPresetSaving = false;
        render();
    }
}

async function deletePresetById(id) {
    const preset = findPresetById(id);
    if (!preset) {
        return;
    }

    const confirmed = await confirmDialog({
        title: t('Delete preset?'),
        message: buildDeletePresetConfirmation(preset.name),
        confirmLabel: t('Delete'),
        cancelLabel: t('Cancel'),
        variant: 'danger',
        root: document.body,
    });
    if (!confirmed) {
        return;
    }

    try {
        await invoke('delete_preset', { id: Number(id) });
        state.presets = state.presets.filter(item => String(item.id) !== String(id));
        state.magicDirectoryForm.presetIds = state.magicDirectoryForm.presetIds.filter(
            presetId => String(presetId) !== String(id)
        );
        await loadMagicDirectories({ showLoading: false });

        if (String(state.presetForm.id) === String(id)) {
            state.presetForm = buildEmptyPresetForm({
                outputDirectory: state.outputDirectory || state.defaultOutputDirectory,
            });
        }

        if (state.selectedPresetIds.includes(String(id))) {
            applyPresetSelection(state.selectedPresetIds.filter(value => value !== String(id)));
        }
        state.convertDrafts.delete(String(id));

        setStatus('success', t('Preset "{name}" deleted.', { name: preset.name }));
        render();
    } catch (error) {
        setStatus('error', normaliseError(error, 'Unable to delete preset.'));
        render();
    }
}

async function saveMagicDirectoryForm() {
    const validationMessage = validateMagicDirectoryForm();
    if (validationMessage) {
        setMagicActivity('error', validationMessage);
        render();
        return;
    }

    state.isMagicDirectorySaving = true;
    render();
    try {
        const saved = await invoke('save_magic_directory', {
            request: buildMagicDirectoryRequest(),
        });
        upsertMagicDirectory(saved);
        state.magicDirectoryForm = buildMagicDirectoryFormFromDirectory(saved);
        setMagicActivity(
            'success',
            saved.enabled
                ? 'Watched folder "{name}" saved and watching.'
                : 'Watched folder "{name}" saved as disabled.',
            { name: saved.name }
        );
    } catch (error) {
        setMagicActivity('error', normaliseError(error, 'Unable to save the watched folder.'));
    } finally {
        state.isMagicDirectorySaving = false;
        render();
    }
}

async function deleteMagicDirectoryById(id) {
    const directory = findMagicDirectoryById(id);
    if (!directory) {
        return;
    }
    const message = t('Delete watched folder "{name}"?', { name: directory.name });
    const confirmed = await confirmDialog({
        title: t('Delete watched folder?'),
        message,
        confirmLabel: t('Delete'),
        cancelLabel: t('Cancel'),
        variant: 'danger',
        root: document.body,
    });
    if (!confirmed) {
        return;
    }

    try {
        await invoke('delete_magic_directory', { id: Number(id) });
        state.magicDirectories = state.magicDirectories.filter(item => String(item.id) !== String(id));
        if (String(state.magicDirectoryForm.id) === String(id)) {
            state.magicDirectoryForm = buildEmptyMagicDirectoryForm();
        }
        setMagicActivity('success', 'Watched folder "{name}" deleted.', { name: directory.name });
        render();
    } catch (error) {
        setMagicActivity('error', normaliseError(error, 'Unable to delete the watched folder.'));
        render();
    }
}

async function addImagePaths(paths, options = {}) {
    if (state.isProcessing || state.isImporting) {
        setStatus('info', t('Wait for the current import or conversion to finish before adding images.'));
        render();
        return;
    }
    const source = options.source ?? '';
    const uniquePaths = [...new Set(normalizePathPayload(paths))];
    const existingPaths = new Set(state.images.map(image => image.path));
    const freshPaths = uniquePaths.filter(path => !existingPaths.has(path));

    if (!freshPaths.length) {
        if (source) {
            return;
        }

        setStatus('info', t('Those images are already loaded.'));
        render();
        return;
    }

    state.isImporting = true;
    state.status = {
        kind: 'info',
        text: source
            ? t('Importing {images} from {source}...', { images: pluralize('image', freshPaths.length), source })
            : t('Importing {images}...', { images: pluralize('image', freshPaths.length) }),
    };
    render();

    try {
        const response = await invoke('probe_images_command', { paths: freshPaths });
        const loadedImages = appendLoadedImages(response.loaded);

        if (response.rejected.length) {
            setStatus('warning', buildImportStatus(loadedImages.length, response.rejected.length, source));
        } else {
            setStatus('success', buildImportStatus(loadedImages.length, 0, source));
        }
    } catch (error) {
        setStatus('error', normaliseError(error, 'Unable to inspect the selected images.'));
    } finally {
        state.isImporting = false;
        validateState();
        render();
    }
}

function appendLoadedImages(images, sourceUrl = null) {
    const known = new Set(state.images.map(image => image.path));
    const loaded = images
        .filter(image => {
            if (known.has(image.path)) return false;
            known.add(image.path);
            return true;
        })
        .map(image => ({ id: createImageId(), ...image, sourceUrl, results: [] }));
    if (loaded.length) {
        state.images.push(...loaded);
        syncResizeReference();
        clearResults();
    }
    return loaded;
}

function releaseUrlImages(images) {
    const paths = images.filter(image => image.sourceUrl).map(image => image.path);
    if (paths.length) void invoke('release_url_images', { paths }).catch(() => {});
}

async function handleBulkConvert() {
    if (state.isProcessing || state.isImporting) return;
    const validationMessage = validateState();
    if (validationMessage) {
        setStatus('error', validationMessage);
        render();
        return;
    }

    const { command, args } = buildConversionCommand(state);
    const selection = state.selectedPresetIds;
    const multi = selection.length > 1;
    clearResults();
    state.isProcessing = true;
    if (multi) {
        state.conversionProgress = { completed: 0, total: args.images.length * args.presetIds.length };
    }
    render();

    let stopProgress;
    try {
        if (multi && eventApi?.listen) {
            stopProgress = await eventApi.listen('preset-conversion-progress', event => {
                if (!state.conversionProgress) return;
                state.conversionProgress.completed = event.payload;
                renderConversionActionBar(state, elements);
            });
        }
        const response = await invoke(command, args);
        const resultsByPath = new Map();
        for (const result of response.results) {
            if (!resultsByPath.has(result.inputPath)) resultsByPath.set(result.inputPath, []);
            resultsByPath.get(result.inputPath).push(result);
        }
        state.summary = { ...response.summary, multi, outputDirectory: args.request?.outputDir };
        state.images = state.images.map(image => ({
            ...image,
            results: resultsByPath.get(image.path) ?? [],
        }));

        // A successful single export consumes its overrides. Keep them on
        // failure for retries, and leave a newer selection alone.
        if (selection.length === 1 && selection === state.selectedPresetIds && !response.summary.failureCount) {
            selectConvertPresets(state, selection, { reload: true });
            syncResizeReference();
        }
    } catch (error) {
        setStatus('error', normaliseError(error, 'Bulk conversion failed.'));
    } finally {
        stopProgress?.();
        state.conversionProgress = null;
        state.isProcessing = false;
        validateState();
        render();
    }
}

function applyPresetSelection(ids, options) {
    selectConvertPresets(state, ids, options);
    refreshImageSettings();
}

function applyDefaultPresetToConvert() {
    state.format = 'jpeg';
    state.transform = 'identity';
    state.cropDraft = cropDraft();
    state.autoWidth = true;
    state.quality = 100;
    state.filenameComponent = '';
    state.filenameMode = 'prefix';
    state.outputDirectory = state.defaultOutputDirectory || state.outputDirectory;
    state.resizeMode = 'width';
    state.width = '';
    state.height = '';
    syncResizeReference();
    state.selectedPresetIds = [];
    state.convertDrafts.clear();
    clearResults();
    validateState();
    setStatus('info', t('Default preset applied.'));
    render();
}

function handlePresetAction(action, presetId) {
    const preset = findPresetById(presetId);
    if (!preset) {
        return;
    }

    if (action === 'apply') {
        applyPresetSelection([String(preset.id)], { reload: true });
        setStatus('info', t('Preset "{name}" applied.', { name: preset.name }));
        state.view = 'convert';
        render();
        return;
    }

    if (action === 'edit') {
        state.presetForm = buildPresetFormFromPreset(preset);
        render();
        return;
    }

    if (action === 'duplicate') {
        state.presetForm = buildDuplicatePresetForm(preset);
        setStatus('info', t('Preset "{name}" duplicated. Save it to keep the copy.', { name: preset.name }));
        render();
        return;
    }

    if (action === 'delete') {
        void deletePresetById(presetId);
    }
}

function handleMagicDirectoryAction(action, id) {
    const directory = findMagicDirectoryById(id);
    if (!directory) {
        return;
    }

    if (action === 'edit') {
        state.magicDirectoryForm = buildMagicDirectoryFormFromDirectory(directory);
        render();
        return;
    }

    if (action === 'delete') {
        void deleteMagicDirectoryById(id);
    }
}

function resetPresetFormToCurrentSettings() {
    state.presetForm = buildEmptyPresetForm({
        format: state.format,
        transform: state.transform,
        cropDraft: structuredClone(state.cropDraft),
        resizeMode: state.resizeMode,
        width: state.resizeMode === 'width' ? state.width : '',
        height: state.resizeMode === 'height' ? state.height : '',
        quality: state.quality,
        filenameComponent: state.filenameComponent,
        filenameMode: state.filenameMode,
        outputDirectory: state.outputDirectory || state.defaultOutputDirectory,
    });
}

function buildEmptyPresetForm(overrides = {}) {
    return {
        id: null,
        name: '',
        format: 'jpeg',
        transform: 'identity',
        cropDraft: cropDraft(),
        resizeMode: 'none',
        width: '',
        height: '',
        quality: 100,
        filenameComponent: '',
        filenameMode: 'prefix',
        outputDirectory: '',
        ...overrides,
    };
}

function buildEmptyMagicDirectoryForm(overrides = {}) {
    return {
        id: null,
        name: '',
        path: '',
        formats: [],
        presetIds: [],
        enabled: true,
        overwrite: false,
        ...overrides,
    };
}

function buildMagicDirectoryFormFromDirectory(directory) {
    return buildEmptyMagicDirectoryForm({
        id: directory.id,
        name: directory.name,
        path: directory.path,
        formats: [...directory.formats],
        presetIds: [...directory.presetIds],
        enabled: Boolean(directory.enabled),
        overwrite: Boolean(directory.overwrite),
    });
}

function buildMagicDirectoryRequest() {
    const form = state.magicDirectoryForm;
    return {
        id: form.id,
        name: form.name.trim(),
        path: form.path,
        formats: [...form.formats],
        presetIds: [...form.presetIds],
        enabled: form.enabled,
        overwrite: form.overwrite,
    };
}

function validateMagicDirectoryForm() {
    const form = state.magicDirectoryForm;
    if (!form.name.trim()) {
        return 'Enter a name for the watched folder.';
    }
    if (!form.path.trim()) {
        return 'Choose a folder to watch.';
    }
    if (!form.formats.length) {
        return 'Choose at least one file format to watch.';
    }
    if (!form.presetIds.length) {
        return 'Choose at least one preset to run.';
    }
    return validatePresetMarkers(form.presetIds.map(findPresetById).filter(Boolean));
}

function toggleMagicFormat(format) {
    const formats = new Set(state.magicDirectoryForm.formats);
    if (formats.has(format)) {
        formats.delete(format);
    } else {
        formats.add(format);
    }
    state.magicDirectoryForm.formats = [...formats];
}

function toggleMagicPreset(presetId, selected) {
    const presetIds = new Set(state.magicDirectoryForm.presetIds.map(Number));
    if (selected) {
        presetIds.add(presetId);
    } else {
        presetIds.delete(presetId);
    }
    state.magicDirectoryForm.presetIds = [...presetIds];
}

function buildPresetFormFromPreset(preset) {
    return buildEmptyPresetForm({
        id: preset.id,
        name: preset.name,
        format: preset.format,
        transform: preset.transform ?? 'identity',
        cropDraft: cropDraft(preset.crop),
        resizeMode: normalizeResizeMode(preset.resizeMode),
        width: preset.width ? String(preset.width) : '',
        height: preset.height ? String(preset.height) : '',
        quality: Number(preset.quality),
        filenameComponent: preset.filenameComponent ?? '',
        filenameMode: preset.filenameMode,
        outputDirectory: preset.outputDirectory,
    });
}

function buildDuplicatePresetForm(preset) {
    return {
        ...buildPresetFormFromPreset(preset),
        id: null,
        name: buildDuplicatePresetName(preset.name),
    };
}

function buildDuplicatePresetName(name) {
    const baseName = t('{name} Copy', { name });
    const existingNames = new Set(state.presets.map(preset => preset.name.toLowerCase()));

    if (!existingNames.has(baseName.toLowerCase())) {
        return baseName;
    }

    let index = 2;
    let nextName = `${baseName} ${index}`;

    while (existingNames.has(nextName.toLowerCase())) {
        index += 1;
        nextName = `${baseName} ${index}`;
    }

    return nextName;
}

function buildPresetRequest() {
    const form = state.presetForm;
    return {
        id: form.id,
        name: form.name.trim(),
        format: form.format,
        transform: form.transform,
        crop: activeCrop(form.cropDraft),
        resizeMode: form.resizeMode,
        width: form.resizeMode === 'width' && form.width ? Number(form.width) : null,
        height: form.resizeMode === 'height' && form.height ? Number(form.height) : null,
        quality: Number(form.quality),
        filenameComponent: form.filenameComponent,
        filenameMode: form.filenameMode,
        outputDirectory: form.outputDirectory,
    };
}

function validatePresetForm() {
    const form = state.presetForm;
    const error = cropError(activeCrop(form.cropDraft));
    if (error) return error;

    if (form.name.trim().length <= 3) {
        return t('Preset name must be longer than 3 characters.');
    }

    if (form.resizeMode === 'width' && !isValidPresetDimension(form.width)) {
        return t('Preset width must be between 1 and {max}.', { max: MAX_RESIZE_DIMENSION });
    }

    if (form.resizeMode === 'height' && !isValidPresetDimension(form.height)) {
        return t('Preset height must be between 1 and {max}.', { max: MAX_RESIZE_DIMENSION });
    }

    if (!form.outputDirectory.trim()) {
        return t('Choose an output folder for this preset.');
    }

    return '';
}

function isValidPresetDimension(value) {
    return isValidResizeDimension(value);
}

function upsertPreset(savedPreset) {
    const existingIndex = state.presets.findIndex(preset => preset.id === savedPreset.id);

    if (existingIndex === -1) {
        state.presets = [...state.presets, savedPreset].sort(comparePresetsByName);
        return;
    }

    state.presets = state.presets
        .map(preset => (preset.id === savedPreset.id ? savedPreset : preset))
        .sort(comparePresetsByName);
}

function upsertMagicDirectory(savedDirectory) {
    const exists = state.magicDirectories.some(directory => directory.id === savedDirectory.id);
    state.magicDirectories = (
        exists
            ? state.magicDirectories.map(directory => (directory.id === savedDirectory.id ? savedDirectory : directory))
            : [...state.magicDirectories, savedDirectory]
    ).sort(compareMagicDirectoriesByPath);
}

function compareMagicDirectoriesByPath(left, right) {
    return left.path.localeCompare(right.path, undefined, { sensitivity: 'base' }) || left.id - right.id;
}

function comparePresetsByName(left, right) {
    return left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }) || left.id - right.id;
}

function findPresetById(id) {
    return state.presets.find(preset => String(preset.id) === String(id));
}

function findMagicDirectoryById(id) {
    return state.magicDirectories.find(directory => String(directory.id) === String(id));
}

function normalizeResizeMode(value) {
    return ['width', 'height'].includes(value) ? value : 'none';
}

function validateState() {
    let message = '';
    const multi = state.selectedPresetIds.length > 1;
    const settings = multi
        ? state.selectedPresetIds.map(findPresetById)
        : [
              {
                  transform: state.transform,
                  crop: activeCrop(state.cropDraft),
                  format: state.format,
                  resizeMode: state.resizeMode,
                  width: state.width,
                  height: state.height,
              },
          ];
    state.cropCheck = checkCrops(state.images, settings);
    if (multi) {
        message = validatePresetMarkers(settings);
    } else if (!state.images.length && !state.width && !state.height) {
        // The first import supplies the initial dimensions.
        message = '';
    } else if (state.resizeMode === 'width' && !isValidResizeDimension(state.width)) {
        message = t('Width must be between 1 and {max}.', { max: MAX_RESIZE_DIMENSION });
    } else if (state.resizeMode === 'height' && !isValidResizeDimension(state.height)) {
        message = t('Height must be between 1 and {max}.', { max: MAX_RESIZE_DIMENSION });
    }

    state.validationMessage = message || state.cropCheck.error || '';
    return state.validationMessage;
}

function isValidResizeDimension(value) {
    const numericValue = Number(value);
    return Number.isInteger(numericValue) && numericValue >= 1 && numericValue <= MAX_RESIZE_DIMENSION;
}

function clearResults() {
    if (state.summary) state.images = state.images.map(image => ({ ...image, results: [] }));
    state.summary = null;
    state.status = {
        kind: 'info',
        text: state.images.length ? t('Ready to convert.') : t('Choose images to begin.'),
    };
}

function selectResizeMode(value) {
    if (state.isProcessing) {
        return;
    }

    const nextMode = normalizeResizeMode(value);
    if (nextMode === state.resizeMode) {
        return;
    }

    state.autoWidth = nextMode === 'width' && !state.width && !state.images.length;
    if (nextMode === 'none') {
        state.resizeMode = 'none';
        if (state.images.length) syncResizeReference();
        else state.width = state.height = '';
    } else if (nextMode === 'width') {
        const nextWidth = resizeStartingValue(state.width, state.resizeReference?.width);
        state.resizeMode = 'width';
        state.width = nextWidth;
        state.height = nextWidth ? derivePairedDimension('width', nextWidth) : '';
    } else {
        const nextHeight = resizeStartingValue(state.height, state.resizeReference?.height);
        state.resizeMode = 'height';
        state.height = nextHeight;
        state.width = nextHeight ? derivePairedDimension('height', nextHeight) : '';
    }

    clearResults();
    validateState();
    render();
}

function resizeStartingValue(currentValue, referenceValue) {
    if (isValidResizeDimension(currentValue)) {
        return String(currentValue);
    }

    return isValidResizeDimension(referenceValue) ? String(referenceValue) : '';
}

function syncResizeReference() {
    if (!state.images.length) {
        state.resizeReference = null;
        if (state.selectedPresetIds.length) return;
        state.resizeMode = 'width';
        state.autoWidth = true;
        state.width = '';
        state.height = '';
        return;
    }

    const crop = activeCrop(state.cropDraft);
    let reference;
    let mixedSizes = false;
    for (const image of state.images) {
        const rect = cropRect(transformedDimensions(image, state.transform), crop);
        if (rect.error) continue;
        reference ??= rect;
        if (rect.width !== reference.width || rect.height !== reference.height) {
            mixedSizes = true;
            break;
        }
    }
    const { width, height } = reference ?? transformedDimensions(state.images[0], state.transform);
    state.resizeReference = { width, height, mixedSizes };

    if (state.resizeMode === 'none') {
        state.width = String(width);
        state.height = String(height);
    } else if (state.resizeMode === 'width') {
        if (state.autoWidth) state.width = String(width);
        state.height = state.width ? derivePairedDimension('width', state.width) : '';
    } else if (state.resizeMode === 'height') {
        state.width = state.height ? derivePairedDimension('height', state.height) : '';
    }
}

function derivePairedDimension(mode, rawValue) {
    if (!state.resizeReference) {
        return '';
    }

    const numericValue = Number(rawValue);
    if (!Number.isFinite(numericValue) || numericValue <= 0) {
        return '';
    }

    const output = exportDimensions(state.resizeReference, { resizeMode: mode, [mode]: numericValue });
    return String(mode === 'width' ? output.height : output.width);
}

function normalizeDialogSelection(selection) {
    if (!selection) {
        return [];
    }

    return Array.isArray(selection) ? selection : [selection];
}

function normalizePathPayload(payload) {
    if (!payload) {
        return [];
    }

    const values = Array.isArray(payload) ? payload : [payload];
    return values.filter(path => typeof path === 'string' && path.trim());
}

function buildImportStatus(loadedCount, rejectedCount, source) {
    const loadedText = source
        ? t('{images} imported from {source}', { images: pluralize('image', loadedCount), source })
        : t('{images} added', { images: pluralize('image', loadedCount) });

    if (!rejectedCount) {
        return `${loadedText}.`;
    }

    const skippedText = t('skipped', { count: rejectedCount });

    return loadedCount ? `${loadedText}. ${skippedText}.` : `${skippedText}.`;
}

function createImageId() {
    if (window.crypto?.randomUUID) {
        return window.crypto.randomUUID();
    }

    return `image-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function normaliseError(error, fallbackMessage) {
    if (typeof error === 'string' && error.trim()) {
        return error;
    }

    if (error instanceof Error && error.message.trim()) {
        return error.message;
    }

    return fallbackMessage;
}

function setStatus(kind, text) {
    state.status = { kind, text };
}

function setMagicActivity(kind, text, values) {
    state.magicActivity = { kind, text, values };
}

function render() {
    renderApp(state, elements);
    compare.sync();
    browserImports?.notifyIdle();
}
