import { getLanguage, t } from './i18n.js';
import { initTooltips } from './vendor/oli-designsystem/index.js';

// CSS matrix(a,b,c,d,0,0) in screen coordinates. The names match the Rust
// Transform enum. Multiplying on the left applies the next edit in view space.
const matrices = {
    identity: [1, 0, 0, 1],
    rotate90: [0, 1, -1, 0],
    rotate180: [-1, 0, 0, -1],
    rotate270: [0, -1, 1, 0],
    flipHorizontal: [-1, 0, 0, 1],
    flipVertical: [1, 0, 0, -1],
    transpose: [0, 1, 1, 0],
    transverse: [0, -1, -1, 0],
};

const orientations = new Map(Object.entries(matrices).map(([name, matrix]) => [matrix.join(), name]));

export function composeTransform(current = 'identity', operation) {
    if (operation === 'reset') return 'identity';
    const [a, b, c, d] = matrices[current];
    const [x, y, z, w] = matrices[operation];
    return orientations.get([x * a + z * b, y * a + w * b, x * c + z * d, y * c + w * d].join());
}

export function transformedDimensions({ width, height }, transform = 'identity') {
    return matrices[transform][0] === 0 ? { width: height, height: width } : { width, height };
}

export function orientThumbnail(img, transform = 'identity') {
    const matrix = matrices[transform];
    img.classList.toggle('swapped-axes', matrix[0] === 0);
    img.style.transform = transform === 'identity' ? '' : `matrix(${matrix.join()},0,0)`;
}

const operations = [
    ['rotate270', 'rotate-left', 'Rotate 90° Left'],
    ['rotate90', 'rotate-right', 'Rotate 90° Right'],
    ['rotate180', 'arrows-rotate', 'Rotate 180°'],
    ['flipHorizontal', 'arrows-left-right', 'Flip Horizontal'],
    ['flipVertical', 'arrows-up-down', 'Flip Vertical'],
];

export function transformLabel(transform = 'identity') {
    switch (transform) {
        case 'rotate90':
            return t('90° Right');
        case 'rotate270':
            return t('90° Left');
        case 'rotate180':
            return '180°';
        case 'flipHorizontal':
            return t('Flip Horizontal');
        case 'flipVertical':
            return t('Flip Vertical');
        case 'transpose':
            return `${t('90° Right')} · ${t('Flip Horizontal')}`;
        case 'transverse':
            return `${t('90° Right')} · ${t('Flip Vertical')}`;
        default:
            return t('Original');
    }
}

export function createTransformControls(root, onChange) {
    const buttons = document.createElement('div');
    buttons.className = 'transform-buttons';
    buttons.setAttribute('role', 'group');
    for (const [operation, icon] of operations) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'oj-icon-button';
        button.dataset.operation = operation;
        const glyph = document.createElement('i');
        glyph.className = `fa-solid fa-${icon}`;
        glyph.setAttribute('aria-hidden', 'true');
        button.append(glyph);
        button.addEventListener('click', () => onChange(operation));
        buttons.append(button);
    }

    const current = document.createElement('span');
    current.className = 'oj-caption oj-muted';
    current.setAttribute('role', 'status');
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'oj-button oj-button-ghost oj-button-compact';
    reset.dataset.operation = 'reset';
    reset.addEventListener('click', () => onChange('reset'));
    root.append(buttons, current, reset);

    let language;
    let cleanup;
    // Tooltips live outside the scroll area. A focused button can scroll out
    // of view without losing focus, especially in the minimum window.
    const visibility = new IntersectionObserver(entries => {
        for (const { target, isIntersecting } of entries) {
            if (isIntersecting) continue;
            const tooltip = document.getElementById(target.getAttribute('aria-describedby'));
            if (tooltip) tooltip.hidden = true;
        }
    });
    for (const button of buttons.children) visibility.observe(button);
    window.addEventListener(
        'pagehide',
        () => {
            visibility.disconnect();
            cleanup?.();
        },
        { once: true }
    );
    return (transform, busy) => {
        if (language !== getLanguage()) {
            cleanup?.();
            language = getLanguage();
            buttons.setAttribute('aria-label', t('Transform'));
            operations.forEach(([, , label], i) => {
                const button = buttons.children[i];
                button.setAttribute('aria-label', t(label));
                button.dataset.ojTooltip = t(label);
            });
            reset.textContent = t('Reset');
            reset.setAttribute('aria-label', t('Reset transformation'));
            cleanup = initTooltips(buttons);
        }
        const label = transformLabel(transform);
        if (current.textContent !== label) current.textContent = label;
        for (const button of buttons.children) button.disabled = busy;
        reset.disabled = busy || transform === 'identity';
    };
}
