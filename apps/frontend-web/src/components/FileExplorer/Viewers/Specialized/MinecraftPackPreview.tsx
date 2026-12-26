import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pickaxe } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { useContentUrl } from '../Common/ShareContext';
import { formatSize } from '../../../../utils/fileUtils';
import { useParsedHead } from '../Common/useFileLoad';
import { parseMinecraft, type McDoc } from './minecraftPack/parse';
import TreeView from './TreeView';
import styles from './MinecraftPackPreview.module.css';

// Minecraft Bedrock packages (.mcpack .mcaddon .mcworld): each pack's manifest (name, version, modules,
// dependencies) with its icon, and a world's level.dat as a tree.

interface MinecraftPackPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 256 * 1024 * 1024;

/** Object URLs for the icons of a document, revoked when it goes. */
function useIconUrls(doc: McDoc | null): { packs: Array<string | null>; world: string | null } {
    const [urls, setUrls] = useState<{ doc: McDoc | null; packs: Array<string | null>; world: string | null }>({ doc: null, packs: [], world: null });
    useEffect(() => {
        if (!doc) return;
        const made: string[] = [];
        let cancelled = false;
        const make = (b: Uint8Array | undefined, type: string): string | null => {
            if (!b) return null;
            const u = URL.createObjectURL(new Blob([b as BlobPart], { type }));
            made.push(u);
            return u;
        };
        void Promise.resolve().then(() => {
            if (cancelled) return;
            setUrls({ doc, packs: doc.packs.map(p => make(p.icon, 'image/png')), world: make(doc.worldIcon, 'image/jpeg') });
        });
        return () => { cancelled = true; for (const u of made) URL.revokeObjectURL(u); };
    }, [doc]);
    return urls.doc === doc ? urls : { packs: [], world: null };
}

const MinecraftPackPreview: React.FC<MinecraftPackPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const parse = React.useCallback((bytes: Uint8Array, truncated: boolean) => parseMinecraft(bytes, filename, truncated), [filename]);
    const state = useParsedHead(url, MAX_BYTES, parse);
    const doc = state.status === 'ready' ? state.value : null;
    const icons = useIconUrls(doc);
    const byUuid = useMemo(() => new Map((doc?.packs ?? []).map(p => [p.uuid, p.name])), [doc]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{t(`preview.smallFormats.minecraft.err.${state.code}`, { defaultValue: state.detail ?? state.code })}</StatusPane>;
    if (!doc) return null;
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Pickaxe size={16} />
                <span className="vw-bar-title">{doc.levelName || filename}</span>
                <span className="vw-bar-note">{t(`preview.smallFormats.minecraft.kind.${doc.kind}`)} · {t('preview.smallFormats.minecraft.files', { n: doc.totalFiles.toLocaleString() })}</span>
            </div>
            <div className={`vw-scroll ${styles.body}`}>
                {doc.kind === 'world' && (
                    <section className={styles.section}>
                        <div className={styles.worldHead}>
                            {icons.world && <img className={styles.worldIcon} src={icons.world} alt={t('preview.smallFormats.minecraft.worldIcon')} />}
                            <div>
                                <div className={styles.worldName}>{doc.levelName || '—'}</div>
                                {doc.levelNote && <div className="vw-bar-note">level.dat · {doc.levelNote}</div>}
                            </div>
                        </div>
                        {doc.level && <div className={`vw-code ${styles.tree}`}><TreeView root={doc.level} /></div>}
                    </section>
                )}
                {doc.packs.map((p, i) => (
                    <section key={`${p.path}-${i}`} className={styles.section}>
                        <div className={styles.packHead}>
                            {icons.packs[i] && <img className={styles.packIcon} src={icons.packs[i] ?? undefined} alt={p.name} />}
                            <div>
                                <div className={styles.packName}>{p.name}</div>
                                {p.description && <div className={styles.desc}>{p.description}</div>}
                                <div className="vw-bar-note">{p.path}</div>
                            </div>
                        </div>
                        <div className="vw-kv">
                            <span className="vw-kv-key">{t('preview.smallFormats.minecraft.version')}</span><span className="vw-kv-value">{p.version}</span>
                            <span className="vw-kv-key">UUID</span><span className="vw-kv-value">{p.uuid}</span>
                            {p.minEngine && <><span className="vw-kv-key">{t('preview.smallFormats.minecraft.minEngine')}</span><span className="vw-kv-value">{p.minEngine}</span></>}
                            {p.authors && <><span className="vw-kv-key">{t('preview.smallFormats.minecraft.authors')}</span><span className="vw-kv-value">{p.authors}</span></>}
                        </div>
                        {p.modules.length > 0 && (
                            <table className="vw-table">
                                <thead><tr><th>{t('preview.smallFormats.minecraft.module')}</th><th>{t('preview.smallFormats.minecraft.version')}</th><th>UUID</th></tr></thead>
                                <tbody>{p.modules.map((m, k) => <tr key={k}><td>{m.type}</td><td>{m.version}</td><td className={styles.mono}>{m.uuid}</td></tr>)}</tbody>
                            </table>
                        )}
                        {p.dependencies.length > 0 && (
                            <table className="vw-table">
                                <thead><tr><th>{t('preview.smallFormats.minecraft.dependency')}</th><th>{t('preview.smallFormats.minecraft.version')}</th></tr></thead>
                                <tbody>
                                    {p.dependencies.map((d, k) => (
                                        <tr key={k}>
                                            <td className={styles.mono}>{d.id}{byUuid.has(d.id) ? ` (${byUuid.get(d.id)})` : ''}</td>
                                            <td>{d.version}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        )}
                    </section>
                ))}
                <section className={styles.section}>
                    <div className={styles.packName}>{t('preview.smallFormats.minecraft.contents')}</div>
                    <table className="vw-table vw-table--numeric">
                        <tbody>{doc.files.map((f, i) => <tr key={i}><td className={styles.mono}>{f.name}</td><td>{formatSize(f.size)}</td></tr>)}</tbody>
                    </table>
                    {doc.totalFiles > doc.files.length && <div className="vw-note">{t('preview.smallFormats.rowsShown', { shown: doc.files.length, total: doc.totalFiles })}</div>}
                </section>
            </div>
        </div>
    );
};

export default MinecraftPackPreview;
