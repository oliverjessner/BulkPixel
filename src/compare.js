import { exportSettings } from './convert-presets.js';
import { createCompareViewer } from './compare-viewer.js';
import { createPreviewQueue } from './compare-preview.js';
import { bindCompareControls, showZoom } from './compare-controls.js';
import { formatBytes, formatPercent } from './formatters.js';
import { decimal, localizedMessage, t } from './i18n.js';

function setSizeNote(selector, bytes, message) {
    const note = document.querySelector(selector);
    note.hidden = bytes <= 0;
    note.querySelector('span').textContent = note.hidden ? '' : t(message, { size: formatBytes(bytes) });
}

function setMetrics(header) {
    const { inputBytes, outputBytes, ssim, ssimError } = header ?? {};
    const valid = bytes => Number.isSafeInteger(bytes) && bytes >= 0;
    const comparable = valid(inputBytes) && valid(outputBytes);
    const delta = comparable ? outputBytes - inputBytes : 0;
    const change = document.querySelector('#compare-change');
    const reason = document.querySelector('#compare-reason');
    document.querySelector('#compare-input').textContent = valid(inputBytes) ? formatBytes(inputBytes) : '—';
    document.querySelector('#compare-output').textContent = valid(outputBytes) ? formatBytes(outputBytes) : '—';
    change.textContent =
        comparable && inputBytes > 0
            ? (delta > 0 ? '+' : delta < 0 ? '−' : '') + formatPercent((100 * delta) / inputBytes)
            : '—';
    change.dataset.direction = delta > 0 ? 'larger' : delta < 0 ? 'smaller' : '';
    setSizeNote('#compare-warning', delta, '{size} larger than input');
    setSizeNote('#compare-savings', -delta, '{size} smaller than input');
    document.querySelector('#compare-ssim').textContent = Number.isFinite(ssim) ? decimal(ssim, 4) : '—';
    reason.hidden = !header || Number.isFinite(ssim);
    reason.textContent = reason.hidden
        ? ''
        : ssimError === 'dimensions'
          ? t('SSIM requires a width and height of 11 to 16,384 pixels.')
          : t('SSIM could not be calculated.');
}

export function createCompare({ state, invoke, pickImages, apply }) {
    const view = document.querySelector('#compare-view');
    const get = name => view.querySelector('#compare-' + name);
    const image = get('image');
    const preset = get('preset');
    const quality = get('quality');
    const format = get('format');
    const viewer = get('viewer');
    const status = get('status');
    const zoom = get('zoom');
    const button = get('apply');
    const queue = createPreviewQueue(invoke, display, fail);
    let session;

    function canApply() {
        return (
            session?.result &&
            !session.checking &&
            !state.isProcessing &&
            !state.isImporting &&
            state.selectedPresetIds.length <= 1
        );
    }

    function setStatus(message = '', error = false) {
        status.setAttribute('role', error ? 'alert' : 'status');
        status.hidden = !message;
        status.textContent = message;
        viewer.setAttribute('aria-busy', String(!session.result && !error));
        button.disabled = !canApply();
    }

    function display({ header, before, after }) {
        viewer.hidden = false;
        session.viewer.setImages(before, after, session.reset);
        zoom.disabled = false;
        session.reset = false;
        setMetrics(header);
        session.result = header;
        setStatus(session.refreshed ? t('The source changed. Review the new preview before applying.') : '');
    }

    function fail(error) {
        session.result = null;
        viewer.hidden = true;
        zoom.disabled = true;
        setMetrics();
        setStatus(localizedMessage(error?.message || String(error || 'Could not create the preview.')), true);
    }

    function updateSummary() {
        const settings = session.settings;
        const detail = settings.format === 'png' ? t('Lossless') : t('Quality') + ' ' + settings.quality;
        get('summary').textContent = [
            t('image', { count: state.images.length }),
            settings.format.toUpperCase(),
            detail,
        ].join(' · ');
    }

    function request(debounce = false, refreshed = false) {
        const { settings, source } = session;
        session.result = null;
        session.checking = false;
        session.refreshed = refreshed;
        if (session.reset) {
            session.viewer.clear(false);
            queue.forgetReference();
            showZoom(zoom, 'fit');
            zoom.disabled = true;
            viewer.hidden = true;
        }
        setMetrics();
        updateSummary();
        quality.disabled = settings.format === 'png';
        get('value').value = quality.disabled ? t('Lossless') : String(settings.quality);
        if (session.invalidSize) {
            // No new job will supersede a pending result from the previous preset.
            queue.close();
            fail(t('Check the resize settings in Convert.'));
            return;
        }
        setStatus(t('Calculating preview…'));
        queue.request({ path: source.path, ...settings }, debounce);
    }

    function selectImage(id) {
        const index = Math.max(
            0,
            state.images.findIndex(item => item.id === id)
        );
        const source = state.images[index];
        image.value = state.selectedImageId = source.id;
        image.title = source.name;
        const single = state.images.length === 1;
        const filename = get('filename');
        filename.hidden = !single;
        filename.textContent = filename.title = source.name;
        get('navigation').hidden = single;
        get('position').textContent = single ? '' : index + 1 + ' / ' + state.images.length;
        get('previous').disabled = index === 0;
        get('next').disabled = index === state.images.length - 1;
        if (session.source?.id === source.id) return updateSummary();
        session.source = source;
        session.reset = true;
        request();
    }

    function useSettings(settings) {
        session.settings = exportSettings(settings);
        const axis = settings.resizeMode;
        session.invalidSize = ['width', 'height'].includes(axis) && !session.settings.resize[axis];
        for (const radio of format.querySelectorAll('input')) radio.checked = radio.value === session.settings.format;
        quality.value = String(session.settings.quality);
    }

    async function applyCurrent() {
        if (!canApply()) return;
        const { result } = session;
        session.checking = button.disabled = true;
        try {
            const current = await invoke('compare_preview_current', { referenceId: result.referenceId });
            if (session?.result !== result) return;
            session.checking = false;
            if (!current) {
                session.reset = true;
                request(false, true);
                return;
            }
            if (canApply()) apply(session.settings.format, session.settings.quality);
        } catch (error) {
            if (session?.result === result) fail(error);
        }
    }

    function enter() {
        const controller = new AbortController();
        const on = (name, event, handler) => get(name).addEventListener(event, handler, { signal: controller.signal });
        session = { controller, viewer: createCompareViewer(viewer, t, value => showZoom(zoom, value)) };
        bindCompareControls(get, session.viewer, controller.signal);
        get('mode').querySelector('[value="slider"]').checked = true;
        on('import', 'click', pickImages);
        on('image', 'change', () => selectImage(image.value));
        on('previous', 'click', () => selectImage(state.images[image.selectedIndex - 1].id));
        on('next', 'click', () => selectImage(state.images[image.selectedIndex + 1].id));
        on('mode', 'change', event => session.viewer.setMode(event.target.value));
        on('preset', 'change', () => {
            useSettings(session.presets[preset.selectedIndex]);
            session.reset = true;
            request();
        });
        on('format', 'change', event => {
            session.settings.format = event.target.value;
            request();
        });
        on('quality', 'input', () => {
            session.settings.quality = quality.valueAsNumber;
            request(true);
        });
        on('quality', 'change', queue.flush);
        on('quality', 'pointerup', queue.flush);
        on('apply', 'click', applyCurrent);
    }

    function leave() {
        if (!session) return;
        session.controller.abort();
        session.viewer.dispose();
        if (session.source) queue.close();
        session = null;
        image.replaceChildren();
        preset.replaceChildren();
    }

    function sync() {
        const active = state.view === 'compare';
        view.hidden = !active;
        if (!active) return leave();
        const empty = !state.images.length;
        get('empty').hidden = !empty;
        get('workspace').hidden = empty;
        get('import').disabled = state.isImporting || state.isProcessing;
        if (!session) enter();
        if (empty) {
            const message = get('import-status');
            message.hidden = !state.isImporting && !['error', 'warning'].includes(state.status.kind);
            message.textContent = message.hidden ? '' : localizedMessage(state.status.text);
            if (session.source) {
                leave();
                enter();
            }
            return;
        }
        // A running single-preset export can restore its saved settings while
        // Compare is open. Invalidate the preview if its underlying draft changes.
        const ids = state.selectedPresetIds;
        const multi = ids.length > 1;
        const presets = multi ? ids.map(id => state.presets.find(item => String(item.id) === id)) : [];
        const key = JSON.stringify([ids, multi ? presets : exportSettings(state)]);
        if (session.key !== key) {
            if (session.source) queue.close();
            session.source = null;
            session.key = key;
            session.presets = presets;
            preset.replaceChildren(...presets.map(item => new Option(item.name, item.id)));
            get('presets').hidden = !multi;
            useSettings(multi ? presets[0] : state);
        }
        if (
            image.length !== state.images.length ||
            state.images.some((item, i) => image.options[i].value !== item.id)
        ) {
            image.replaceChildren(...state.images.map(item => new Option(item.name, item.id)));
        }
        selectImage(state.selectedImageId);
        button.disabled = !canApply();
    }

    return { sync, leave };
}
