const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

// Only the visible area needs a backing store. Upload the source in bounded
// tiles so even a long panorama need never fit into a single canvas texture.
function paint(canvas, image, view, tile) {
    const { width, height, scale, x, y } = view;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const context = canvas.getContext('2d');
    if (scale === 1) {
        context.putImageData(image, -x, -y, x, y, width, height);
        return;
    }

    const tileWidth = Math.min(2048, image.width, Math.ceil(width / scale) + 1);
    const tileHeight = Math.min(2048, image.height, Math.ceil(height / scale) + 1);
    if (tile.width !== tileWidth) tile.width = tileWidth;
    if (tile.height !== tileHeight) tile.height = tileHeight;
    const source = tile.getContext('2d', { willReadFrequently: true });
    context.clearRect(0, 0, width, height);
    context.imageSmoothingEnabled = scale < 1;
    const right = Math.min(image.width, Math.ceil((x + width) / scale));
    const bottom = Math.min(image.height, Math.ceil((y + height) / scale));
    for (let sy = Math.floor(y / scale); sy < bottom; sy += tile.height) {
        const h = Math.min(tile.height, bottom - sy);
        const top = Math.round(sy * scale);
        for (let sx = Math.floor(x / scale); sx < right; sx += tile.width) {
            const w = Math.min(tile.width, right - sx);
            const left = Math.round(sx * scale);
            source.putImageData(image, -sx, -sy, sx, sy, w, h);
            context.drawImage(
                tile,
                0,
                0,
                w,
                h,
                left - x,
                top - y,
                Math.max(1, Math.round((sx + w) * scale) - left),
                Math.max(1, Math.round((sy + h) * scale) - top)
            );
        }
    }
}

export function createCompareViewer(container, t, onZoomChange) {
    const events = new AbortController();
    const on = (target, type, listener) => target.addEventListener(type, listener, { signal: events.signal });
    const create = tag => document.createElement(tag);
    const before = create('canvas');
    const after = create('canvas');
    const tile = create('canvas');
    const leftLabel = create('span');
    const rightLabel = create('span');
    const divider = create('div');
    const grip = create('i');
    container.setAttribute('role', 'group');
    container.setAttribute(
        'aria-label',
        t('Image comparison. Drag or use arrow keys to pan. Hold Space to view the original.')
    );
    leftLabel.textContent = t('Before');
    rightLabel.textContent = t('After');
    divider.id = 'compare-divider';
    divider.tabIndex = 0;
    divider.setAttribute('role', 'slider');
    divider.setAttribute('aria-label', t('Before/after divider'));
    divider.setAttribute('aria-valuemin', '0');
    divider.setAttribute('aria-valuemax', '100');
    grip.className = 'fa-solid fa-right-left';
    grip.setAttribute('aria-hidden', 'true');
    divider.append(grip);
    container.append(before, after, leftLabel, rightLabel, divider);

    let original, encoded, view, drag, frame;
    let offsetX = 0;
    let offsetY = 0;
    let split = 50;
    let showingBefore = false;
    const { dataset } = container;

    function positionDivider(percent) {
        split = clamp(percent, 0, 100);
        divider.setAttribute('aria-valuenow', String(Math.round(split)));
        if (!view) return;
        const edge = Math.round((split * view.width) / 100);
        container.style.setProperty('--compare-edge', edge / view.dpr + 'px');
        divider.style.left = (edge + view.left) / view.dpr + 'px';
    }

    function draw() {
        cancelAnimationFrame(frame);
        if (!original) return;
        const dpr = window.devicePixelRatio || 1;
        const bounds = container.getBoundingClientRect();
        const fullWidth = Math.round(bounds.width * dpr);
        const fullHeight = Math.round(bounds.height * dpr);
        const side = dataset.mode === 'side';
        const pane = side ? Math.floor(fullWidth / 2) : fullWidth;
        if (!pane || !fullHeight) return;

        // Work in device pixels. A 100% view never interpolates, even on Retina.
        const scale =
            dataset.zoom === 'fit'
                ? Math.min(pane / original.width, fullHeight / original.height)
                : Number(dataset.zoom) / 100;
        const w = Math.max(1, Math.round(original.width * scale));
        const h = Math.max(1, Math.round(original.height * scale));
        const width = Math.min(pane, w);
        const height = Math.min(fullHeight, h);
        const left = Math.floor((pane - width) / 2);
        const top = Math.floor((fullHeight - height) / 2);
        const limitX = (w - width) / 2;
        const limitY = (h - height) / 2;
        offsetX = clamp(offsetX, -limitX / scale, limitX / scale);
        offsetY = clamp(offsetY, -limitY / scale, limitY / scale);
        const x = Math.round(limitX + offsetX * scale);
        const y = Math.round(limitY + offsetY * scale);
        const moved =
            !view ||
            x !== view.x ||
            y !== view.y ||
            width !== view.width ||
            height !== view.height ||
            scale !== view.scale;
        const result = showingBefore && side ? original : encoded;
        const previous = view;
        view = { x, y, left, width, height, scale, dpr, original, result };
        container.toggleAttribute('data-pannable', limitX > 0 || limitY > 0);
        for (const element of [before, after, divider]) {
            element.style.top = top / dpr + 'px';
            element.style.height = height / dpr + 'px';
        }
        before.style.left = left / dpr + 'px';
        after.style.left = (left + (side ? fullWidth - pane : 0)) / dpr + 'px';
        before.style.width = after.style.width = width / dpr + 'px';
        if (moved || previous.original !== original) paint(before, original, view, tile);
        if (moved || previous.result !== result) paint(after, result, view, tile);
        divider.hidden = side;
        positionDivider(split);
    }

    function scheduleDraw() {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(draw);
    }

    function pan(dx, dy) {
        offsetX += (dx * view.dpr) / view.scale;
        offsetY += (dy * view.dpr) / view.scale;
        scheduleDraw();
    }

    function setZoom(value) {
        dataset.zoom = value;
        draw();
    }

    function showBefore(active) {
        if (showingBefore === active) return;
        showingBefore = active;
        container.toggleAttribute('data-before', active);
        rightLabel.textContent = t(active ? 'Before' : 'After');
        if (dataset.mode === 'side') draw();
    }

    function stopDrag() {
        if (drag?.target.hasPointerCapture(drag.id)) drag.target.releasePointerCapture(drag.id);
        drag = null;
    }

    on(container, 'dblclick', event => {
        if (!view || event.target !== container || event.button !== 0) return;
        setZoom(dataset.zoom === 'fit' ? '100' : 'fit');
        onZoomChange?.(dataset.zoom);
    });
    on(container, 'pointerdown', event => {
        if (!view || !event.isPrimary || event.button !== 0) return;
        const target = event.target;
        if (target !== container && target !== divider) return;
        event.preventDefault();
        target.focus({ preventScroll: true });
        // Capture on the divider itself so its clicks never become image clicks.
        target.setPointerCapture(event.pointerId);
        drag = { id: event.pointerId, target, x: event.clientX, y: event.clientY, split };
    });
    on(container, 'pointermove', event => {
        if (drag?.id !== event.pointerId) return;
        if (drag.target === divider) {
            positionDivider(drag.split + ((event.clientX - drag.x) * view.dpr * 100) / view.width);
        } else {
            pan(drag.x - event.clientX, drag.y - event.clientY);
            drag.x = event.clientX;
            drag.y = event.clientY;
        }
    });
    on(container, 'lostpointercapture', stopDrag);
    on(container, 'wheel', event => {
        if (!view || event.ctrlKey || event.metaKey || !('pannable' in dataset)) return;
        event.preventDefault();
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? container.clientHeight : 1;
        pan(event.deltaX * unit, event.deltaY * unit);
    });
    on(container, 'keydown', event => {
        if (!view || event.altKey || event.ctrlKey || event.metaKey) return;
        const arrow = arrows[event.key];
        if (event.target === divider) {
            const keys = { Home: 0, End: 100, PageUp: split + 10, PageDown: split - 10 };
            if (arrow) positionDivider(Math.round(split) + (arrow[0] - arrow[1]) * (event.shiftKey ? 10 : 1));
            else if (Object.hasOwn(keys, event.key)) positionDivider(keys[event.key]);
            else return;
        } else if (arrow) {
            const step = event.shiftKey ? 100 : 16;
            pan(arrow[0] * step, arrow[1] * step);
        } else return;
        event.preventDefault();
    });
    on(document, 'keydown', event => {
        if (!view || event.key !== ' ' || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey)
            return;
        if (event.target !== document.body && event.target !== container) return;
        event.preventDefault();
        if (!event.repeat) showBefore(true);
    });
    on(document, 'keyup', event => {
        if (event.key === ' ') showBefore(false);
    });
    on(document, 'focusin', () => showBefore(false));
    on(container, 'focusout', () => showBefore(false));
    on(window, 'blur', () => {
        stopDrag();
        showBefore(false);
    });
    const resize = new ResizeObserver(draw);
    resize.observe(container);
    // A window can move between displays without changing its CSS size.
    function watchResolution() {
        const media = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
        media.addEventListener(
            'change',
            () => {
                watchResolution();
                scheduleDraw();
            },
            { signal: events.signal, once: true }
        );
    }
    watchResolution();

    function clear(resetControls = true) {
        cancelAnimationFrame(frame);
        stopDrag();
        original = encoded = view = null;
        showBefore(false);
        dataset.zoom = 'fit';
        offsetX = offsetY = 0;
        if (resetControls) {
            dataset.mode = 'slider';
            positionDivider(50);
        }
        delete dataset.pannable;
        delete dataset.ready;
        container.removeAttribute('tabindex');
        for (const canvas of [before, after, tile]) canvas.width = canvas.height = 0;
    }

    clear();
    return {
        setImages(reference, result, reset) {
            if (reset) {
                stopDrag();
                offsetX = offsetY = 0;
                dataset.zoom = 'fit';
            }
            original = reference;
            encoded = result;
            container.tabIndex = 0;
            dataset.ready = '';
            draw();
        },
        setZoom,
        setMode(value) {
            dataset.mode = value;
            draw();
        },
        clear,
        dispose() {
            events.abort();
            resize.disconnect();
            clear();
            container.replaceChildren();
            for (const attribute of ['role', 'aria-label', 'data-mode', 'data-zoom'])
                container.removeAttribute(attribute);
            container.style.removeProperty('--compare-edge');
        },
    };
}
