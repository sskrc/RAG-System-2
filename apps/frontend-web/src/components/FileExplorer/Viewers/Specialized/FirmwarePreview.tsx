import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Cpu } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import { formatSize } from '../../../../utils/fileUtils';
import HexDump from './embedded/HexDump';
import { hex0x } from './embedded/format';
import { useParsedHead } from '../Common/useFileLoad';
import { parseMemoryImage, type MemImage } from './embedded/memoryImage';
import styles from './FirmwarePreview.module.css';

// Firmware images (Intel HEX, S-record, TI-TXT, UF2): the address ranges the
// image fills, the failing checksums, and a memory dump of the bytes.

interface FirmwarePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_SOURCE_CHARS = 1_000_000;

type Tab = 'summary' | 'dump' | 'blocks' | 'source';

const FirmwarePreview: React.FC<FirmwarePreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const parse = useCallback((bytes: Uint8Array, truncated: boolean) => parseMemoryImage(bytes, filename, truncated), [filename]);
    const state = useParsedHead<MemImage>(url, MAX_BYTES, parse);
    const [tab, setTab] = useState<Tab>('summary');
    const [jump, setJump] = useState<{ addr: number; nonce: number } | null>(null);

    const image = state.status === 'ready' ? state.value : null;
    const widest = useMemo(() => Math.max(1, ...(image?.segments.map(s => s.data.length) ?? [1])), [image]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{t(`preview.embedded.err.${state.code}`, { defaultValue: state.detail ?? state.code })}</StatusPane>;
    if (!image) return null;

    const items: { key: Tab; label: string }[] = [
        { key: 'summary', label: t('preview.embedded.tab.summary') },
        { key: 'dump', label: t('preview.embedded.tab.dump') },
        ...(image.blocks ? [{ key: 'blocks' as const, label: `${t('preview.embedded.tab.blocks')} (${image.records})` }] : []),
        ...(image.text !== undefined ? [{ key: 'source' as const, label: t('preview.embedded.tab.source') }] : []),
    ];
    const open = (addr: number) => { setJump(j => ({ addr, nonce: (j?.nonce ?? 0) + 1 })); setTab('dump'); };

    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <Cpu size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t(`preview.embedded.format.${image.format}`)}</span>
                <ViewModeTabs<Tab> active={tab} items={items} onChange={setTab} />
            </div>
            {tab === 'summary' && (
                <div className={`vw-scroll ${styles.scroll}`}>
                    <div className={`vw-kv ${styles.summary}`}>
                        <span className="vw-kv-key">{t('preview.embedded.k.dataBytes')}</span>
                        <span className="vw-kv-value">{formatSize(image.totalBytes)} ({image.totalBytes})</span>
                        <span className="vw-kv-key">{t('preview.embedded.k.ranges')}</span>
                        <span className="vw-kv-value">{image.segments.length}</span>
                        <span className="vw-kv-key">{t('preview.embedded.k.records')}</span>
                        <span className="vw-kv-value">{image.records}</span>
                        <span className="vw-kv-key">{t('preview.embedded.k.checksum')}</span>
                        <span className="vw-kv-value">{image.bad === 0 ? t('preview.embedded.checksumOk') : t('preview.embedded.checksumBad', { count: image.bad })}</span>
                        {image.info.map(([k, v]) => (
                            <React.Fragment key={k}>
                                <span className="vw-kv-key">{t(`preview.embedded.k.${k}`)}</span>
                                <span className="vw-kv-value">{v === 'yes' || v === 'no' ? t(`preview.embedded.${v}`) : v}</span>
                            </React.Fragment>
                        ))}
                    </div>
                    {image.notes.map(n => <div key={n} className="vw-note vw-note--ruled">{t(`preview.embedded.note.${n}`)}</div>)}
                    {image.segments.length > 0 && (
                        <table className="vw-table vw-table--numeric">
                            <thead>
                                <tr>
                                    <th>{t('preview.embedded.col.start')}</th>
                                    <th>{t('preview.embedded.col.end')}</th>
                                    <th>{t('preview.embedded.col.size')}</th>
                                    <th>{t('preview.embedded.col.share')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {image.segments.slice(0, 2000).map(s => (
                                    <tr key={s.start}>
                                        <td className={styles.mono}>
                                            <button type="button" className="ui-plain-button" onClick={() => open(s.start)} title={t('preview.embedded.openInDump')}>
                                                {hex0x(s.start, 8)}
                                            </button>
                                        </td>
                                        <td className={styles.mono}>{hex0x(s.start + s.data.length - 1, 8)}</td>
                                        <td>{formatSize(s.data.length)}</td>
                                        <td className={styles.barCell}>
                                            <span className={styles.bar} style={{ width: `${Math.max(1, (s.data.length / widest) * 100)}%` }} />
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>
            )}
            {tab === 'dump' && <HexDump segments={image.segments} jump={jump} />}
            {tab === 'blocks' && image.blocks && (
                <div className={`vw-scroll ${styles.scroll}`}>
                    <table className="vw-table vw-table--numeric">
                        <thead>
                            <tr>
                                <th>#</th>
                                <th>{t('preview.embedded.col.address')}</th>
                                <th>{t('preview.embedded.col.size')}</th>
                                <th>{t('preview.embedded.col.flags')}</th>
                                <th>{t('preview.embedded.k.family')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {image.blocks.map(b => (
                                <tr key={b.no} className="ui-state-row">
                                    <td>{b.no}</td>
                                    <td className={styles.mono}>{hex0x(b.addr, 8)}</td>
                                    <td>{b.size}</td>
                                    <td className={styles.mono}>{hex0x(b.flags, 4)}</td>
                                    <td>{b.family}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {image.records > image.blocks.length && <div className="vw-note">{t('preview.embedded.rowsShown', { shown: image.blocks.length, total: image.records })}</div>}
                </div>
            )}
            {tab === 'source' && image.text !== undefined && (
                <pre className={`vw-code ${styles.source}`}>{image.text.length > MAX_SOURCE_CHARS ? image.text.slice(0, MAX_SOURCE_CHARS) : image.text}</pre>
            )}
        </div>
    );
};

export default FirmwarePreview;
