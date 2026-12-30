import { initDropdowns } from './vendor/oli-designsystem/index.js';
import { t } from './i18n.js';

export function showZoom(zoom, value) {
    for (const option of zoom.querySelectorAll('[data-zoom]')) {
        const attribute = option.hasAttribute('role') ? 'aria-checked' : 'aria-pressed';
        option.setAttribute(attribute, String(option.dataset.zoom === value));
    }
    const level = ['200', '400'].includes(value) ? value + '%' : '';
    zoom.querySelector('#compare-zoom-level').textContent = level;
    const menu = zoom.querySelector('#compare-zoom-menu');
    menu.setAttribute('aria-label', [t('More zoom levels'), level].filter(Boolean).join(', '));
}

// The settings panel scrolls independently at narrow widths. Keep the tooltip
// in the top layer and constrain it to the visible comparison workspace.
function bindTooltip(get, signal) {
    const info = get('info');
    const tip = get('tip');
    const settings = get('settings');
    const hide = () => tip.hidePopover();
    function position() {
        const bounds = get('workspace').getBoundingClientRect();
        const anchor = info.getBoundingClientRect();
        const left = Math.min(anchor.left, bounds.right - tip.offsetWidth);
        const above = anchor.top - tip.offsetHeight;
        tip.style.left = Math.max(bounds.left, left) + 'px';
        const top = above >= bounds.top ? above : anchor.bottom;
        tip.style.top = Math.min(top, bounds.bottom - tip.offsetHeight) + 'px';
    }
    function show() {
        tip.showPopover();
        position();
    }
    function onScroll() {
        if (!tip.matches(':popover-open')) return;
        const panel = settings.getBoundingClientRect();
        const anchor = info.getBoundingClientRect();
        if (anchor.top >= panel.bottom || anchor.bottom <= panel.top) hide();
        else position();
    }
    function dismiss(event) {
        if (event.relatedTarget !== tip && event.relatedTarget !== info && !info.matches(':focus')) hide();
    }
    info.addEventListener('focus', show, { signal });
    info.addEventListener('mouseenter', show, { signal });
    info.addEventListener('click', show, { signal });
    info.addEventListener('mouseleave', dismiss, { signal });
    tip.addEventListener('mouseleave', dismiss, { signal });
    info.addEventListener('blur', hide, { signal });
    document.addEventListener(
        'keydown',
        event => {
            if (event.key === 'Escape') hide();
        },
        { signal }
    );
    settings.addEventListener('scroll', onScroll, { signal });
    window.addEventListener('resize', hide, { signal });
    signal.addEventListener('abort', hide, { once: true });
}

export function bindCompareControls(get, viewer, signal) {
    const zoom = get('zoom');
    const toggle = get('toggle');
    const settings = get('settings');
    function expand(open) {
        get('tip').hidePopover();
        settings.hidden = !open;
        toggle.setAttribute('aria-expanded', String(open));
        toggle.title = t(open ? 'Hide export settings' : 'Show export settings');
        toggle.setAttribute('aria-label', toggle.title);
    }
    expand(true);
    toggle.addEventListener('click', () => expand(settings.hidden), { signal });
    bindTooltip(get, signal);
    const dispose = initDropdowns(zoom);
    signal.addEventListener('abort', dispose, { once: true });
    zoom.addEventListener(
        'click',
        event => {
            const choice = event.target.closest('[data-zoom]');
            if (!choice) return;
            viewer.setZoom(choice.dataset.zoom);
            showZoom(zoom, choice.dataset.zoom);
        },
        { signal }
    );
}
