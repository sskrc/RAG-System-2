import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CircuitBoard } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import FuseMap from './embedded/FuseMap';
import HexDump from './embedded/HexDump';
import { parseFpga, type FpgaDoc } from './embedded/fpga';
import { useParsedHead } from '../Common/useFileLoad';
import styles from './FpgaPreview.module.css';

// FPGA / CPLD files: the header of a bitstream (.bit, .sof, .pof, .rbf) with a
// dump of the configuration, a JEDEC file's fuse bitmap, and the commands of a
// JTAG script (.svf, .xsvf).

interface FpgaPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 32 * 1024 * 1024;
const MAX_SOURCE_CHARS = 1_000_000;

type Tab = 'summary' | 'dump' | 'fuses' | 'commands' | 'source';

const FpgaPreview: React.FC<FpgaPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const parse = useCallback((bytes: Uint8Array, truncated: boolean) => parseFpga(bytes, filename, truncated), [filename]);
    const state = useParsedHead<FpgaDoc>(url, MAX_BYTES, parse);
    const [tab, setTab] = useState<Tab>('summary');

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{t(`preview.embedded.err.${state.code}`, { defaultValue: state.detail ?? state.code })}</StatusPane>;
    const doc = state.value;

    const items: { key: Tab; label: string }[] = [
        { key: 'summary', label: t('preview.embedded.tab.summary') },
        ...(doc.fuses ? [{ key: 'fuses' as const, label: t('preview.embedded.tab.fuses') }] : []),
        ...(doc.segments?.length ? [{ key: 'dump' as const, label: t('preview.embedded.tab.dump') }] : []),
        ...(doc.commands ? [{ key: 'commands' as const, label: `${t('preview.embedded.tab.commands')} (${doc.commands.total})` }] : []),
        ...(doc.text !== undefined ? [{ key: 'source' as const, label: t('preview.embedded.tab.source') }] : []),
    ];

    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <CircuitBoard size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t(`preview.embedded.format.${doc.format}`)}</span>
                {items.length > 1 && <ViewModeTabs<Tab> active={tab} items={items} onChange={setTab} />}
            </div>
            {tab === 'summary' && (
                <div className={`vw-scroll ${styles.scroll}`}>
                    <div className={`vw-kv ${styles.summary}`}>
                        {doc.info.map(([k, v], i) => (
                            <React.Fragment key={i}>
                                <span className="vw-kv-key">{t(`preview.embedded.k.${k}`, { defaultValue: k })}</span>
                                <span className="vw-kv-value">{v}</span>
                            </React.Fragment>
                        ))}
                    </div>
                    {doc.notes.map(n => <div key={n} className="vw-note vw-note--ruled">{t(`preview.embedded.note.${n}`)}</div>)}
                    {state.truncated && !doc.notes.includes('headOnly') && <div className="vw-note vw-note--ruled">{t('preview.embedded.note.headOnly')}</div>}
                    {doc.strings && doc.strings.length > 0 && (
                        <>
                            <div className="vw-section">{t('preview.embedded.strings')}</div>
                            <pre className={`vw-code ${styles.strings}`}>{doc.strings.join('\n')}</pre>
                        </>
                    )}
                    {doc.commands && (
                        <table className="vw-table vw-table--numeric">
                            <thead>
                                <tr><th>{t('preview.embedded.col.command')}</th><th>{t('preview.embedded.col.count')}</th></tr>
                            </thead>
                            <tbody>
                                {doc.commands.counts.map(([name, n]) => (
                                    <tr key={name}><td className={styles.mono}>{name}</td><td>{n}</td></tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>
            )}
            {tab === 'dump' && doc.segments && <HexDump segments={doc.segments} />}
            {tab === 'fuses' && doc.fuses && <FuseMap fuses={doc.fuses} />}
            {tab === 'commands' && doc.commands && (
                <div className={`vw-scroll ${styles.scroll}`}>
                    <table className="vw-table vw-table--numeric">
                        <thead>
                            <tr><th>#</th><th>{t('preview.embedded.col.command')}</th><th>{t('preview.embedded.col.detail')}</th></tr>
                        </thead>
                        <tbody>
                            {doc.commands.list.map(c => (
                                <tr key={c.n} className="ui-state-row">
                                    <td>{c.n}</td>
                                    <td className={styles.mono}>{c.name}</td>
                                    <td className={styles.detail}>{c.text}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {doc.commands.total > doc.commands.list.length && (
                        <div className="vw-note">{t('preview.embedded.rowsShown', { shown: doc.commands.list.length, total: doc.commands.total })}</div>
                    )}
                </div>
            )}
            {tab === 'source' && doc.text !== undefined && (
                <pre className={`vw-code ${styles.source}`}>{doc.text.length > MAX_SOURCE_CHARS ? doc.text.slice(0, MAX_SOURCE_CHARS) : doc.text}</pre>
            )}
        </div>
    );
};

export default FpgaPreview;
