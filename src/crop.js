import { t } from './i18n.js';
import { transformedDimensions } from './transform.js';

export const ratios = ['1:1', '4:3', '3:2', '5:4', '16:9', '21:9', '4:5', '2:3', '3:4', '9:16'];
export const edges = ['top', 'right', 'bottom', 'left'];
export const edgeLabels = ['Top', 'Right', 'Bottom', 'Left'];
export const anchorLabels = {
    'top-left': 'Top Left',
    'top-center': 'Top Center',
    'top-right': 'Top Right',
    'center-left': 'Center Left',
    center: 'Center',
    'center-right': 'Center Right',
    'bottom-left': 'Bottom Left',
    'bottom-center': 'Bottom Center',
    'bottom-right': 'Bottom Right',
};
export const anchors = Object.keys(anchorLabels);
export const originalCrop = Object.freeze({ mode: 'original' });

// The panel remembers inactive modes. Only the active settings cross the IPC boundary.
export function cropDraft(crop = originalCrop) {
    const { mode, ...values } = crop;
    const draft = {
        mode,
        size: { width: 1200, height: 630, position: 'center' },
        ratio: { width: 1, height: 1, position: 'center' },
        edges: { top: 0, right: 0, bottom: 0, left: 0 },
        linked: false,
        custom: { width: 1, height: 1 },
        ratioChoice: '1:1',
    };
    if (mode !== 'original') Object.assign(draft[mode], values);
    if (mode === 'ratio') {
        const value = `${crop.width}:${crop.height}`;
        draft.ratioChoice = ratios.includes(value) ? value : 'custom';
        if (draft.ratioChoice === 'custom') draft.custom = { width: crop.width, height: crop.height };
    }
    return draft;
}

export function activeCrop(draft) {
    if (!draft || draft.mode === 'original') return originalCrop;
    return { mode: draft.mode, ...draft[draft.mode] };
}

export function selectRatio(draft, choice) {
    if (draft.ratioChoice === 'custom') {
        const { width, height } = draft.ratio;
        draft.custom = { width, height };
    }
    draft.ratioChoice = choice;
    if (choice === 'custom') Object.assign(draft.ratio, draft.custom);
    else [draft.ratio.width, draft.ratio.height] = choice.split(':').map(Number);
}

export function swapRatio(draft) {
    const { width, height } = draft.ratio;
    Object.assign(draft.ratio, { width: height, height: width });
    const value = `${height}:${width}`;
    draft.ratioChoice = draft.ratioChoice !== 'custom' && ratios.includes(value) ? value : 'custom';
}

function integer(value, minimum) {
    return Number.isInteger(value) && value >= minimum && value <= 0xffffffff;
}

export function cropError(crop) {
    switch (crop.mode) {
        case 'original':
            return '';
        case 'edges':
            if (!edges.every(key => integer(crop[key], 0))) return t('Edges must be non-negative integers.');
            return edgeError(crop, 0xffffffff, 0xffffffff);
        case 'size':
        case 'ratio': {
            if (!integer(crop.width, 1) || !integer(crop.height, 1))
                return crop.mode === 'ratio'
                    ? t('Crop ratio values must be positive integers.')
                    : t('Crop dimensions must be positive integers.');
            const { position: p = 'center' } = crop;
            if (anchors.includes(p) || [p?.x, p?.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) return '';
            return t('Crop position coordinates must be between 0 and 1.');
        }
        default:
            return t('Invalid crop mode.');
    }
}

function edgeError({ left, right, top, bottom }, width, height) {
    if (left + right >= width) return t('Left and right edges must leave at least one pixel.');
    if (top + bottom >= height) return t('Top and bottom edges must leave at least one pixel.');
    return '';
}

export function positionOf(position = 'center') {
    const i = anchors.indexOf(position);
    return i < 0 ? position : { x: (i % 3) / 2, y: Math.floor(i / 3) / 2 };
}

// Products of two u32 dimensions can exceed the exact integer range of Number.
// Round to nearest, breaking ties towards the larger coordinate (same as Rust).
function ratioSize(width, height, crop) {
    const w = BigInt(width),
        h = BigInt(height),
        rw = BigInt(crop.width),
        rh = BigInt(crop.height);
    const round = (n, d) => Math.max(1, Number((n + d / 2n) / d));
    return w * rh > h * rw ? [round(h * rw, rh), height] : [width, round(w * rh, rw)];
}

export function cropRect({ width, height }, crop = originalCrop) {
    const error = cropError(crop);
    if (error) return { error };
    if (!integer(width, 1) || !integer(height, 1)) return { error: t('Image dimensions must be positive.') };
    if (crop.mode === 'original') return { x: 0, y: 0, width, height };
    if (crop.mode === 'edges') {
        const { left, right, top, bottom } = crop;
        const error = edgeError(crop, width, height);
        if (error) return { error };
        return { x: left, y: top, width: width - left - right, height: height - top - bottom };
    }
    const [w, h] = crop.mode === 'ratio' ? ratioSize(width, height, crop) : [crop.width, crop.height];
    if (w > width) return { error: t('Crop width exceeds the image width.') };
    if (h > height) return { error: t('Crop height exceeds the image height.') };
    const p = positionOf(crop.position);
    return { x: Math.round((width - w) * p.x), y: Math.round((height - h) * p.y), width: w, height: h };
}

export function cropSummary(crop = originalCrop) {
    const error = cropError(crop);
    if (error) return error;
    if (crop.mode === 'original') return t('Original');
    if (crop.mode === 'edges')
        return (
            edges
                .map((key, i) => (crop[key] ? `${t(edgeLabels[i])} ${crop[key]} px` : ''))
                .filter(Boolean)
                .join(' · ') || t('Edges') + ' · 0 px'
        );
    const position = t(anchorLabels[crop.position ?? 'center'] ?? 'Custom position');
    const size = crop.mode === 'ratio' ? `${crop.width}:${crop.height}` : `${crop.width} × ${crop.height} px`;
    return size + ' · ' + position;
}

// In multi-export each (preset, image) pair is a separate output. A failed
// pair should not veto the same image in a different preset.
export function checkCrops(images, settings) {
    const issues = new Map();
    const total = images.length * settings.length;
    let count = 0;
    for (const setting of settings) {
        const { crop = originalCrop, transform, name } = setting;
        const error = cropError(crop);
        if (error) return { issues, error };
        if (crop.mode === 'original') continue;
        for (const image of images) {
            const source = transformedDimensions(image, transform);
            const rect = cropRect(source, crop);
            let failure = rect.error;
            if (!failure) {
                // The native guard allows 512 MiB. Check the minimum RGBA
                // footprint here, since actual bit depth is known on decode.
                const target = exportDimensions(rect, setting);
                const longest = Math.max(target.width, target.height);
                if (setting.format === 'webp' && longest > 16383)
                    failure = t('WebP dimensions cannot exceed 16383 pixels.');
                else if (['jpeg', 'avif'].includes(setting.format) && longest > 65535)
                    failure = t('JPEG and AVIF dimensions cannot exceed 65535 pixels.');
                else if (target.width * target.height * 4 > 512 * 1024 * 1024)
                    failure = t('The requested output is too large to render.');
            }
            if (!failure) continue;
            count++;
            const message = name ? name + ' · ' + failure : failure;
            issues.set(image.id, [issues.get(image.id), message].filter(Boolean).join(' · '));
        }
    }
    if (!count) return { issues };
    if (total === 1) {
        const reason = issues.get(images[0].id);
        return { issues, warning: reason, error: reason };
    }
    const warning = t(
        settings.length > 1
            ? '{count} of {total} outputs cannot be cropped.'
            : '{count} of {total} images cannot be cropped.',
        { count, total }
    );
    return { issues, warning, error: count === total ? warning : '' };
}

export function exportDimensions({ width, height }, settings) {
    if (settings.resizeMode === 'width' && Number(settings.width) > 0) {
        return {
            width: Number(settings.width),
            height: Math.max(1, Math.round((height * Number(settings.width)) / width)),
        };
    }
    if (settings.resizeMode === 'height' && Number(settings.height) > 0) {
        return {
            width: Math.max(1, Math.round((width * Number(settings.height)) / height)),
            height: Number(settings.height),
        };
    }
    return { width, height };
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function moveRect(source, rect, dx, dy, handle = '') {
    const { x, y, width, height } = rect;
    if (!handle)
        return { ...rect, x: clamp(x + dx, 0, source.width - width), y: clamp(y + dy, 0, source.height - height) };
    const left = handle.includes('w') ? clamp(x + dx, 0, x + width - 1) : x;
    const top = handle.includes('n') ? clamp(y + dy, 0, y + height - 1) : y;
    const right = handle.includes('e') ? clamp(x + width + dx, x + 1, source.width) : x + width;
    const bottom = handle.includes('s') ? clamp(y + height + dy, y + 1, source.height) : y + height;
    return { x: left, y: top, width: right - left, height: bottom - top };
}

export function reposition(crop, source, rect) {
    const { x, y, width, height } = rect;
    if (crop.mode === 'edges')
        return { mode: 'edges', top: y, right: source.width - x - width, bottom: source.height - y - height, left: x };
    const previous = positionOf(crop.position);
    // Keep an axis that cannot move on this reference image meaningful on others.
    return {
        ...crop,
        position: {
            x: source.width > width ? x / (source.width - width) : previous.x,
            y: source.height > height ? y / (source.height - height) : previous.y,
        },
    };
}
