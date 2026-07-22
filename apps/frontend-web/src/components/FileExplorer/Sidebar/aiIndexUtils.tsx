import React from 'react';
import { FileImage, FileText, Hash, Layers } from 'lucide-react';
import type { AiIndexUnit } from './aiIndexTypes';

export type UnitTheme = {
    border: string;
    background: string;
    color: string;
    accent: string;
};

export const DEFAULT_THEME: UnitTheme = {
    border: 'rgba(148, 163, 184, 0.25)',
    background: 'rgba(148, 163, 184, 0.08)',
    color: '#cbd5e1',
    accent: '#94a3b8',
};

export const UNIT_THEMES: Record<string, UnitTheme> = {
    metadata: {
        border: 'rgba(59, 130, 246, 0.28)',
        background: 'rgba(59, 130, 246, 0.08)',
        color: '#93c5fd',
        accent: '#60a5fa',
    },
    image_caption: {
        border: 'rgba(168, 85, 247, 0.28)',
        background: 'rgba(168, 85, 247, 0.08)',
        color: '#d8b4fe',
        accent: '#a855f7',
    },
    image_ocr: {
        border: 'rgba(245, 158, 11, 0.28)',
        background: 'rgba(245, 158, 11, 0.08)',
        color: '#fcd34d',
        accent: '#f59e0b',
    },
    text_chunk: {
        border: 'rgba(16, 185, 129, 0.28)',
        background: 'rgba(16, 185, 129, 0.08)',
        color: '#6ee7b7',
        accent: '#10b981',
    },
};

export const FIELD_MONO_STYLE: React.CSSProperties = {
    whiteSpace: 'pre-wrap',
    fontFamily: '"JetBrains Mono", "SFMono-Regular", Consolas, monospace',
    fontSize: '11px',
    lineHeight: 1.5,
    color: 'var(--text-primary)',
};

export const LINE_CLAMP_3_STYLE: React.CSSProperties = {
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 3,
    overflow: 'hidden',
};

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

export function getUnitTheme(unitType: string): UnitTheme {
    return UNIT_THEMES[unitType] || DEFAULT_THEME;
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
