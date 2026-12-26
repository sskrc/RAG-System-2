import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Network } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { formatSize } from '../../../../utils/fileUtils';
import { b64encode, fmtDate, hex } from './secureData/doc';
import type { Body, Capture, CaptureEntry, Header } from './capture/model';
import styles from './CapturePreview.module.css';

// HTTP captures: Fiddler .saz, Charles .chls/.chlsj and WARC archives as one
// list of exchanges with the headers and body of the selected one. A body is
// shown as text or, for a raster image, as an image; HTML is only ever shown
// as source and nothing in a capture is run.

interface CapturePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 64 * 1024 * 1024;
const ROW_CAP = 2000;
const TEXT_CAP = 200_000;
const IMAGE_CAP = 4 * 1024 * 1024;
const RASTER = /^image\/(png|jpe?g|gif|webp|bmp|avif|x-icon|vnd\.microsoft\.icon)$/;

type Tab = 'headers' | 'request' | 'response';

const loadCapture = async (filename: string, bytes: Uint8Array): Promise<Capture> => {
    const lower = filename.toLowerCase();
    if (lower.endsWith('.saz')) return (await import('./capture/saz')).parseSaz(bytes);
    if (lower.endsWith('.warc') || lower.endsWith('.warc.gz')) return (await import('./capture/warc')).parseWarc(bytes, lower.endsWith('.gz'));
    return (await import('./capture/charles')).parseCharles(bytes);
};

const isTextual = (mime: string): boolean =>
    mime === '' || mime.startsWith('text/') || /json|xml|javascript|ecmascript|x-www-form-urlencoded|yaml|svg|html/.test(mime);

const statusClass = (status: number): string =>
    status >= 500 ? styles.s5 : status >= 400 ? styles.s4 : status >= 300 ? styles.s3 : status >= 200 ? styles.s2 : '';

const HeaderList: React.FC<{ title: string; line: string; headers: Header[] }> = ({ title, line, headers }) => (
    headers.length === 0 && !line ? null : (
        <div className={styles.block}>
            <div className="vw-card-label">{title}</div>
            {line && <div className={`vw-code ${styles.line}`}>{line}</div>}
            <div className={`vw-kv vw-code ${styles.headerGrid}`}>
                {headers.map(([k, v], i) => (
                    <React.Fragment key={i}>
                        <span className="vw-syn-key">{k}</span>
                        <span className={styles.headerValue}>{v}</span>
                    </React.Fragment>
                ))}
            </div>
        </div>
    )
);

const BodyView: React.FC<{ body: Body | null; mime: string }> = ({ body, mime }) => {
    const { t } = useTranslation();
    const isImage = body !== null && RASTER.test(mime) && body.bytes.length <= IMAGE_CAP && !body.undecoded;
    // A data URL, so that nothing has to be revoked when the selection moves on.
    const imageUrl = useMemo(
        () => (isImage && body ? `data:${mime};base64,${b64encode(body.bytes)}` : null),
        [body, isImage, mime],
    );
    const text = useMemo(() => {
        if (!body || isImage || body.undecoded || !isTextual(mime)) return null;
        const slice = body.bytes.subarray(0, TEXT_CAP);
        let s = new TextDecoder('utf-8', { fatal: false }).decode(slice);
        if (/json/.test(mime)) {
            try { s = JSON.stringify(JSON.parse(s), null, 2); } catch { /* shown as sent */ }
        }
        return s;
    }, [body, isImage, mime]);
    if (!body) return <StatusPane tone="info" filled={false} padded>{t('preview.secureData.noBody')}</StatusPane>;
    return (
        <div className={styles.block}>
            <div className="vw-card-label">{mime || '-'} · {formatSize(body.bytes.length)}</div>
            {body.undecoded && <div className={styles.note}>{t('preview.secureData.undecoded', { encoding: body.undecoded })}</div>}
            {isImage && imageUrl && <img className={styles.image} src={imageUrl} alt="" />}
            {text !== null && <pre className={`vw-code ${styles.body}`}>{text}{body.bytes.length > TEXT_CAP ? '\n…' : ''}</pre>}
            {!isImage && text === null && (
                <pre className={`vw-code ${styles.body}`}>{hex(body.bytes.subarray(0, 256), ' ')}{body.bytes.length > 256 ? ' …' : ''}</pre>
            )}
        </div>
    );
};

const Detail: React.FC<{ entry: CaptureEntry }> = ({ entry }) => {
    const { t } = useTranslation();
    const [tab, setTab] = useState<Tab>('headers');
    const reqBody = useMemo(() => entry.reqBody(), [entry]);
    const resBody = useMemo(() => entry.resBody(), [entry]);
    const reqMime = entry.reqHeaders.find(([k]) => k.toLowerCase() === 'content-type')?.[1].split(';')[0].trim().toLowerCase() ?? '';
    return (
        <div className={styles.detail}>
            <div className={styles.detailBar}>
                <span className={`ui-text-ellipsis ${styles.url}`} title={entry.url}>{entry.url}</span>
                <ViewModeTabs
                    active={tab}
                    onChange={setTab}
                    items={[
                        { key: 'headers', label: t('preview.secureData.tabHeaders') },
                        { key: 'request', label: t('preview.secureData.tabRequestBody') },
                        { key: 'response', label: t('preview.secureData.tabResponseBody') },
                    ]}
                />
            </div>
            <div className={`vw-scroll ${styles.detailScroll}`}>
                {tab === 'headers' && (
                    <>
                        <HeaderList title="WARC" line="" headers={entry.meta} />
                        <HeaderList title={t('preview.secureData.requestHeaders')} line={entry.reqLine} headers={entry.reqHeaders} />
                        <HeaderList title={t('preview.secureData.responseHeaders')} line={entry.resLine} headers={entry.resHeaders} />
                    </>
                )}
                {tab === 'request' && <BodyView body={reqBody} mime={reqMime} />}
                {tab === 'response' && <BodyView body={resBody} mime={entry.mime} />}
            </div>
        </div>
    );
};

const CapturePreview: React.FC<CapturePreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const [capture, setCapture] = useState<Capture | null>(null);
    const [truncated, setTruncated] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [selected, setSelected] = useState<number | null>(null);
    const [filter, setFilter] = useState('');

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                const head = await fetchHead(contentUrl, MAX_BYTES, { signal });
                if (signal.aborted) return;
                const parsed = await loadCapture(filename, head.bytes);
                if (signal.aborted) return;
                setTruncated(head.truncated);
                setCapture(parsed);
                setSelected(null);
            } catch (e) {
                if (!signal.aborted) setError(e instanceof Error ? e.message : String(e));
            }
        })();
        return () => controller.abort();
    }, [contentUrl, filename]);

    const rows = useMemo(() => {
        if (!capture) return [];
        const q = filter.trim().toLowerCase();
        const all = capture.entries.map((entry, index) => ({ entry, index }));
        return q ? all.filter(({ entry }) => entry.url.toLowerCase().includes(q) || entry.kind.includes(q)) : all;
    }, [capture, filter]);

    if (error) {
        const known = error === 'chlsNative' ? t('preview.secureData.chlsNative') : t('preview.secureData.parseError', { reason: error });
        return <StatusPane tone="error">{known}</StatusPane>;
    }
    if (!capture) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    const isWarc = capture.format === 'WARC';
    const current = selected !== null ? capture.entries[selected] : null;

    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <Network size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{capture.format} · {t('preview.secureData.recordCount', { count: capture.entries.length })}</span>
                <input
                    type="search"
                    className={`glass-input ${styles.filter}`}
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    placeholder={t('preview.secureData.filterUrl')}
                    aria-label={t('preview.secureData.filterUrl')}
                />
            </div>
            {(truncated || capture.notes.length > 0) && (
                <div className="vw-notice-bar">
                    <span>{truncated ? t('preview.secureData.truncated', { mb: MAX_BYTES / 1048576 }) : t(`preview.secureData.v.${capture.notes[0]}`)}</span>
                </div>
            )}
            <div className={`vw-scroll ${current ? styles.listWithDetail : styles.list}`}>
                <table className="vw-table">
                    <thead>
                        <tr>
                            <th>#</th>
                            <th>{isWarc ? t('preview.secureData.l.type') : t('preview.secureData.l.method')}</th>
                            <th>{t('preview.secureData.l.status')}</th>
                            <th>URL</th>
                            <th>{t('preview.secureData.l.mime')}</th>
                            <th>{t('preview.secureData.l.size')}</th>
                            <th>{t('preview.secureData.l.time')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.slice(0, ROW_CAP).map(({ entry, index }) => (
                            <tr key={index} className={`ui-state-row ${selected === index ? styles.selected : ''}`}>
                                <td>{index + 1}</td>
                                <td>{isWarc ? entry.kind : entry.method}</td>
                                <td className={statusClass(entry.status)}>{entry.status || '-'}</td>
                                <td className={styles.urlCell}>
                                    <button
                                        type="button"
                                        className={`ui-plain-button ui-text-ellipsis ${styles.urlButton}`}
                                        aria-pressed={selected === index}
                                        title={entry.url}
                                        onClick={() => setSelected(selected === index ? null : index)}
                                    >
                                        {entry.url || '-'}
                                    </button>
                                </td>
                                <td>{entry.mime || '-'}</td>
                                <td>{entry.size ? formatSize(entry.size) : '-'}</td>
                                <td>{entry.started !== null ? fmtDate(entry.started) : '-'}{entry.durationMs !== null ? ` · ${Math.round(entry.durationMs)} ms` : ''}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                {rows.length > ROW_CAP && (
                    <div className={styles.note}>{t('preview.secureData.rowsCapped', { shown: ROW_CAP, total: rows.length })}</div>
                )}
            </div>
            {current && <Detail key={selected} entry={current} />}
        </div>
    );
};

export default CapturePreview;
