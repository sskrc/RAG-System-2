import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Network } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import BitLayout from './embedded/BitLayout';
import TreeView, { type TreeNode } from './embedded/TreeView';
import { hex } from './embedded/format';
import { parseHwDesc, type HwDoc } from './embedded/hwDesc';
import { useParsedHead } from '../Common/useFileLoad';
import type { SvdPeripheral, SvdRegister, SvdSelection } from './embedded/svd';
import styles from './HwDescPreview.module.css';

// Hardware descriptions: a CMSIS-SVD register map (peripheral, register and
// field tree, with the bit layout of the register chosen) and a device tree
// (.dts / .dtsi source or a .dtb blob) as a tree that folds.

interface HwDescPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 32 * 1024 * 1024;
const MAX_SOURCE_CHARS = 1_000_000;

const Kv: React.FC<{ rows: [string, string | undefined][] }> = ({ rows }) => (
    <div className={`vw-kv ${styles.kv}`}>
        {rows.filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => (
            <React.Fragment key={k}>
                <span className="vw-kv-key">{k}</span>
                <span className="vw-kv-value">{v}</span>
            </React.Fragment>
        ))}
    </div>
);

const RegisterView: React.FC<{ peripheral: SvdPeripheral; register: SvdRegister; fieldName?: string }> = ({ peripheral, register, fieldName }) => {
    const { t } = useTranslation();
    const cols = Math.min(register.size, 32);
    const rows = Math.max(1, Math.ceil(register.size / 32));
    const owners = useMemo(() => {
        const o = new Array<number | null>(rows * cols).fill(null);
        register.fields.forEach((f, i) => {
            for (let b = f.lsb; b < f.lsb + f.width && b < o.length; b++) o[b] = i;
        });
        return o;
    }, [register, rows, cols]);
    const names = register.fields.map(f => f.name);
    const address = peripheral.base + register.offset;
    return (
        <>
            <Kv rows={[
                [t('preview.embedded.col.address'), `0x${hex(address, 8)}`],
                [t('preview.embedded.col.offset'), `0x${hex(register.offset, 2)}`],
                [t('preview.embedded.col.size'), `${register.size} bit`],
                [t('preview.embedded.col.reset'), register.reset === undefined ? undefined : `0x${hex(register.reset, Math.ceil(register.size / 4))}`],
                [t('preview.embedded.col.access'), register.access],
                [t('preview.embedded.col.description'), register.desc],
            ]}
            />
            {register.fields.length > 0 && (
                <div className={styles.layout}>
                    <BitLayout
                        rows={rows}
                        cols={cols}
                        names={names}
                        ownerAt={(r, c) => owners[(rows - 1 - r) * cols + (cols - 1 - c)] ?? null}
                        rowLabel={r => (rows > 1 ? `[${(rows - r) * cols - 1}:${(rows - 1 - r) * cols}]` : '')}
                        colLabel={c => String(cols - 1 - c)}
                    />
                    <table className="vw-table vw-table--numeric">
                        <thead>
                            <tr>
                                <th>{t('preview.embedded.col.field')}</th>
                                <th>{t('preview.embedded.col.bits')}</th>
                                <th>{t('preview.embedded.col.access')}</th>
                                <th>{t('preview.embedded.col.description')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {register.fields.map(f => (
                                <tr key={`${f.name}${f.lsb}`} className={f.name === fieldName ? styles.current : undefined}>
                                    <td className={styles.mono}>{f.name}</td>
                                    <td>{f.width > 1 ? `${f.lsb + f.width - 1}:${f.lsb}` : f.lsb}</td>
                                    <td>{f.access}</td>
                                    <td>{f.desc}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </>
    );
};

const SvdDetail: React.FC<{ doc: Extract<HwDoc, { kind: 'svd' }>; selection: SvdSelection | null }> = ({ doc, selection }) => {
    const { t } = useTranslation();
    if (!selection || selection.kind === 'device') {
        return (
            <Kv rows={[
                [t('preview.embedded.k.device'), doc.svd.name],
                [t('preview.embedded.col.description'), doc.svd.description],
                [t('preview.embedded.k.version'), doc.svd.version],
                [t('preview.embedded.k.cpu'), doc.svd.cpu],
                [t('preview.embedded.k.width'), doc.svd.width ? `${doc.svd.width} bit` : undefined],
                [t('preview.embedded.k.peripherals'), String(doc.svd.peripherals.length)],
            ]}
            />
        );
    }
    if (selection.kind === 'peripheral') {
        const p = selection.peripheral;
        const last = p.registers[p.registers.length - 1];
        return (
            <>
                <Kv rows={[
                    [t('preview.embedded.k.peripheral'), p.name],
                    [t('preview.embedded.col.address'), `0x${hex(p.base, 8)}`],
                    [t('preview.embedded.k.group'), p.group],
                    [t('preview.embedded.col.description'), p.desc],
                    [t('preview.embedded.k.registers'), String(p.registers.length)],
                    [t('preview.embedded.k.span'), last ? `0x${hex(p.base, 8)} – 0x${hex(p.base + last.offset + last.size / 8 - 1, 8)}` : undefined],
                ]}
                />
                {p.interrupts.length > 0 && (
                    <table className="vw-table vw-table--numeric">
                        <thead><tr><th>{t('preview.embedded.k.interrupt')}</th><th>{t('preview.embedded.col.number')}</th></tr></thead>
                        <tbody>{p.interrupts.map(i => <tr key={i.name}><td className={styles.mono}>{i.name}</td><td>{i.value}</td></tr>)}</tbody>
                    </table>
                )}
            </>
        );
    }
    return <RegisterView peripheral={selection.peripheral} register={selection.register} fieldName={selection.kind === 'field' ? selection.field.name : undefined} />;
};

type Tab = 'tree' | 'source';

const HwDescPreview: React.FC<HwDescPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const parse = useCallback((bytes: Uint8Array) => parseHwDesc(bytes, filename), [filename]);
    const state = useParsedHead<HwDoc>(url, MAX_BYTES, parse);
    const [tab, setTab] = useState<Tab>('tree');
    const [selected, setSelected] = useState<{ id: string; selection: SvdSelection } | null>(null);

    const onSelectSvd = useCallback((n: TreeNode<SvdSelection>) => { if (n.data) setSelected({ id: n.id, selection: n.data }); }, []);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{t(`preview.embedded.err.${state.code}`, { defaultValue: state.detail ?? state.code })}</StatusPane>;
    const doc = state.value;

    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <Network size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{doc.kind === 'svd' ? t('preview.embedded.format.svd') : doc.binary ? t('preview.embedded.format.dtb') : t('preview.embedded.format.dts')}</span>
                {doc.kind === 'dt' && (
                    <ViewModeTabs<Tab>
                        active={tab}
                        onChange={setTab}
                        items={[
                            { key: 'tree', label: t('preview.embedded.tab.tree') },
                            { key: 'source', label: doc.binary ? t('preview.embedded.tab.sourceFromBlob') : t('preview.embedded.tab.source') },
                        ]}
                    />
                )}
            </div>
            {state.truncated && <div className="vw-note vw-note--ruled">{t('preview.embedded.note.headOnly')}</div>}
            {doc.kind === 'svd' && (
                <div className={styles.split}>
                    <div className={styles.treePane}>
                        <TreeView<SvdSelection> roots={doc.tree} selectedId={selected?.id ?? null} onSelect={onSelectSvd} openDepth={0} />
                    </div>
                    <div className={`vw-scroll ${styles.detail}`}>
                        <SvdDetail doc={doc} selection={selected?.selection ?? null} />
                    </div>
                </div>
            )}
            {doc.kind === 'dt' && tab === 'tree' && (
                <div className={styles.split}>
                    <div className={styles.treePane}>
                        <TreeView roots={doc.tree} openDepth={2} />
                    </div>
                    {(doc.dt.includes.length > 0 || doc.dt.facts.length > 0) && (
                        <div className={`vw-scroll ${styles.detail}`}>
                            <Kv rows={doc.dt.facts.map(([k, v]) => [t(`preview.embedded.k.${k}`, { defaultValue: k }), v || '✓'])} />
                            {doc.dt.includes.length > 0 && (
                                <>
                                    <div className="vw-section">{t('preview.embedded.includes')}</div>
                                    <pre className={`vw-code ${styles.includes}`}>{doc.dt.includes.map(i => `#include "${i}"`).join('\n')}</pre>
                                </>
                            )}
                        </div>
                    )}
                </div>
            )}
            {doc.kind === 'dt' && tab === 'source' && (
                <pre className={`vw-code ${styles.source}`}>{doc.source.length > MAX_SOURCE_CHARS ? doc.source.slice(0, MAX_SOURCE_CHARS) : doc.source}</pre>
            )}
        </div>
    );
};

export default HwDescPreview;
