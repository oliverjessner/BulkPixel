import { t } from './i18n.js';
import {
    activeCrop,
    anchorLabels,
    anchors,
    cropDraft,
    cropError,
    cropSummary,
    edges,
    edgeLabels,
    ratios,
    selectRatio,
    swapRatio,
} from './crop.js';

export function numberField(key, label, minimum, unit = true) {
    const field = document.createElement('label');
    field.className = 'oj-field';
    const name = document.createElement('span');
    name.className = 'oj-label';
    name.textContent = label;
    const group = document.createElement('span');
    group.className = 'oj-input-group';
    const input = document.createElement('input');
    input.type = 'number';
    input.className = 'oj-input';
    input.min = String(minimum);
    input.max = '4294967295';
    input.step = '1';
    input.inputMode = 'numeric';
    input.dataset.field = key;
    group.append(input);
    if (unit) {
        const px = document.createElement('span');
        px.className = 'oj-unit';
        px.setAttribute('aria-hidden', 'true');
        px.textContent = 'px';
        group.append(px);
    }
    field.append(name, group);
    return field;
}

function anchorButton(group, value, index) {
    const label = document.createElement('label');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = group;
    radio.className = 'oj-sr-only';
    radio.dataset.anchor = value;
    radio.value = value;
    const glyph = document.createElement('span');
    glyph.setAttribute('aria-hidden', 'true');
    const icon = document.createElement('i');
    icon.className = value === 'center' ? 'fa-solid fa-circle-dot' : 'fa-solid fa-arrow-up';
    icon.style.rotate = [-45, 0, 45, -90, 0, 90, -135, 180, 135][index] + 'deg';
    glyph.append(icon);
    label.append(radio, glyph);
    return label;
}

// Mount both copies before bindStaticText so labels and accessible names
// participate in the same live language switch as the rest of the form.
export function createCropControls(root, getDraft, change, adjust) {
    root.append(document.querySelector('#crop-controls').content.cloneNode(true));
    const find = selector => root.querySelector(selector);
    const fieldset = find('fieldset');
    const modes = root.querySelectorAll('[data-crop-mode] input');
    for (const input of modes) input.name = root.id + '-mode';
    const select = find('[data-ratios]');
    for (const ratio of ratios) select.add(new Option(ratio, ratio));
    const custom = new Option('Custom', 'custom');
    select.add(custom);
    const position = find('[data-position]');
    const grid = find('.crop-anchors');
    grid.append(...anchors.map((a, i) => anchorButton(root.id + '-anchor', a, i)));
    const radios = grid.querySelectorAll('input');
    find('[data-fields=ratio]').append(
        numberField('ratio.width', 'Width ratio', 1, false),
        numberField('ratio.height', 'Height ratio', 1, false)
    );
    find('[data-fields=size]').append(numberField('size.width', 'Width', 1), numberField('size.height', 'Height', 1));
    find('[data-fields=edges]').append(...edges.map((key, i) => numberField('edges.' + key, edgeLabels[i], 0)));
    const fields = fieldset.querySelectorAll('input[data-field]');
    const link = find('[data-link-edges]');
    const reset = find('[data-reset-crop]');
    const edit = find('[data-adjust-crop]');
    const warning = find('[data-warning]');

    function update(mutator) {
        const draft = structuredClone(getDraft());
        mutator(draft);
        change(draft);
    }
    for (const mode of modes)
        mode.addEventListener('change', () =>
            update(d => {
                d.mode = mode.value;
            })
        );
    for (const button of radios)
        button.addEventListener('change', () =>
            update(d => {
                d[d.mode].position = button.value;
            })
        );
    select.addEventListener('change', () => update(d => selectRatio(d, select.value)));
    find('[data-swap]').addEventListener('click', () => update(swapRatio));
    link.addEventListener('change', () =>
        update(d => {
            d.linked = link.checked;
        })
    );
    for (const input of fields) {
        const [mode, key] = input.dataset.field.split('.');
        input.addEventListener('input', () =>
            update(d => {
                const value = Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : null;
                if (mode === 'edges' && d.linked) for (const edge of edges) d.edges[edge] = value;
                else d[mode][key] = value;
            })
        );
    }
    reset.addEventListener('click', () => change(cropDraft()));
    edit.addEventListener('click', () => adjust(edit));

    return ({ busy, hasImages, message, summary }) => {
        const draft = getDraft();
        const crop = activeCrop(draft);
        const active = crop.mode !== 'original';
        const error = cropError(crop);
        fieldset.disabled = busy;
        for (const input of modes) input.checked = input.value === draft.mode;
        find('[data-ratio-row]').hidden = crop.mode !== 'ratio';
        select.value = draft.ratioChoice;
        for (const block of root.querySelectorAll('[data-fields]')) {
            block.hidden =
                block.dataset.fields !== draft.mode || (draft.mode === 'ratio' && draft.ratioChoice !== 'custom');
            // Hidden, invalid drafts must never block native preset form submission.
            for (const input of block.querySelectorAll('input')) input.disabled = block.hidden;
        }
        for (const input of fields) {
            const [mode, key] = input.dataset.field.split('.');
            const value = draft[mode][key];
            if (input.valueAsNumber !== value && (value !== null || input.value)) input.value = value ?? '';
        }
        position.hidden = !['ratio', 'size'].includes(crop.mode);
        if (!position.hidden) {
            for (const input of radios) {
                input.checked = crop.position === input.value;
                const label = t(anchorLabels[input.value]);
                input.setAttribute('aria-label', label);
                input.parentElement.title = label;
            }
            find('[data-position-label]').textContent =
                typeof crop.position === 'string' ? t(anchorLabels[crop.position]) : t('Custom position');
        }
        find('[data-link-row]').hidden = crop.mode !== 'edges';
        link.checked = draft.linked;
        warning.textContent = message || error;
        warning.hidden = !warning.textContent;
        reset.disabled = !active;
        edit.hidden = !hasImages || !active;
        edit.disabled = Boolean(error);
        if (summary) {
            const section = root.closest('details');
            section.classList.toggle('crop-active', active);
            summary.classList.toggle('setting-error', Boolean(message || error));
            summary.textContent = message || cropSummary(crop);
            summary.title = summary.textContent;
        }
    };
}
