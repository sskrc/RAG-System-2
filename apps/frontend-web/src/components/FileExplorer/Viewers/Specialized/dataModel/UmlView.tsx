import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { sanitizeSvgElement } from '../../../../../utils/svgSanitize';
import { umlToDot, type UmlModel, type UmlNode } from './uml';
import { ViewModeTabs } from '../../Common/ViewModeTabs';
import styles from './UmlView.module.css';

type Tab = 'diagram' | 'model';

const ALL = '__all__';

const Tree: React.FC<{ nodes: UmlNode[]; depth: number }> = ({ nodes, depth }) => (
    <>
        {nodes.map((n, i) => {
            const label = (
                <>
                    <span className={styles.kind}>{n.kind}</span>
                    {n.name}
                </>
            );
            return n.children.length === 0
                ? <div key={i} className={styles.leaf}>{label}</div>
                : (
                    <details key={i} open={depth < 2}>
                        <summary className={styles.summary}>{label}</summary>
                        <div className={styles.nested}><Tree nodes={n.children} depth={depth + 1} /></div>
                    </details>
                );
        })}
    </>
);

const UmlView: React.FC<{ model: UmlModel }> = ({ model }) => {
    const { t } = useTranslation();
    const [tab, setTab] = useState<Tab>(model.classifiers.length > 0 ? 'diagram' : 'model');
    const packages = useMemo(() => {
        const counts = new Map<string, number>();
        for (const c of model.classifiers) counts.set(c.pkg, (counts.get(c.pkg) ?? 0) + 1);
        return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    }, [model]);
    // A model of hundreds of classes is drawn one package at a time, the biggest first.
    const [pkg, setPkg] = useState<string | null>(() => (model.classifiers.length > 150 ? [...packages].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null : null));
    const built = useMemo(() => umlToDot(model, pkg), [model, pkg]);
    const hostRef = useRef<HTMLDivElement>(null);
    const [drawing, setDrawing] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        if (tab !== 'diagram' || built.classes === 0) return;
        let cancelled = false;
        void (async () => {
            setDrawing(true);
            setError('');
            try {
                const { instance } = await import('@viz-js/viz');
                const viz = await instance();
                if (cancelled) return;
                const svg = sanitizeSvgElement(viz.renderSVGElement(built.dot));
                svg.removeAttribute('width');
                svg.removeAttribute('height');
                svg.style.maxWidth = 'none';
                const w = svg.getAttribute('viewBox')?.split(/\s+/)[2];
                if (w) svg.style.width = `${Math.round(Number(w) * 1.3)}px`;
                hostRef.current?.replaceChildren(svg);
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!cancelled) setDrawing(false);
            }
        })();
        return () => { cancelled = true; };
    }, [built, tab]);

    return (
        <div className={styles.content}>
            <div className={styles.toolbar}>
                <ViewModeTabs
                    active={tab}
                    onChange={setTab}
                    items={[
                        { key: 'diagram', label: t('preview.dataModel.uml.diagram') },
                        { key: 'model', label: t('preview.dataModel.uml.model') },
                    ]}
                />
                {tab === 'diagram' && packages.length > 1 && (
                    <select className="vw-field" value={pkg ?? ALL} onChange={e => setPkg(e.target.value === ALL ? null : e.target.value)} aria-label={t('preview.dataModel.uml.package')}>
                        <option value={ALL}>{t('preview.dataModel.uml.allPackages')}</option>
                        {packages.map(([name, n]) => <option key={name} value={name}>{name || t('preview.dataModel.uml.noPackage')} ({n})</option>)}
                    </select>
                )}
                <span>{t('preview.dataModel.uml.counts', { classes: built.classes, edges: built.edges })}</span>
            </div>
            <div className={`vw-scroll ${styles.pane}`}>
                {tab === 'diagram' && (
                    built.classes === 0
                        ? <div className={styles.status}>{t('preview.dataModel.uml.noClasses')}</div>
                        : (
                            <>
                                {drawing && <div className={styles.status}>{t('preview.dataModel.uml.drawing')}</div>}
                                {error && <div className={styles.status}>{error}</div>}
                                <div ref={hostRef} className={styles.host} />
                            </>
                        )
                )}
                {tab === 'model' && (
                    <>
                        <Tree nodes={model.tree} depth={0} />
                        <div className={`vw-kv ${styles.census}`}>
                            {model.census.map(([k, n]) => (
                                <React.Fragment key={k}>
                                    <span className="vw-kv-key">{k}</span>
                                    <span className="vw-kv-value">{n.toLocaleString()}</span>
                                </React.Fragment>
                            ))}
                        </div>
                    </>
                )}
            </div>
        </div>
    );
};

export default UmlView;
