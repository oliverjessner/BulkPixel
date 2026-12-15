import { createInstance } from './vendor/i18next.js';
import labels from './locales/labels.js';
import widgets from './locales/widgets.js';
import messages from './locales/messages.js';
import metadata from './locales/metadata.js';
import native from './locales/native.js';
import plurals from './locales/plurals.js';

export const languages = ['en', 'de'];
const german = { ...labels, ...widgets, ...messages, ...native, ...metadata };
const english = Object.fromEntries(Object.keys(german).map(key => [key, key]));
const i18n = createInstance();
// The English UI copy is also the key. Everything is bundled, so startup is synchronous.
i18n.init({
    initAsync: false,
    lng: 'en',
    fallbackLng: 'en',
    supportedLngs: languages,
    resources: {
        en: { translation: { ...english, ...plurals.en } },
        de: { translation: { ...german, ...plurals.de } },
    },
    keySeparator: false,
    nsSeparator: false,
    interpolation: {
        prefix: '{',
        suffix: '}',
        // Translations go into text nodes and DOM properties, never HTML.
        escapeValue: false,
        skipOnVariables: true,
    },
});

let language = 'en';
export const getLanguage = () => language;
export function setLanguage(value) {
    language = languages.includes(value) ? value : 'en';
    if (typeof document !== 'undefined') document.documentElement.lang = language;
}

export function t(key, values = {}) {
    return i18n.t(key, {
        lng: language,
        nest: false,
        replace: values,
        ...(typeof values.count === 'number' ? { count: values.count } : {}),
    });
}

export function metadataLabel(label) {
    return Object.hasOwn(metadata, label) ? t(label) : label;
}

const decimals = new Map();
export function decimal(value, digits = 1) {
    const key = language + digits;
    if (!decimals.has(key))
        decimals.set(
            key,
            new Intl.NumberFormat(language, {
                minimumFractionDigits: digits,
                maximumFractionDigits: digits,
                useGrouping: false,
            })
        );
    return decimals.get(key).format(value);
}

// Bind only the original static copy, before any user files or preset names are rendered.
// Retaining text nodes also preserves icons, focus and handlers when the header moves links.
export function bindStaticText(root) {
    const updates = [];
    for (const element of root.querySelectorAll('*')) {
        for (const node of element.childNodes) {
            if (node.nodeType !== Node.TEXT_NODE) continue;
            const source = node.data;
            const key = source.trim().replace(/\s+/g, ' ');
            if (Object.hasOwn(german, key)) {
                updates.push(() => {
                    node.data = source.replace(source.trim(), () => t(key));
                });
            }
        }
        for (const attr of ['aria-label', 'placeholder', 'title']) {
            const key = element.getAttribute(attr);
            if (key && Object.hasOwn(german, key)) updates.push(() => element.setAttribute(attr, t(key)));
        }
    }
    return () => updates.forEach(update => update());
}

// The Rust API also serves the CLI. Match only known messages and retain paths and diagnostics verbatim.
const patterns = Object.keys(native)
    .filter(key => key.includes('{'))
    .map(key => {
        const fields = [];
        const pattern = key
            .split(/(\{\w+\})/)
            .map(part => {
                if (part.startsWith('{')) {
                    fields.push(part.slice(1, -1));
                    return '(.+?)';
                }
                return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            })
            .join('');
        return { key, fields, regex: new RegExp('^' + pattern + '$', 's') };
    });

export function localizedMessage(message) {
    if (!message || language === 'en') return message;
    if (Object.hasOwn(german, message)) return t(message);
    for (const { key, fields, regex } of patterns) {
        const match = regex.exec(message);
        if (match) return t(key, Object.fromEntries(fields.map((field, i) => [field, match[i + 1]])));
    }
    return message;
}
