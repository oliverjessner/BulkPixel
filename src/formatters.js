import { decimal, metadataLabel, t } from './i18n.js';
const SIZE_UNITS = ['B', 'KB', 'MB', 'GB'];

export function formatBytes(bytes = 0) {
    if (!Number.isFinite(bytes)) {
        return '0 B';
    }

    let value = bytes;
    let unitIndex = 0;

    while (value >= 1024 && unitIndex < SIZE_UNITS.length - 1) {
        value /= 1024;
        unitIndex += 1;
    }

    if (unitIndex === 0) {
        return `${Math.round(value)} ${SIZE_UNITS[unitIndex]}`;
    }

    return `${decimal(value)} ${SIZE_UNITS[unitIndex]}`;
}

export function formatPercent(value = 0) {
    if (!Number.isFinite(value)) {
        return '0%';
    }

    return `${decimal(Math.abs(value))}%`;
}

export function formatDuration(milliseconds = 0) {
    const seconds = Math.max(0, Math.floor(milliseconds / 1000));
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = seconds % 60;

    return minutes > 0
        ? t('{minutes}min {seconds}sec', { minutes, seconds: remainingSeconds })
        : t('{seconds}sec', { seconds: remainingSeconds });
}

export function formatDate(value = '') {
    const text = String(value);
    if (text.length < 10) {
        return text || '—';
    }

    return `${text.slice(8, 10)}.${text.slice(5, 7)}.${text.slice(0, 4)}`;
}

export function formatDimensions(width, height) {
    return `${width} × ${height}`;
}

export function formatMegapixels(width, height) {
    const pixels = Number(width) * Number(height);
    if (!Number.isFinite(pixels) || pixels <= 0) {
        return t('Unknown');
    }

    return `${decimal(pixels / 1_000_000)} MP`;
}

export function formatAspectRatio(width, height) {
    const normalizedWidth = Math.round(Number(width));
    const normalizedHeight = Math.round(Number(height));
    if (normalizedWidth <= 0 || normalizedHeight <= 0) {
        return t('Unknown');
    }

    const divisor = greatestCommonDivisor(normalizedWidth, normalizedHeight);
    const ratioWidth = normalizedWidth / divisor;
    const ratioHeight = normalizedHeight / divisor;
    if (ratioWidth <= 50 && ratioHeight <= 50) {
        return `${ratioWidth}:${ratioHeight}`;
    }

    return `${decimal(normalizedWidth / normalizedHeight, 2)}:1`;
}

function greatestCommonDivisor(left, right) {
    let a = Math.abs(left);
    let b = Math.abs(right);
    while (b) {
        [a, b] = [b, a % b];
    }
    return a || 1;
}

export function filterMetadataEntries(entries, query) {
    const needle = String(query ?? '')
        .trim()
        .toLocaleLowerCase();
    if (!needle) {
        return [...entries];
    }

    return entries.filter(entry =>
        [entry.label, metadataLabel(entry.label), entry.key, entry.value].some(value =>
            String(value ?? '')
                .toLocaleLowerCase()
                .includes(needle)
        )
    );
}

export function buildPrivacySummary(privacy = {}) {
    const findings = [
        privacy.gps && { label: t('GPS location'), warning: true },
        privacy.serialNumber && { label: t('Device serial'), warning: true },
        privacy.deviceModel && { label: t('Device model'), warning: true },
        privacy.creator && { label: t('Creator information'), warning: false },
        privacy.software && { label: t('Software information'), warning: false },
        privacy.timestamps && { label: t('Timestamps'), warning: false },
    ].filter(Boolean);

    return {
        findings,
        emptyText: findings.length ? '' : t('No obvious location or device identifiers detected.'),
    };
}

export function sanitizeNumberInput(value) {
    const digits = String(value ?? '').replace(/[^\d]/g, '');
    return digits.replace(/^0+(?=\d)/, '');
}

export function pluralize(word, count) {
    return t(word, { count });
}

export function buildDeletePresetConfirmation(name) {
    return t('Delete preset "{name}"?', { name });
}

export function buildStatisticsTitle(version) {
    const normalizedVersion = String(version ?? '').trim();
    return normalizedVersion
        ? t('BulkPixel {version} Statistics', { version: normalizedVersion })
        : t('BulkPixel Statistics');
}

export function escapeHtml(value) {
    return String(value)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

export function buildSummaryDeltaText(deltaBytes, percentChange) {
    const key = deltaBytes >= 0 ? '{size} saved ({percent})' : 'output is {size} larger ({percent})';
    return t(key, { size: formatBytes(Math.abs(deltaBytes)), percent: formatPercent(percentChange) });
}

export function buildResultTone(result) {
    if (!result?.success) {
        return 'failure';
    }

    return (result.deltaBytes ?? 0) >= 0 ? 'positive' : 'negative';
}
