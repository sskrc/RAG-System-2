import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GitFork } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import { sanitizeSvgElement } from '../../../../utils/svgSanitize';
import { useArtifact } from './devArtifact/useArtifact';
import { MAX_GRAPH_PASSAGES, parseTwee, twineToDot } from './twine/parse';
import styles from './TwinePreview.module.css';

// A Twine story in Twee form (.tw .twee): the passages with their tags, word counts and links, the
// story map drawn by Graphviz (start, unreachable passages and missing targets marked), and the text.

interface TwinePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 32 * 1024 * 1024;
const RAW_LIMIT = 2_000_000;

type Mode = 'passages' | 'map' | 'source';

const parse = (bytes: Uint8Array) => parseTwee(new TextDecoder('utf-8').decode(bytes));

const TwinePreview: React.FC<TwinePreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const state = useArtifact(url, MAX_BYTES, parse);
    const [mode, setMode] = useState<Mode>('passages');
    const [selected, setSelected] = useState<string | null>(null);
    const [filter, setFilter] = useState('');
    const [mapError, setMapError] = useState('');
    const hostRef = useRef<HTMLDivElement>(null);

    const doc = state.status === 'ready' ? state.value : null;
    const built = useMemo(() => (doc ? twineToDot(doc) : null), [doc]);

    useEffect(() => {
        if (mode !== 'map' || !built) return;
        let cancelled = false;
        void (async () => {
            setMapError('');
            try {
                const { instance } = await import('@viz-js/viz');
                const viz = await instance();
                if (cancelled) return;
                const svg = sanitizeSvgElement(viz.renderSVGElement(built.dot));
                svg.removeAttribute('width');
                svg.removeAttribute('height');
                svg.style.maxWidth = 'none';
                const w = svg.getAttribute('viewBox')?.split(/\s+/)[2];
                if (w) svg.style.width = `${Math.round(Number(w) * 1.2)}px`;
                hostRef.current?.replaceChildren(svg);
            } catch (e) {
                if (!cancelled) setMapError(e instanceof Error ? e.message : String(e));
            }
        })();
        return () => { cancelled = true; };
    }, [built, mode]);

    const rows = useMemo(() => {
        const needle = filter.trim().toLowerCase();
        return (doc?.passages ?? []).filter(p => !needle || p.name.toLowerCase().includes(needle) || p.tags.some(g => g.toLowerCase().includes(needle)));
    }, [doc, filter]);
    const open = useCallback((name: string) => setSelected(name), []);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{t(`preview.smallFormats.twine.err.${state.code}`, { defaultValue: state.detail ?? state.code })}</StatusPane>;
    if (!doc || !built) return null;

    const passage = doc.passages.find(p => p.name === selected) ?? null;
    const storyCount = doc.passages.filter(p => !p.special).length;
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <GitFork size={16} />
                <span className="vw-bar-title">{doc.title || filename}</span>
                <span className="vw-bar-note">
                    {t('preview.smallFormats.twine.summary', { passages: storyCount, links: doc.passages.reduce((n, p) => n + p.links.length, 0) })}
                    {doc.format ? ` · ${doc.format}` : ''}
                </span>
                <div className="vw-bar-actions">
                    <ViewModeTabs
                        active={mode}
                        onChange={setMode}
                        items={[
                            { key: 'passages', label: t('preview.smallFormats.twine.tabs.passages') },
                            { key: 'map', label: t('preview.smallFormats.twine.tabs.map') },
                            { key: 'source', label: t('preview.smallFormats.source') },
                        ]}
                    />
                </div>
            </div>
            {state.truncated && <div className="vw-note vw-note--ruled">{t('preview.smallFormats.truncated')}</div>}
            {(doc.broken.length > 0 || doc.unreachable.size > 0) && (
                <div className="vw-note vw-note--ruled">
                    {t('preview.smallFormats.twine.problems', { broken: doc.broken.length, unreachable: doc.unreachable.size, start: doc.start })}
                </div>
            )}
            {mode === 'passages' && (
                <div className={styles.split}>
                    <div className={styles.list}>
                        <div className="vw-note vw-note--ruled">
                            <input type="search" className="vw-field" value={filter} onChange={e => setFilter(e.target.value)} placeholder={t('preview.smallFormats.twine.filter')} aria-label={t('preview.smallFormats.twine.filter')} />
                        </div>
                        <table className="vw-table vw-table--numeric">
                            <thead><tr>
                                <th>{t('preview.smallFormats.twine.col.name')}</th>
                                <th>{t('preview.smallFormats.twine.col.tags')}</th>
                                <th>{t('preview.smallFormats.twine.col.words')}</th>
                                <th>{t('preview.smallFormats.twine.col.out')}</th>
                                <th>{t('preview.smallFormats.twine.col.in')}</th>
                            </tr></thead>
                            <tbody>
                                {rows.slice(0, 3000).map(p => (
                                    <tr key={p.name}>
                                        <td className={styles.name}>
                                            <button type="button" className={`vw-row${p.name === selected ? ' is-active' : ''}`} aria-pressed={p.name === selected} onClick={() => open(p.name)}>
                                                <span className="vw-row-name">{p.name}</span>
                                            </button>
                                        </td>
                                        <td className={styles.tags}>{p.tags.join(' ')}</td>
                                        <td>{p.special ? '' : p.words}</td>
                                        <td>{p.special ? '' : p.links.length}</td>
                                        <td>{p.special ? '' : doc.inbound.get(p.name) ?? 0}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <div className={styles.detail}>
                        {passage ? (
                            <>
                                <div className={styles.detailTitle}>{passage.name}</div>
                                {passage.links.length > 0 && (
                                    <div className="vw-note vw-note--ruled">
                                        {passage.links.map(l => (
                                            <button key={l} type="button" className={`ui-plain-button ${styles.link} ${doc.passages.some(p => p.name === l) ? '' : styles.missing}`} onClick={() => open(l)} disabled={!doc.passages.some(p => p.name === l)}>
                                                {l}
                                            </button>
                                        ))}
                                    </div>
                                )}
                                <pre className={`vw-code ${styles.text}`}>{passage.text}</pre>
                            </>
                        ) : <StatusPane tone="info">{t('preview.smallFormats.twine.pick')}</StatusPane>}
                    </div>
                </div>
            )}
            {mode === 'map' && (
                <div className={`vw-scroll ${styles.map}`}>
                    {storyCount > MAX_GRAPH_PASSAGES && <div className="vw-note">{t('preview.smallFormats.twine.mapCapped', { n: MAX_GRAPH_PASSAGES, total: storyCount })}</div>}
                    {mapError && <StatusPane tone="error">{mapError}</StatusPane>}
                    <div ref={hostRef} />
                </div>
            )}
            {mode === 'source' && <pre className={`vw-code ${styles.source}`}>{doc.raw.length > RAW_LIMIT ? `${doc.raw.slice(0, RAW_LIMIT)}\n…` : doc.raw}</pre>}
        </div>
    );
};

export default TwinePreview;
