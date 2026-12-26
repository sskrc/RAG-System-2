import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bot } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import RobotScene from './embedded/RobotScene';
import TreeView, { type TreeNode } from './embedded/TreeView';
import { num, utf8Text } from './embedded/format';
import { useParsedHead } from '../Common/useFileLoad';
import { parseRobot, type RobotDoc, type RobotLink } from './embedded/robot';
import styles from './RobotPreview.module.css';

// Robot descriptions (URDF, xacro, SDF, MJCF): the link and joint tree beside a
// 3D view of the shapes the links carry; the link picked in the tree lights up.

interface RobotPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 32 * 1024 * 1024;
const MAX_SOURCE_CHARS = 1_000_000;

type Tab = 'model' | 'source';

interface Loaded {
    doc: RobotDoc;
    source: string;
}

const shapeText = (v: RobotLink['visuals'][number]): string => {
    const s = v.shape;
    switch (s.kind) {
        case 'box': return `box ${s.size.map(x => num(x, 4)).join(' × ')}`;
        case 'sphere': return `sphere r ${num(s.radius, 4)}`;
        case 'cylinder': case 'capsule': return `${s.kind} r ${num(s.radius, 4)} l ${num(s.length, 4)}`;
        case 'plane': return `plane ${s.size.map(x => num(x, 4)).join(' × ')}`;
        default: return `mesh ${s.file}`;
    }
};

const RobotPreview: React.FC<RobotPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const parse = useCallback((bytes: Uint8Array): Loaded => ({ doc: parseRobot(bytes, filename), source: utf8Text(bytes) }), [filename]);
    const state = useParsedHead<Loaded>(url, MAX_BYTES, parse);
    const [tab, setTab] = useState<Tab>('model');
    const [pickedNode, setPickedNode] = useState<{ id: string; link: RobotLink } | null>(null);
    const picked = pickedNode?.link ?? null;

    const tree = useMemo<TreeNode<RobotLink>[]>(() => {
        if (state.status !== 'ready') return [];
        const build = (l: RobotLink, id: string): TreeNode<RobotLink> => ({
            id, label: l.name, meta: l.joint ? l.joint.type : undefined, data: l,
            children: l.children.map((c, i) => build(c, `${id}/${i}`)),
        });
        return state.value.doc.roots.map((r, i) => build(r, String(i)));
    }, [state]);
    const onSelect = useCallback((n: TreeNode<RobotLink>) => setPickedNode(n.data ? { id: n.id, link: n.data } : null), []);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{t(`preview.embedded.err.${state.code}`, { defaultValue: state.detail ?? state.code })}</StatusPane>;
    const { doc, source } = state.value;
    const joint = picked?.joint;

    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <Bot size={16} />
                <span className="vw-bar-title">{doc.name || filename}</span>
                <span className="vw-bar-note">{t(`preview.embedded.format.${doc.format}`)} · {t('preview.embedded.robotCounts', { links: doc.linkCount, joints: doc.jointCount })}</span>
                <ViewModeTabs<Tab>
                    active={tab}
                    onChange={setTab}
                    items={[{ key: 'model', label: t('preview.embedded.tab.model') }, { key: 'source', label: t('preview.embedded.tab.source') }]}
                />
            </div>
            {doc.notes.map(n => <div key={n} className="vw-note vw-note--ruled">{t(`preview.embedded.note.${n}`)}</div>)}
            {tab === 'model' && (
                <div className={styles.split}>
                    <div className={styles.side}>
                        <TreeView<RobotLink> roots={tree} selectedId={pickedNode?.id ?? null} onSelect={onSelect} openDepth={3} />
                        {picked && (
                            <div className={`vw-kv ${styles.detail}`}>
                                <span className="vw-kv-key">{t('preview.embedded.k.link')}</span>
                                <span className="vw-kv-value">{picked.name}</span>
                                {joint && (
                                    <>
                                        <span className="vw-kv-key">{t('preview.embedded.k.joint')}</span>
                                        <span className="vw-kv-value">{joint.name} ({joint.type})</span>
                                        {joint.axis && <><span className="vw-kv-key">{t('preview.embedded.k.axis')}</span><span className="vw-kv-value">{joint.axis.map(x => num(x, 4)).join(' ')}</span></>}
                                        {joint.lower !== undefined && joint.upper !== undefined && <><span className="vw-kv-key">{t('preview.embedded.k.limit')}</span><span className="vw-kv-value">{num(joint.lower, 4)} … {num(joint.upper, 4)}</span></>}
                                    </>
                                )}
                                <span className="vw-kv-key">{t('preview.embedded.k.position')}</span>
                                <span className="vw-kv-value">{picked.pose.pos.map(x => num(x, 4)).join(' ')}</span>
                                {picked.visuals.map((v, i) => (
                                    <React.Fragment key={i}>
                                        <span className="vw-kv-key">{t('preview.embedded.k.shape')}</span>
                                        <span className="vw-kv-value">{shapeText(v)}</span>
                                    </React.Fragment>
                                ))}
                            </div>
                        )}
                    </div>
                    <div className={styles.stage}>
                        <RobotScene doc={doc} highlight={picked} />
                        {doc.meshes.length > 0 && (
                            <div className={`vw-plate vw-plate--bottom-left ${styles.meshes}`} title={doc.meshes.join('\n')}>
                                {t('preview.embedded.meshesNotDrawn', { count: doc.meshes.length })}
                            </div>
                        )}
                    </div>
                </div>
            )}
            {tab === 'source' && <pre className={`vw-code ${styles.source}`}>{source.length > MAX_SOURCE_CHARS ? source.slice(0, MAX_SOURCE_CHARS) : source}</pre>}
        </div>
    );
};

export default RobotPreview;
