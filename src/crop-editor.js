import { t } from './i18n.js';
import { formatDimensions } from './formatters.js';
import { openDialog, closeDialog } from './vendor/oli-designsystem/index.js';
import { transformedDimensions, orientThumbnail } from './transform.js';
import { activeCrop, cropRect, edges, edgeLabels, moveRect, reposition } from './crop.js';
import { numberField } from './crop-controls.js';

const grips = {
    nw: 'Top Left',
    n: 'Top Center',
    ne: 'Top Right',
    e: 'Center Right',
    se: 'Bottom Right',
    s: 'Bottom Center',
    sw: 'Bottom Left',
    w: 'Center Left',
};
const steps = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
const dimensions = image => formatDimensions(image.width, image.height);
const percent = (pixels, total) => (100 * pixels) / total + '%';

export function createCropEditor(dialog, invoke) {
    const find = selector => dialog.querySelector(selector);
    const frame = find('.crop-image');
    const image = find('img');
    const selection = find('.crop-selection');
    const result = find('[data-result]');
    const fields = find('[data-edit-fields]');
    const apply = find('[data-apply]');
    const previous = find('[data-previous]');
    const next = find('[data-next]');
    const reset = find('[data-reset]');
    const handles = Object.keys(grips).map(key => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.grip = key;
        button.setAttribute('aria-describedby', 'crop-keys');
        selection.append(button);
        return button;
    });
    let session, source, rect, drag;
    let loading = false;
    let pending;

    // At most one decode in flight. If navigation outruns the native decoder,
    // skip intermediate references and keep the already loaded thumbnail.
    async function loadReference(reference) {
        pending = reference;
        if (loading) return;
        loading = true;
        while (pending) {
            const current = pending;
            pending = null;
            try {
                const url = await invoke('crop_preview', { path: current.path });
                if (url && session?.images[session.index] === current) image.src = url;
            } catch {
                // A missing source file still has a cached thumbnail.
            }
        }
        loading = false;
    }

    function showReference(index) {
        const { images, transform } = session;
        const reference = images[index];
        drag = null;
        session.index = index;
        session.selectImage(reference.id);
        source = transformedDimensions(reference, transform);
        frame.style.setProperty('--image-aspect', source.width / source.height);
        orientThumbnail(image, transform);
        image.src = reference.previewDataUrl;
        image.alt = t('{name} preview', { name: reference.name });
        void loadReference(reference);
        previous.disabled = index === 0;
        next.disabled = index === images.length - 1;
        find('[data-counter]').textContent = `${index + 1} / ${images.length}`;
        const label = find('[data-reference]');
        label.textContent = reference.name;
        label.title = reference.name;
        update();
    }

    function update(inputError = '') {
        const { images, index, crop } = session;
        rect = cropRect(source, crop);
        const error = inputError || rect.error;
        const margins = crop.mode === 'edges';
        selection.hidden = Boolean(rect.error);
        apply.disabled = Boolean(error);
        const parts = [t('Original dimensions') + ' ' + dimensions(images[index])];
        if (session.transform !== 'identity') parts.push(t('Transformed dimensions') + ' ' + dimensions(source));
        parts.push(error || t('Cropped dimensions') + ' ' + dimensions(rect));
        result.textContent = parts.join(' · ');
        result.classList.toggle('crop-warning', Boolean(error));
        if (!rect.error) {
            Object.assign(selection.style, {
                left: percent(rect.x, source.width),
                top: percent(rect.y, source.height),
                width: percent(rect.width, source.width),
                height: percent(rect.height, source.height),
            });
        }
        for (const input of fields.querySelectorAll('input')) {
            const key = input.dataset.field;
            input.disabled = !margins && Boolean(rect.error);
            if (inputError) continue;
            const value = margins ? crop[key] : rect[key];
            if (!input.disabled)
                input.max = String(
                    margins
                        ? (['left', 'right'].includes(key) ? source.width : source.height) - 1
                        : key === 'x'
                          ? source.width - rect.width
                          : source.height - rect.height
                );
            if (input.valueAsNumber !== value) input.value = value ?? '';
        }
    }

    function setRectangle(value) {
        session.crop = reposition(session.crop, source, value);
        update();
    }

    fields.addEventListener('input', () => {
        const values = {};
        for (const input of fields.querySelectorAll('input')) {
            if (!input.value || !input.validity.valid) {
                update(t('Enter whole pixel values within the image.'));
                return;
            }
            values[input.dataset.field] = input.valueAsNumber;
        }
        if (session.crop.mode === 'edges') {
            session.crop = { mode: 'edges', ...values };
            update();
        } else setRectangle({ ...rect, ...values });
    });

    selection.addEventListener('pointerdown', event => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.target.focus({ preventScroll: true });
        selection.setPointerCapture(event.pointerId);
        drag = {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            rect,
            handle: event.target.dataset.grip,
            bounds: frame.getBoundingClientRect(),
        };
    });
    selection.addEventListener('pointermove', event => {
        if (!drag || drag.id !== event.pointerId) return;
        const dx = Math.round(((event.clientX - drag.x) * source.width) / drag.bounds.width);
        const dy = Math.round(((event.clientY - drag.y) * source.height) / drag.bounds.height);
        setRectangle(moveRect(source, drag.rect, dx, dy, drag.handle));
    });
    selection.addEventListener('lostpointercapture', () => {
        drag = null;
    });
    selection.addEventListener('keydown', event => {
        const step = steps[event.key];
        if (!step || rect.error) return;
        event.preventDefault();
        const scale = event.shiftKey ? 10 : 1;
        setRectangle(moveRect(source, rect, step[0] * scale, step[1] * scale, event.target.dataset.grip));
    });

    previous.addEventListener('click', () => showReference(session.index - 1));
    next.addEventListener('click', () => showReference(session.index + 1));
    reset.addEventListener('click', () => {
        session.crop =
            session.crop.mode === 'edges'
                ? { mode: 'edges', top: 0, right: 0, bottom: 0, left: 0 }
                : { ...session.crop, position: 'center' };
        update();
    });
    apply.addEventListener('click', () => {
        const { draft, crop, commit } = session;
        const { mode, ...values } = crop;
        draft[mode] = values;
        if (mode === 'edges' && new Set(edges.map(edge => values[edge])).size > 1) draft.linked = false;
        closeDialog(dialog, 'apply');
        commit(draft);
    });
    dialog.addEventListener('close', () => {
        if (dialog.open) return;
        pending = null;
        session = null;
        drag = null;
        image.removeAttribute('src');
    });

    return (trigger, images, settings, referenceId, commit, selectImage) => {
        const draft = structuredClone(settings.cropDraft);
        const crop = activeCrop(draft);
        const margins = crop.mode === 'edges';
        session = { draft, crop, images: [...images], transform: settings.transform, commit, selectImage };
        fields.replaceChildren(
            ...(margins
                ? edges.map((key, i) => numberField(key, t(edgeLabels[i]), 0))
                : [numberField('x', t('Left'), 0), numberField('y', t('Top'), 0)])
        );
        for (const grip of handles) {
            grip.hidden = !margins;
            const label = t('Resize crop ({position})', { position: t(grips[grip.dataset.grip]) });
            grip.title = label;
            grip.setAttribute('aria-label', label);
        }
        reset.title = margins ? t('Clear all edges') : t('Center crop');
        find('#crop-keys').textContent = margins
            ? t('Drag the frame or its handles. Use arrow keys for 1 px, Shift for 10 px.')
            : t('Drag the frame or use arrow keys for 1 px, Shift for 10 px.');
        const compatible = image => !cropRect(transformedDimensions(image, settings.transform), crop).error;
        const chosen = images.findIndex(image => image.id === referenceId && compatible(image));
        showReference(chosen >= 0 ? chosen : Math.max(0, images.findIndex(compatible)));
        openDialog(dialog, { trigger });
        if (!rect.error) selection.focus({ preventScroll: true });
    };
}
