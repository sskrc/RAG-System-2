import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, Network } from 'lucide-react';
import ViewModeTabs from '../../Common/ViewModeTabs';
import RawText from './RawText';
import { buildLdifTree, type LdifEntry, type LdifNode } from './legacy';
import styles from './LdifView.module.css';

interface LdifViewProps {
    entries: LdifEntry[];
    filename: string;
    decode: () => string;
}

const MAX_ROWS = 3000;

interface Row {
    node: LdifNode;
    depth: number;
}

function visibleRows(roots: LdifNode[], open: ReadonlySet<string>): Row[] {
    const rows: Row[] = [];
    const walk = (nodes: LdifNode[], depth: number) => {
        for (const node of nodes) {
            if (rows.length >= MAX_ROWS) return;
            rows.push({ node, depth });
            if (open.has(node.dn)) walk(node.children, depth + 1);
        }
    };
    walk(roots, 0);
    return rows;
}

/** An LDIF dump as the directory tree its DNs make, and the attributes of the chosen entry. */
const LdifView: React.FC<LdifViewProps> = ({ entries, filename, decode }) => {
    const { t } = useTranslation();
    const roots = useMemo(() => buildLdifTree(entries), [entries]);
    const [raw, setRaw] = useState(false);
    const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(roots.flatMap(r => [r.dn, ...r.children.map(c => c.dn)])));
    const [selectedDn, setSelectedDn] = useState('');
    const rows = useMemo(() => visibleRows(roots, open), [roots, open]);
    const entry = entries.find(e => e.dn === selectedDn) ?? entries[0];
    const decodeRaw = useCallback(() => decode(), [decode]);

    const toggle = (dn: string) => setOpen(prev => {
        const next = new Set(prev);
        if (next.has(dn)) next.delete(dn); else next.add(dn);
        return next;
    });

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Network size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t('preview.hobbyData.ldif.count', { n: entries.length })}</span>
                <div className="vw-bar-actions">
                    <ViewModeTabs
                        active={raw ? 'raw' : 'tree'}
                        onChange={k => setRaw(k === 'raw')}
                        items={[{ key: 'tree', label: t('preview.hobbyData.ldif.tree') }, { key: 'raw', label: t('preview.hobbyData.raw') }]}
                    />
                </div>
            </div>
            {raw && <RawText decode={decodeRaw} />}
            {!raw && (
                <div className={styles.body}>
                    <div className={`vw-scroll ${styles.tree}`} role="tree" aria-label={t('preview.hobbyData.ldif.tree')}>
                        {rows.map(({ node, depth }) => {
                            const expandable = node.children.length > 0;
                            return (
                                <div key={node.dn} className={styles.rowLine} style={{ paddingLeft: `calc(${depth} * var(--space-5))` }}>
                                    {expandable ? (
                                        <button
                                            type="button"
                                            className={`ui-icon-button ${styles.twisty}`}
                                            aria-expanded={open.has(node.dn)}
                                            aria-label={open.has(node.dn) ? t('preview.hobbyData.ldif.collapse') : t('preview.hobbyData.ldif.expand')}
                                            title={open.has(node.dn) ? t('preview.hobbyData.ldif.collapse') : t('preview.hobbyData.ldif.expand')}
                                            onClick={() => toggle(node.dn)}
                                        >
                                            {open.has(node.dn) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                        </button>
                                    ) : <span className={styles.twisty} />}
                                    <button
                                        type="button"
                                        className={`vw-row${entry?.dn === node.dn ? ' is-active' : ''}${node.entry ? '' : ' is-off'}`}
                                        onClick={() => node.entry && setSelectedDn(node.dn)}
                                        title={node.dn}
                                    >
                                        <span className="vw-row-name">{node.rdn}</span>
                                        {expandable && <span className="vw-row-count">{node.children.length}</span>}
                                    </button>
                                </div>
                            );
                        })}
                        {rows.length >= MAX_ROWS && <div className={styles.note}>{t('preview.hobbyData.ldif.cut', { n: MAX_ROWS })}</div>}
                    </div>
                    <div className={`vw-scroll ${styles.attrs}`}>
                        {entry && (
                            <>
                                <div className={styles.dn}>{entry.dn}</div>
                                {entry.changetype && <div className={styles.note}>changetype: {entry.changetype}</div>}
                                <table className="vw-table">
                                    <thead>
                                        <tr><th>{t('preview.hobbyData.ldif.attribute')}</th><th>{t('preview.hobbyData.ldif.value')}</th></tr>
                                    </thead>
                                    <tbody>
                                        {entry.attrs.map(([k, v], i) => (
                                            <tr key={i}><td className={styles.attrName}>{k}</td><td className={styles.attrValue}>{v}</td></tr>
                                        ))}
                                    </tbody>
                                </table>
                            </>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
};

export default LdifView;
