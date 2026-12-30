import { createAppSettings } from './vendor/oli-designsystem/index.js';
import { bindStaticText, setLanguage, t } from './i18n.js';

export function initPreferences({ container, appInfo, onAbout, invoke, onLanguageChange }) {
    // Bind only the host markup. AppSettings translates its own labels.
    const translatePage = bindStaticText(document.body);
    const settings = createAppSettings({
        ...appInfo,
        theme: { storageKey: 'bulkpixel-theme' },
        languageStorageKey: 'bulkpixel-language',
        defaultLanguage: 'en',
        onAbout,
    });

    function translate(language) {
        setLanguage(language);
        translatePage();
        invoke('set_menu_labels', {
            views: [t('Convert'), t('Compare'), t('Presets'), t('Watched Folders'), t('Settings')],
            about: t('About BulkPixel'),
        }).catch(error => console.error('Unable to update menu labels', error));
    }

    function changed(event) {
        translate(event.detail.language);
        onLanguageChange();
    }

    settings.node.addEventListener('oj:languagechange', changed);
    container.append(settings.node);
    translate(settings.language());

    return () => {
        settings.node.removeEventListener('oj:languagechange', changed);
        settings.dispose();
        settings.node.remove();
    };
}
