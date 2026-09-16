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

/**
 * Added / removed / hunk / file header is what the DIFF says, not a state the
 * app is reporting, so the four washes come from the `--diff-*` family through
 * `.vw-diff-line--*` rather than from the status colors. The removed line used
 * to reach for `--danger-soft` directly, which is precisely the borrowing the
 * family was given its own name to end: the two are byte-identical in the dark
 * theme today, so nothing looked wrong, and they part company the moment the
 * app's red moves for a reason that has nothing to do with patches.
 *
 * A context line gets no modifier - it is the plain ink of `.vw-code`, which is
 * `--syntax-plain` rather than `--text-primary` because a listing is the file
 * speaking rather than the application.
 */
const lineClass: Record<DiffKind, string> = {
    meta: 'vw-diff-line vw-diff-line--meta',
    hunk: 'vw-diff-line vw-diff-line--hunk',
    add: 'vw-diff-line vw-diff-line--add',
    del: 'vw-diff-line vw-diff-line--del',
    ctx: 'vw-diff-line',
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
            className="vw-code vw-diff"
            style={{
                height: '100%',
                overflow: 'auto',
                background: 'var(--viewer-canvas)',
            }}
        >
            {lines.map((line, i) => {
                const kind = classifyLine(line);
                const marker = markerFor(kind, line);
                return (
                    <div
                        key={i}
                        className={lineClass[kind]}
                        style={{
                            display: 'grid',
                            gridTemplateColumns: '34px 1fr',
                            borderBottom: '1px solid var(--border-hairline)',
                        }}
                    >
                        <div
                            style={{
                                textAlign: 'center',
                                // The marker gutter is the viewer's own furniture,
                                // not part of the patch: it repeats the +/-/@ the
                                // line already starts with so the text column can
                                // be read straight. So it takes a chrome text token
                                // instead of the line's diff ink, and stays legible
                                // on all four washes in both themes.
                                color: 'var(--text-secondary)',
                                borderRight: '1px solid var(--border-hairline)',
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

