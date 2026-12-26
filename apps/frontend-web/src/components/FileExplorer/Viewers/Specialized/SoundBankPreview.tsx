import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Music2 } from 'lucide-react';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import StatusPane from '../../../common/StatusPane';
import { useFileUrls } from '../Common/ShareContext';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { ClipPlayer } from './audioExtra/ClipPlayer';
import { BankKeyboard } from './BankKeyboard';
import { useFileBytes } from '../Common/useFileLoad';
import { noteName, type Bank, type BankNode, type BankSample } from './audioExtra/bankModel';
import { parseSoundFont } from './audioExtra/soundfont';
import { parseSfz } from './audioExtra/sfz';
import { parseDls } from './audioExtra/dls';
import { readSamplerStrings } from './audioExtra/sampler';
import type { PcmClip } from './audioExtra/pcm';
import styles from './SoundBankPreview.module.css';
import { useReadSignal } from '../Common/useReadSignal';

// Sound banks: SoundFont 2/3, SFZ, DLS, GigaStudio and the closed samplers (Kontakt, Logic EXS).
// A tree of presets / instruments / regions, the sample list, and a player for the sample picked.

interface SoundBankPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Tab = 'tree' | 'samples' | 'info' | 'text';

const BIG = 256 * 1024 * 1024;
const SMALL = 8 * 1024 * 1024;
const SFZ_SAMPLE_LIMIT = 128 * 1024 * 1024;

const extOf = (name: string) => name.toLowerCase().split('.').pop() ?? '';

interface TreeProps {
    nodes: BankNode[];
    selected: number | null;
    onPick: (id: number) => void;
    depth: number;
}

const Tree: React.FC<TreeProps> = ({ nodes, selected, onPick, depth }) => (
    <ul className={styles.tree}>
        {nodes.map((n, i) => (
            <li key={i}>
                {n.children && n.sampleId === undefined ? (
                    <details open={depth > 0 && nodes.length === 1}>
                        <summary className={styles.summary}>
                            <span className={styles.label}>{n.label}</span>
                            {n.meta && <span className={styles.meta}>{n.meta}</span>}
                        </summary>
                        <Tree nodes={n.children} selected={selected} onPick={onPick} depth={depth + 1} />
                    </details>
                ) : (
                    <button
                        type="button"
                        className={`vw-row${n.sampleId !== undefined && n.sampleId === selected ? ' is-active' : ''}`}
                        disabled={n.sampleId === undefined}
                        onClick={() => n.sampleId !== undefined && onPick(n.sampleId)}
                    >
                        <span className="vw-row-name">{n.label}</span>
                        {n.meta && <span className="vw-row-count">{n.meta}</span>}
                    </button>
                )}
            </li>
        ))}
    </ul>
);

const Inner: React.FC<{ fileUuid: string; filename: string; shareToken?: string }> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const ext = extOf(filename);
    const textual = ext === 'sfz';
    const file = useFileBytes(urls.contentUrl(fileUuid), textual ? 4 * 1024 * 1024 : ext === 'nki' || ext === 'nkm' || ext === 'exs' ? SMALL : BIG);
    const head = file.status === 'ready' ? file : null;
    const error = file.status === 'error' ? file.message : null;
    const [tab, setTab] = useState<Tab>('tree');
    const [picked, setPicked] = useState<number | null>(null);
    const [loaded, setLoaded] = useState<{ id: number; clip?: PcmClip; error?: string } | null>(null);

    const readSignal = useReadSignal(fileUuid);
    const loadSibling = useCallback(async (path: string): Promise<Uint8Array | null> => {
        try {
            const r = await fetchHead(urls.relativeAssetUrl(fileUuid, path), SFZ_SAMPLE_LIMIT, { signal: readSignal() });
            return r.bytes;
        } catch {
            return null;
        }
    }, [urls, fileUuid, readSignal]);

    const text = useMemo(() => (head && textual ? new TextDecoder('utf-8').decode(head.bytes) : ''), [head, textual]);
    const parsed = useMemo<{ bank?: Bank; error?: string }>(() => {
        if (!head) return {};
        try {
            if (ext === 'sf2' || ext === 'sf3') return { bank: parseSoundFont(head.bytes) };
            if (ext === 'sfz') return { bank: parseSfz(text, loadSibling) };
            if (ext === 'dls' || ext === 'gig') return { bank: parseDls(head.bytes, ext) };
            return { bank: readSamplerStrings(head.bytes, filename) };
        } catch (e) {
            return { error: e instanceof Error ? e.message : String(e) };
        }
    }, [head, ext, text, loadSibling, filename]);
    const bank = parsed.bank ?? null;

    const sample: BankSample | null = bank && picked !== null ? bank.samples[picked] ?? null : null;
    useEffect(() => {
        if (!sample?.load) return;
        let cancelled = false;
        sample.load().then(
            clip => { if (!cancelled) setLoaded({ id: sample.id, clip }); },
            (e: unknown) => { if (!cancelled) setLoaded({ id: sample.id, error: e instanceof Error ? e.message : String(e) }); },
        );
        return () => { cancelled = true; };
    }, [sample]);
    const current = sample && loaded?.id === sample.id ? loaded : null;

    const tabs: { key: Tab; label: string }[] = [
        { key: 'tree', label: t(`preview.audioExtra.tree.${bank?.treeKind ?? 'presets'}`) },
        ...(bank && bank.samples.length ? [{ key: 'samples' as Tab, label: t('preview.audioExtra.samples') }] : []),
        { key: 'info', label: t('preview.audioExtra.info') },
        ...(textual ? [{ key: 'text' as Tab, label: t('preview.audioExtra.rawText') }] : []),
    ];
    const kv = (rows: [string, string][]) => (
        <div className={`vw-kv ${styles.kv}`}>
            {rows.map(([k, v], i) => (
                <React.Fragment key={i}>
                    <span className="vw-kv-key">{t(`preview.audioExtra.k.${k}`, { defaultValue: k })}</span>
                    <span className="vw-kv-value">{v}</span>
                </React.Fragment>
            ))}
        </div>
    );
    const status = file.status === 'loading' ? <StatusPane tone="loading">{t('preview.audioExtra.loading')}</StatusPane>
        : error || parsed.error ? <StatusPane tone="error">{t('preview.audioExtra.openFailed', { detail: error ?? parsed.error })}</StatusPane> : null;

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Music2 size={15} />
                <span className="vw-bar-title">{filename}</span>
                {bank && <span className="vw-bar-note ui-text-ellipsis">{bank.family.toUpperCase()} · {t('preview.audioExtra.sampleCount', { count: bank.samples.length })}</span>}
                {bank && (
                    <div className="vw-bar-tabs">
                        <ViewModeTabs active={tab} items={tabs} onChange={setTab} />
                    </div>
                )}
            </div>
            {status}
            {bank && (
                <div className={styles.body}>
                    <div className={`vw-scroll ${styles.list}`}>
                        {bank.notes.map(n => <div key={n} className="vw-note">{t(`preview.audioExtra.note.${n}`)}</div>)}
                        {head?.truncated && <div className="vw-note">{t('preview.audioExtra.note.truncated')}</div>}
                        {tab === 'tree' && (bank.tree.length ? <Tree nodes={bank.tree} selected={picked} onPick={setPicked} depth={0} /> : <div className={styles.empty}>{t('preview.audioExtra.empty')}</div>)}
                        {tab === 'samples' && (
                            <table className="vw-table vw-table--numeric">
                                <thead><tr><th>#</th><th>{t('preview.audioExtra.col.name')}</th><th>{t('preview.audioExtra.col.rate')}</th><th>{t('preview.audioExtra.col.frames')}</th><th>{t('preview.audioExtra.col.codec')}</th><th>{t('preview.audioExtra.col.root')}</th></tr></thead>
                                <tbody>
                                    {bank.samples.map(s => (
                                        <tr key={s.id}>
                                            <td>{s.id}</td>
                                            <td>
                                                <button type="button" className={`vw-row${s.id === picked ? ' is-active' : ''}`} onClick={() => setPicked(s.id)}>
                                                    <span className="vw-row-name">{s.name}</span>
                                                </button>
                                            </td>
                                            <td>{s.sampleRate || '-'}</td><td>{s.frames || '-'}</td><td>{s.codec}</td><td>{s.rootKey !== undefined ? noteName(s.rootKey) : '-'}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        )}
                        {tab === 'info' && kv(bank.info)}
                        {tab === 'text' && <pre className={`vw-code ${styles.raw}`}>{text}</pre>}
                    </div>
                    {bank.zones && bank.zones.length > 0 && (
                        <div className={styles.samplePane}>
                            <BankKeyboard bank={bank} />
                        </div>
                    )}
                    {sample && (
                        <div className={styles.samplePane}>
                            <div className={styles.sampleTitle}>{sample.name} <span className={styles.meta}>{sample.codec}{sample.rootKey !== undefined ? ` · ${noteName(sample.rootKey)}` : ''}</span></div>
                            {current?.clip && <ClipPlayer key={sample.id} clip={current.clip} />}
                            {!sample.load && <div className="vw-note">{t('preview.audioExtra.note.notPlayable')}</div>}
                            {sample.load && !current && <div className={styles.meta}>{t('preview.audioExtra.decoding')}</div>}
                            {current?.error && <div className="vw-note">{t('preview.audioExtra.decodeFailed', { detail: current.error })}</div>}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

const SoundBankPreview: React.FC<SoundBankPreviewProps> = (props) => <Inner key={`${props.fileUuid}|${props.shareToken ?? ''}`} {...props} />;

export default SoundBankPreview;
