import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Clapperboard } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import { useArtifact } from './devArtifact/useArtifact';
import { parseScript, type ScriptElement } from './script/parse';
import styles from './ScriptPreview.module.css';

// Screenplays (.fountain .fdx .celtx) set in the usual layout: scene headings, action, character
// names, dialogue, parentheticals, transitions; a table of who speaks how often; the scene list.

interface ScriptPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 64 * 1024 * 1024;
const STEP = 1500;
const RAW_LIMIT = 2_000_000;

type Mode = 'layout' | 'characters' | 'scenes' | 'source';

/** `**bold**`, `*italic*` and `_underline_` of Fountain, drawn as what they mean. */
function inline(text: string): React.ReactNode[] {
    const out: React.ReactNode[] = [];
    const re = /\*\*([^*]+)\*\*|\*([^*]+)\*|_([^_]+)_/g;
    let last = 0;
    let key = 0;
    for (const m of text.matchAll(re)) {
        if (m.index > last) out.push(text.slice(last, m.index));
        if (m[1] !== undefined) out.push(<strong key={key++}>{m[1]}</strong>);
        else if (m[2] !== undefined) out.push(<em key={key++}>{m[2]}</em>);
        else out.push(<u key={key++}>{m[3]}</u>);
        last = m.index + m[0].length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
}

const LINE_CLASS: Partial<Record<ScriptElement['type'], string>> = {
    action: styles.action, character: styles.character, dialogue: styles.dialogue, parenthetical: styles.parenthetical,
    transition: styles.transition, centered: styles.centered, shot: styles.shot,
};

const Line: React.FC<{ el: ScriptElement }> = ({ el }) => {
    switch (el.type) {
        case 'pagebreak': return <hr className={styles.pageBreak} />;
        case 'scene': return <h3 className={styles.scene}>{el.scene && <span className={styles.sceneNo}>{el.scene}</span>}{inline(el.text)}</h3>;
        case 'section': return <h4 className={styles.section}>{el.text}</h4>;
        case 'synopsis': return <p className={styles.synopsis}>{el.text}</p>;
        default: return <p className={`${styles.line} ${LINE_CLASS[el.type] ?? ''}`}>{inline(el.text)}</p>;
    }
};

const ScriptPreview: React.FC<ScriptPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const parse = useCallback((bytes: Uint8Array) => parseScript(bytes, filename), [filename]);
    const state = useArtifact(url, MAX_BYTES, parse);
    const [mode, setMode] = useState<Mode>('layout');
    const [shown, setShown] = useState(STEP);

    const doc = state.status === 'ready' ? state.value : null;
    const scenes = useMemo(() => doc?.elements.filter(e => e.type === 'scene') ?? [], [doc]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{t(`preview.smallFormats.script.err.${state.code}`, { defaultValue: state.detail ?? state.code })}</StatusPane>;
    if (!doc) return null;

    const maxBlocks = doc.characters[0]?.blocks ?? 1;
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Clapperboard size={16} />
                <span className="vw-bar-title">{doc.title || filename}</span>
                <span className="vw-bar-note">{t('preview.smallFormats.script.summary', { scenes: doc.scenes, characters: doc.characters.length, pages: doc.pages })}</span>
                <div className="vw-bar-actions">
                    <ViewModeTabs
                        active={mode}
                        onChange={setMode}
                        items={[
                            { key: 'layout', label: t('preview.smallFormats.script.tabs.layout') },
                            { key: 'characters', label: t('preview.smallFormats.script.tabs.characters') },
                            { key: 'scenes', label: t('preview.smallFormats.script.tabs.scenes') },
                            { key: 'source', label: t('preview.smallFormats.source') },
                        ]}
                    />
                </div>
            </div>
            {state.truncated && <div className="vw-note vw-note--ruled">{t('preview.smallFormats.truncated')}</div>}
            {mode === 'layout' && (
                <div className={`vw-scroll ${styles.page}`}>
                    <article className={styles.paper}>
                        {doc.meta.length > 0 && (
                            <div className={styles.titlePage}>
                                {doc.meta.map(([k, v], i) => <p key={i} className={styles.titleLine}><span className={styles.titleKey}>{k}</span>{v}</p>)}
                            </div>
                        )}
                        {doc.elements.slice(0, shown).map((el, i) => <Line key={i} el={el} />)}
                        {doc.elements.length > shown && (
                            <button type="button" className={`ui-plain-button vw-syn-comment ${styles.more}`} onClick={() => setShown(s => s + STEP * 4)}>
                                {t('preview.smallFormats.more', { n: (doc.elements.length - shown).toLocaleString() })}
                            </button>
                        )}
                    </article>
                </div>
            )}
            {mode === 'characters' && (
                <div className="vw-scroll">
                    <table className="vw-table vw-table--numeric">
                        <thead><tr>
                            <th>{t('preview.smallFormats.script.col.name')}</th>
                            <th>{t('preview.smallFormats.script.col.blocks')}</th>
                            <th />
                            <th>{t('preview.smallFormats.script.col.words')}</th>
                        </tr></thead>
                        <tbody>
                            {doc.characters.map(c => (
                                <tr key={c.name}>
                                    <td>{c.name}</td>
                                    <td>{c.blocks}</td>
                                    <td className={styles.meterCell}><span className={styles.meter}><span className={styles.meterFill} style={{ width: `${(c.blocks / maxBlocks) * 100}%` }} /></span></td>
                                    <td>{c.words.toLocaleString()}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            {mode === 'scenes' && (
                <div className="vw-scroll">
                    <table className="vw-table">
                        <thead><tr><th>#</th><th>{t('preview.smallFormats.script.col.scene')}</th></tr></thead>
                        <tbody>
                            {scenes.map((s, i) => <tr key={i}><td>{s.scene ?? i + 1}</td><td>{s.text}</td></tr>)}
                        </tbody>
                    </table>
                </div>
            )}
            {mode === 'source' && <pre className={`vw-code ${styles.source}`}>{doc.raw.length > RAW_LIMIT ? `${doc.raw.slice(0, RAW_LIMIT)}\n…` : doc.raw}</pre>}
        </div>
    );
};

export default ScriptPreview;
