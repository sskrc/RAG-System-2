import React, { useMemo } from 'react';

interface DiffPreviewProps {
    value: string;
}

type DiffKind = 'meta' | 'hunk' | 'add' | 'del' | 'ctx';

const classifyLine = (line: string): DiffKind => {
    if (line.startsWith('@@')) return 'hunk';
    if (line.startsWith('diff ') || line.startsWith('index ')) return 'meta';
    if (line.startsWith('---') || line.startsWith('+++')) return 'meta';
    if (line.startsWith('+')) return 'add';
    if (line.startsWith('-')) return 'del';
    return 'ctx';
};

const styles: Record<DiffKind, React.CSSProperties> = {
    meta: { background: 'rgba(99, 102, 241, 0.12)', color: '#c7d2fe' },
    hunk: { background: 'rgba(56, 189, 248, 0.12)', color: '#bae6fd' },
    add: { background: 'rgba(74, 222, 128, 0.14)', color: '#bbf7d0' },
    del: { background: 'rgba(248, 113, 113, 0.14)', color: '#fecaca' },
    ctx: { background: 'transparent', color: '#d1d5db' },
};

const markerFor = (kind: DiffKind, line: string): string => {
    if (kind === 'add') return '+';
    if (kind === 'del') return '-';
    if (kind === 'hunk') return '@';
    if (kind === 'meta' && line.startsWith('+++')) return '+';
    if (kind === 'meta' && line.startsWith('---')) return '-';
    return ' ';
};

const DiffPreview: React.FC<DiffPreviewProps> = ({ value }) => {
    const lines = useMemo(() => value.split(/\r?\n/), [value]);

    return (
        <div
            style={{
                height: '100%',
                overflow: 'auto',
                background: '#111827',
                fontFamily: 'var(--font-mono)',
                fontSize: 'var(--text-3)',
                lineHeight: 'var(--leading-normal)',
            }}
        >
            {lines.map((line, i) => {
                const kind = classifyLine(line);
                const marker = markerFor(kind, line);
                return (
                    <div
                        key={i}
                        style={{
                            display: 'grid',
                            gridTemplateColumns: '34px 1fr',
                            borderBottom: '1px solid rgba(255,255,255,0.03)',
                            ...styles[kind],
                        }}
                    >
                        <div
                            style={{
                                textAlign: 'center',
                                color: 'rgba(255,255,255,0.6)',
                                borderRight: '1px solid rgba(255,255,255,0.06)',
                                userSelect: 'none',
                                padding: 'var(--space-1) 0',
                            }}
                        >
                            {marker}
                        </div>
                        <pre
                            style={{
                                margin: 0,
                                padding: 'var(--space-1) var(--space-4)',
                                whiteSpace: 'pre-wrap',
                                wordBreak: 'break-word',
                            }}
                        >
                            {line || ' '}
                        </pre>
                    </div>
                );
            })}
        </div>
    );
};

export default DiffPreview;

