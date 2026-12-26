import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldCheck } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { loadDoc } from './secureData/load';
import type { Doc, Section, Val } from './secureData/doc';
import styles from './SecureDataPreview.module.css';

// Security-related files read in the browser: key stores (PKCS#12, JKS, BKS),
// CRL / PKCS#7 / OCSP, OpenPGP, PuTTY keys, known_hosts, JWT, KeePass headers,
// VPN configs, shortcuts, detection rules and DNS zones. Every format becomes
// one `Doc` (secureData/doc.ts) and this component draws it. A secret (a
// private key, a VPN key, a password-manager entry) is never drawn, and the
// PKCS#12 password is held in this component until it is used and then cleared.

interface SecureDataPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 32 * 1024 * 1024;
const RAW_LIMIT = 400_000;

type Tab = 'view' | 'raw';

const SecureDataPreview: React.FC<SecureDataPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t, i18n } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const [bytes, setBytes] = useState<Uint8Array | null>(null);
    const [truncated, setTruncated] = useState(false);
    const [doc, setDoc] = useState<Doc | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [tab, setTab] = useState<Tab>('view');
    const [password, setPassword] = useState('');
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                const head = await fetchHead(contentUrl, MAX_BYTES, { signal });
                if (signal.aborted) return;
                const parsed = await loadDoc(filename, head.bytes, null);
                if (signal.aborted) return;
                setBytes(head.bytes);
                setTruncated(head.truncated);
                setDoc(parsed);
                setTab('view');
            } catch (e) {
                if (!signal.aborted) setError(e instanceof Error ? e.message : String(e));
            }
        })();
        return () => controller.abort();
    }, [contentUrl, filename]);

    const unlock = useCallback(async (event: React.FormEvent) => {
        event.preventDefault();
        if (!bytes) return;
        setBusy(true);
        try {
            setDoc(await loadDoc(filename, bytes, password));
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        } finally {
            // The password is not kept once it has been tried.
            setPassword('');
            setBusy(false);
        }
    }, [bytes, filename, password]);

    const label = useCallback((raw: string): string => {
        const key = raw.startsWith('@@') ? raw.slice(2) : raw;
        const full = `preview.secureData.l.${key}`;
        return i18n.exists(full) ? t(full) : key;
    }, [i18n, t]);

    const cell = (raw: string): string => (raw.startsWith('@@') ? label(raw) : raw);

    const value = (v: Val): string => {
        if (typeof v === 'string') return cell(v);
        return t(`preview.secureData.v.${v.i18n}`, v.params);
    };

    const sections = useMemo<Section[]>(() => doc?.sections ?? [], [doc]);

    if (error) return <StatusPane tone="error">{t('preview.secureData.parseError', { reason: error })}</StatusPane>;
    if (!doc) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;

    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <ShieldCheck size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{doc.title}</span>
                {doc.raw !== undefined && (
                    <div className="vw-bar-tabs">
                        <ViewModeTabs
                            active={tab}
                            onChange={setTab}
                            items={[
                                { key: 'view', label: t('preview.secureData.tabView') },
                                { key: 'raw', label: t('preview.secureData.tabRaw') },
                            ]}
                        />
                    </div>
                )}
            </div>
            {truncated && (
                <div className="vw-notice-bar"><span>{t('preview.secureData.truncated', { mb: MAX_BYTES / 1048576 })}</span></div>
            )}
            {tab === 'raw' && doc.raw !== undefined ? (
                <pre className={`vw-scroll vw-code ${styles.raw}`}>{doc.raw.slice(0, RAW_LIMIT)}</pre>
            ) : (
                <div className={`vw-scroll ${styles.body}`}>
                    {doc.notes.map((n, i) => (
                        <div key={i} className="vw-notice-bar"><span>{value(n)}</span></div>
                    ))}
                    {doc.needsPassword && (
                        <form className={`vw-card ${styles.passwordForm}`} onSubmit={unlock}>
                            <label className={styles.passwordLabel} htmlFor="secure-data-password">
                                {t('preview.secureData.passwordLabel')}
                            </label>
                            <input
                                id="secure-data-password"
                                type="password"
                                className="glass-input"
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                autoComplete="off"
                                spellCheck={false}
                            />
                            <button type="submit" className="ui-tab-btn is-active" disabled={busy}>
                                {t('preview.secureData.unlock')}
                            </button>
                            <span className={styles.passwordHint}>{t('preview.secureData.passwordHint')}</span>
                        </form>
                    )}
                    {sections.map((s, i) => (
                        <section key={i} className="vw-card">
                            <div className="vw-card-label">{label(s.heading)}</div>
                            {s.note !== undefined && <div className={styles.sectionNote}>{value(s.note)}</div>}
                            {s.kv && (
                                <div className={`vw-kv ${styles.kv}`}>
                                    {s.kv.map(([k, v], j) => (
                                        <React.Fragment key={j}>
                                            <span className="vw-kv-key">{label(k)}</span>
                                            <span className={`vw-kv-value ${styles.mono}`}>{value(v)}</span>
                                        </React.Fragment>
                                    ))}
                                </div>
                            )}
                            {s.table && (
                                <div className={`vw-scroll ${styles.tableWrap}`}>
                                    <table className="vw-table">
                                        <thead>
                                            <tr>{s.table.columns.map((c, j) => <th key={j}>{label(c)}</th>)}</tr>
                                        </thead>
                                        <tbody>
                                            {s.table.rows.map((row, r) => (
                                                <tr key={r}>
                                                    {row.map((c, j) => <td key={j} className={styles.cell}>{cell(c)}</td>)}
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                    {s.table.total > s.table.rows.length && (
                                        <div className={styles.sectionNote}>
                                            {t('preview.secureData.rowsCapped', { shown: s.table.rows.length, total: s.table.total })}
                                        </div>
                                    )}
                                </div>
                            )}
                            {s.text !== undefined && <pre className={`vw-code ${styles.text}`}>{s.text}</pre>}
                        </section>
                    ))}
                </div>
            )}
        </div>
    );
};

export default SecureDataPreview;
