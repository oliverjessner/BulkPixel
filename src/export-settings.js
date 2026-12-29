import { t } from './i18n.js';
import { transformLabel } from './transform.js';

export function initExportSections(root) {
    for (const section of root.querySelectorAll('details.oj-accordion')) {
        const key = `bulkpixel.export.${section.id}.open`;
        const header = section.querySelector('summary');
        try {
            const saved = localStorage.getItem(key);
            if (saved === 'true' || saved === 'false') section.open = saved === 'true';
        } catch {
            // Keep the markup defaults when WebView storage is unavailable.
        }
        header.setAttribute('aria-expanded', String(section.open));
        section.addEventListener('toggle', () => {
            header.setAttribute('aria-expanded', String(section.open));
            try {
                localStorage.setItem(key, String(section.open));
            } catch {
                // A disabled or full store should not prevent editing.
            }
        });
    }
}

export function conversionSummary(state) {
    const format = state.format === 'webp' ? 'WebP' : state.format.toUpperCase();
    const dimension = state.resizeMode === 'none' ? '' : state[state.resizeMode];
    const size = dimension ? `${dimension} px` : t('Original');
    const quality = state.format === 'png' ? t('Lossless') : `${state.quality}%`;
    return [format, size, quality].join(' · ');
}

export function filenameSummary(state) {
    const value = state.filenameComponent.trim();
    if (!value) return t('Original');
    return `${state.filenameMode === 'postfix' ? t('Postfix') : t('Prefix')} · ${value}`;
}

function setSummary(element, value) {
    element.textContent = value;
    element.title = value;
}

export function renderExportSections(state, elements) {
    const error =
        state.selectedPresetIds.length < 2 &&
        state.validationMessage !== state.cropCheck?.error &&
        state.validationMessage;
    setSummary(elements.conversionSummary, error || conversionSummary(state));
    elements.conversionSummary.classList.toggle('setting-error', Boolean(error));
    setSummary(elements.transformSummary, transformLabel(state.transform));
    setSummary(elements.filenameSummary, filenameSummary(state));
    elements.renderTransform(state.transform, state.isProcessing);
}
