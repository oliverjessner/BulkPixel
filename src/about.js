import { createAboutPanel, openDialog, closeDialog } from './vendor/oj-designsystem/index.js';

export function createAboutModal({ appApi, eventApi, invoke }) {
    const dialog = document.querySelector('#about-dialog');
    const content = document.querySelector('#about-content');
    const message = document.querySelector('#about-message');
    const buttons = [...document.querySelectorAll('[data-about-open]')];
    let panel;
    let loading;
    let unlisten;
    let disposed = false;

    async function loadPanel() {
        if (panel) return;
        if (!loading) {
            loading = Promise.all([appApi.getName(), appApi.getVersion()]).then(([appName, version]) => {
                if (disposed) return;
                panel = createAboutPanel({
                    appName, version,
                    logo: '/assets/icons/logo.png',
                    description: 'Convert and resize images in batches, entirely on your Mac.',
                    author: 'Oliver Jessner',
                    license: 'MIT',
                    website: 'https://oliverjessner.at/bulkpixel',
                    sourceCode: 'https://github.com/oliverjessner/BulkPixel',
                    headingLevel: 3,
                    onOpenExternal: url => invoke('open_external_url', { url }),
                });
                content.append(panel.node);
            }).finally(() => { loading = null; });
        }
        await loading;
    }

    async function show(trigger = document.activeElement) {
        if (disposed) return;
        openDialog(dialog, { trigger });
        message.hidden = Boolean(panel);
        message.dataset.ojKind = 'info';
        message.textContent = 'Loading app information…';
        try {
            await loadPanel();
            if (!disposed) message.hidden = true;
        } catch {
            if (!disposed) {
                message.hidden = false;
                message.dataset.ojKind = 'error';
                message.textContent = 'App information could not be loaded. Close About and try again.';
            }
        }
    }

    const onButton = event => { void show(event.currentTarget); };
    const onBackdrop = event => { if (event.target === dialog) closeDialog(dialog); };
    const onOpenError = () => {
        message.hidden = false;
        message.dataset.ojKind = 'error';
        message.textContent = 'The link could not be opened in your browser. Please try again.';
    };
    buttons.forEach(button => button.addEventListener('click', onButton));
    dialog.addEventListener('click', onBackdrop);
    dialog.addEventListener('oj:openerror', onOpenError);

    async function consumeRequest() {
        if (await invoke('take_about_request')) await show();
    }

    return {
        async start() {
            unlisten = await eventApi.listen('show-about', () => {
                void consumeRequest().catch(onOpenError);
            });
            if (disposed) { unlisten(); return; }
            await consumeRequest();
        },
        dispose() {
            disposed = true;
            unlisten?.();
            buttons.forEach(button => button.removeEventListener('click', onButton));
            dialog.removeEventListener('click', onBackdrop);
            dialog.removeEventListener('oj:openerror', onOpenError);
            closeDialog(dialog);
            panel?.dispose();
            panel?.node.remove();
        },
    };
}
