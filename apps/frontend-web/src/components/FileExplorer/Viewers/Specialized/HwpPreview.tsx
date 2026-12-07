import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FileText } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { useFileUrls } from '../Common/ShareContext';
import { TooLargeError, loadBytes } from './sciDoc/load';
import { MAX_HWP_BYTES, type HwpResult } from './sciDoc/hwpDoc';
import styles from './HwpPreview.module.css';

// Old Hangul documents (.hwp, the OLE2 container of Hangul 5.x): the text and tables, read with hwp.js's parser.
// Layout, fonts, figures and drawing objects are not reproduced.

interface HwpPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

type Loaded = { key: string; result: HwpResult | null; error: 'tooLarge' | 'format' | null };

const HwpPreview: React.FC<HwpPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const contentUrl = urls.contentUrl(fileUuid);
    const key = `${contentUrl}|${filename}`;
    const [loaded, setLoaded] = useState<Loaded | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        (async () => {
            try {
                const bytes = await loadBytes(contentUrl, MAX_HWP_BYTES, controller.signal);
                const { readHwp } = await import('./sciDoc/hwpDoc');
                const result = readHwp(bytes);
                if (!controller.signal.aborted) setLoaded({ key, result, error: null });
            } catch (e) {
                if (!controller.signal.aborted) setLoaded({ key, result: null, error: e instanceof TooLargeError ? 'tooLarge' : 'format' });
            }
        })();
        return () => controller.abort();
    }, [contentUrl, key]);

    const current = loaded?.key === key ? loaded : null;
    if (!current) return <StatusPane tone="loading">{t('preview.sciDoc.reading')}</StatusPane>;
    if (!current.result) return <StatusPane tone="error">{t(`preview.sciDoc.hwp.${current.error}`, { mb: MAX_HWP_BYTES / 1048576 })}</StatusPane>;
    const { result } = current;

    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <FileText size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t('preview.sciDoc.hwp.version', { version: result.version })}</span>
            </div>
            {result.figures > 0 && <div className="vw-notice-bar"><span>{t('preview.sciDoc.hwp.figures', { n: result.figures })}</span></div>}
            <div className={`vw-scroll ${styles.scroll}`}>
                <div className={styles.page} data-theme="light">
                    {result.blocks.length === 0 && <p className={styles.para}>{t('preview.sciDoc.hwp.empty')}</p>}
                    {result.blocks.map((b, i) => b.kind === 'text' ? (
                        <p key={i} className={styles.para}>{b.text}</p>
                    ) : (
                        <div key={i} className={styles.tableWrap}>
                            <table className={styles.table}>
                                <tbody>
                                    {b.table.rows.map((row, r) => (
                                        <tr key={r}>
                                            {row.map((cell, c) => (
                                                <td key={c} className={styles.cell} colSpan={cell.colSpan} rowSpan={cell.rowSpan}>
                                                    {cell.text.map((line, l) => <p key={l} className={styles.cellLine}>{line}</p>)}
                                                </td>
                                            ))}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
};

export default HwpPreview;
