import { createAboutModal, toast } from './vendor/oj-designsystem/index.js';

export function createAppAbout({ appApi, eventApi, invoke }) {
    const buttons = [...document.querySelectorAll('[data-about-open]')];
    let modal;
    let loading;
    let unlisten;
    let disposed = false;

    const onOpenError = () => toast('The link could not be opened in your browser. Please try again.', {type:'error', root:modal.node});

    async function loadModal() {
        if (modal) return modal;
        if (!loading) {
            loading = Promise.all([appApi.getName(), appApi.getVersion()]).then(([appName, version]) => {
                if (disposed) return;
                modal = createAboutModal({
                    appName, version,
                    logo: '/assets/icons/logo.png',
                    description: 'Convert and resize images in batches, entirely on your Mac.',
                    author: 'Oliver Jessner',
                    license: 'MIT',
                    website: 'https://oliverjessner.at/bulkpixel',
                    sourceCode: 'https://github.com/oliverjessner/BulkPixel',
                    accent: getComputedStyle(document.documentElement).getPropertyValue('--oj-accent').trim(),
                    onOpenExternal: url => invoke('open_external_url', { url }),
                });
                document.body.append(modal.node);
                modal.node.addEventListener('oj:openerror', onOpenError);
                return modal;
            }).finally(() => { loading = null; });
        }
        return loading;
    }

    async function show(trigger = document.activeElement) {
        if (disposed) return;
        try {
            const about = await loadModal();
            if (!disposed) about.open(trigger);
        } catch {
            if (!disposed) toast('App information could not be loaded. Please try again.', {type:'error'});
        }
    }

    const onButton = event => { void show(event.currentTarget); };
    buttons.forEach(button => button.addEventListener('click', onButton));

    async function consumeRequest() {
        if (await invoke('take_about_request')) await show();
    }

    return {
        async start() {
            unlisten = await eventApi.listen('show-about', () => {
                void consumeRequest().catch(() => {
                    if (!disposed) toast('About could not be opened. Please try again.', {type:'error'});
                });
            });
            if (disposed) { unlisten(); return; }
            await consumeRequest();
        },
        dispose() {
            disposed = true;
            unlisten?.();
            buttons.forEach(button => button.removeEventListener('click', onButton));
            modal?.node.removeEventListener('oj:openerror', onOpenError);
            modal?.dispose();
            modal?.node.remove();
        },
    };
}
