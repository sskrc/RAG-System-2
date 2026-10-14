import React from 'react';
import { FileImage, FileText, Hash, Layers } from 'lucide-react';
import type { AiIndexUnit } from './aiIndexTypes';
import styles from './aiIndexUtils.module.css';

const UNIT_TONES: Record<string, string> = {
    metadata: styles.toneMetadata,
    image_caption: styles.toneImageCaption,
    image_ocr: styles.toneImageOcr,
    text_chunk: styles.toneTextChunk,
};

/** The class that gives a unit's card its tone (`--unit-border`, `--unit-soft`, `--unit-ink`). */
export function unitToneClass(unitType: string): string {
    return UNIT_TONES[unitType] || styles.toneDefault;
}

/** A stored field's value: monospace, wrapping, as stored. */
export const fieldMonoClass = styles.fieldMono;

/** At most three lines, the rest cut with an ellipsis. */
export const lineClamp3Class = styles.lineClamp3;

export function normalizeValue(value: unknown): string {
    if (value === null || value === undefined) return '—';
    if (typeof value === 'string') return value.trim() || '—';
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (Array.isArray(value)) {
        if (value.length === 0) return '—';
        return value.map((item) => normalizeValue(item)).join(', ');
    }
    try {
        return JSON.stringify(value, null, 2);
    } catch {
        return String(value);
    }
}

export function getUnitPrimaryText(unit: AiIndexUnit): string {
    return normalizeValue(
        unit.caption_text
            ?? unit.ocr_text
            ?? unit.summary
            ?? unit.display_text
            ?? unit.source_text
            ?? unit.search_text
            ?? '',
    );
}

export function firstLines(value: unknown, lineCount = 3): string {
    const text = normalizeValue(value);
    if (text === '—') return '—';
    const lines = text.split(/\r?\n/).slice(0, Math.max(1, lineCount));
    const preview = lines.join('\n');
    return preview.trim() ? preview : '—';
}

export function truncateValue(value: string, limit: number): string {
    if (value.length <= limit) return value;
    return `${value.slice(0, limit)}\n...[truncated]`;
}

export function countEntries(
    items: AiIndexUnit[],
    selector: (item: AiIndexUnit) => string | undefined | null,
) {
    const counter: Record<string, number> = {};
    for (const item of items) {
        const key = String(selector(item) || '').trim();
        if (!key) continue;
        counter[key] = (counter[key] || 0) + 1;
    }
    return counter;
}

export function sortCountEntries(counter: Record<string, number>): Array<[string, number]> {
    return Object.entries(counter).sort((a, b) => {
        if (b[1] !== a[1]) return b[1] - a[1];
        return a[0].localeCompare(b[0], 'ja');
    });
}

export function getUnitIcon(unitType: string, size = 14): React.ReactNode {
    switch (unitType) {
        case 'metadata':
            return React.createElement(Hash, { size });
        case 'image_caption':
        case 'image_ocr':
            return React.createElement(FileImage, { size });
        case 'text_chunk':
            return React.createElement(FileText, { size });
        default:
            return React.createElement(Layers, { size });
    }
}
