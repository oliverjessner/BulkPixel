import { getLanguage, t } from './i18n.js';
import { createAboutModal, toast } from './vendor/oli-designsystem/index.js';

export function createAppAbout({ appInfo, eventApi, invoke }) {
    let modal;
    let unlisten;
    let disposed = false;

    const onOpenError = () =>
        toast(t('The link could not be opened in your browser. Please try again.'), {
            dismissLabel: t('Dismiss notification'),
            type: 'error',
            root: modal.node,
        });

    function disposeModal() {
        modal?.node.removeEventListener('oj:openerror', onOpenError);
        modal?.dispose();
        modal?.node.remove();
        modal = null;
    }

    function show(trigger = document.activeElement) {
        if (disposed) return;
        try {
            const language = getLanguage();
            if (modal && modal.node.lang !== language) disposeModal();
            if (!modal) {
                modal = createAboutModal({
                    ...appInfo,
                    language,
                    description: t('Convert and resize images in batches, entirely on your Mac.'),
                    author: 'Oliver Jessner',
                    license: 'MIT',
                    website: 'https://oliverjessner.at/bulkpixel',
                    sourceCode: 'https://github.com/oliverjessner/BulkPixel',
                    onOpenExternal: url => invoke('open_external_url', { url }),
                });
                document.body.append(modal.node);
                modal.node.addEventListener('oj:openerror', onOpenError);
            }
            modal.open(trigger);
        } catch {
            toast(t('App information could not be loaded. Please try again.'), {
                dismissLabel: t('Dismiss notification'),
                type: 'error',
            });
        }
    }

    async function consumeRequest() {
        if (await invoke('take_about_request')) show();
    }

    return {
        show,
        async start() {
            unlisten = await eventApi.listen('show-about', () => {
                void consumeRequest().catch(() => {
                    if (!disposed)
                        toast(t('About could not be opened. Please try again.'), {
                            dismissLabel: t('Dismiss notification'),
                            type: 'error',
                        });
                });
            });
            if (disposed) {
                unlisten();
                return;
            }
            await consumeRequest();
        },
        dispose() {
            disposed = true;
            unlisten?.();
            disposeModal();
        },
    };
}
