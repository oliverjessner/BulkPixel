import { applyTheme, initTheme } from './vendor/oj-designsystem/index.js';
import { bindStaticText, getLanguage, setLanguage, t } from './i18n.js';

const themeKey = 'bulkpixel-theme';
const languageKey = 'bulkpixel-language';

function read(key) {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

export function initPreferences({ invoke, onLanguageChange }) {
    const view = document.querySelector('#settings-view');
    const warning = view.querySelector('#preference-error');
    const translatePage = bindStaticText(document.body);
    const cleanupTheme = initTheme(document, { storageKey: themeKey });
    const unsaved = new Set();

    function save(key, value) {
        try {
            if (value === 'system') localStorage.removeItem(key);
            else localStorage.setItem(key, value);
            unsaved.delete(key);
        } catch {
            unsaved.add(key);
        }
        warning.hidden = !unsaved.size;
    }

    function translate() {
        translatePage();
        invoke('set_menu_labels', {
            views: [t('Convert'), t('Presets'), t('Watched Folders'), t('Settings')],
            about: t('About BulkPixel'),
        }).catch(error => console.error('Unable to update menu labels', error));
    }

    setLanguage(read(languageKey));
    translate();
    const storedTheme = read(themeKey);
    for (const radio of view.querySelectorAll('input[name="theme"]')) {
        radio.checked = radio.value === (['light', 'dark'].includes(storedTheme) ? storedTheme : 'system');
        radio.addEventListener('change', () => {
            save(themeKey, radio.value);
            // Use the selected value even if WebKit refused to persist it.
            applyTheme(document, { storageKey: null, defaultTheme: radio.value });
        });
    }
    for (const radio of view.querySelectorAll('input[name="language"]')) {
        radio.checked = radio.value === getLanguage();
        radio.addEventListener('change', () => {
            setLanguage(radio.value);
            save(languageKey, getLanguage());
            translate();
            onLanguageChange();
        });
    }
    window.addEventListener('pagehide', cleanupTheme, { once: true });
}
