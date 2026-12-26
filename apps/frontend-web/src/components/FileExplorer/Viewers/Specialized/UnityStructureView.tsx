import React, { useState, useMemo } from 'react';
import yaml from 'js-yaml';
import { TreePalm, Boxes, Settings, Database } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, ChevronDown } from 'lucide-react';
import styles from './UnityStructureView.module.css';

// The members read from an object's YAML; the file decides what is there.
interface UnityProps {
    m_Name?: unknown;
    m_RootOrder?: unknown;
    m_GameObject?: { fileID?: unknown };
    m_Children?: { fileID?: unknown }[];
}

interface HierarchyItem {
    id: string;
    name: string;
    children: HierarchyItem[];
}

interface UnityObject {
    id: string;
    classId: string;
    data: UnityProps;
    name?: string;
}

interface UnityStructureViewProps {
    value: string;
    filename: string;
}

const UNITY_CLASSES: Record<string, string> = {
    '1': 'GameObject',
    '4': 'Transform',
    '21': 'Material',
    '28': 'Texture2D',
    '33': 'MeshFilter',
    '43': 'MeshRenderer',
    '48': 'Shader',
    '50': 'Rigidbody',
    '64': 'MeshCollider',
    '74': 'AnimationClip',
    '95': 'AnimatorController',
    '114': 'MonoBehaviour',
    '115': 'MonoScript',
    '128': 'Font',
    '213': 'Sprite',
    '687078895': 'SpriteAtlas',
    '84': 'RenderTexture',
    '134': 'PhysicMaterial',
    '224': 'RectTransform',
};

const parseUnityYaml = (text: string): UnityObject[] => {
    const objects: UnityObject[] = [];
    const parts = text.split(/^---/m);

    parts.forEach(part => {
        const match = part.match(/!u!(\d+)\s+&(\d+)/);
        if (match) {
            const classId = match[1];
            const id = match[2];
            try {
                // Pre-process to wrap large IDs in quotes to avoid JS precision loss
                let yamlContent = part.replace(/^.*!u!\d+.*$/m, '').trim();
                yamlContent = yamlContent.replace(/fileID: (\d{10,})/g, 'fileID: "$1"');

                const data = yaml.load(yamlContent) as Record<string, UnityProps> | null | undefined;
                const key = Object.keys(data || {})[0];
                if (!key) return;
                // An object with nothing under its name (`Transform:`) reads as null.
                const actualData = data![key] ?? {};

                let name = actualData.m_Name;
                if (!name) {
                    // For some objects like Prefabs, name might be in a different place
                    if (actualData.m_RootOrder !== undefined) {
                        name = `${key} [RootOrder: ${actualData.m_RootOrder}]`;
                    } else {
                        name = key;
                    }
                }

                objects.push({
                    id,
                    classId,
                    data: actualData,
                    name: String(name)
                });
            } catch (e) {
                console.warn(`Failed to parse Unity object ${id}:`, e);
            }
        }
    });
    return objects;
};

const UnityStructureView: React.FC<UnityStructureViewProps> = ({ value, filename }) => {
    const { t } = useTranslation();
    const [selectedId, setSelectedId] = useState<string | null>(null);

    const ext = filename.split('.').pop()?.toLowerCase() || '';

    // parsedData is a pure function of the file text, so derive it during render instead of mirroring it into state.
    const parsedData = useMemo<UnityObject[]>(() => (value ? parseUnityYaml(value) : []), [value]);

    const hierarchy = useMemo(() => {
        if (ext !== 'unity' && ext !== 'prefab') return null;

        const gameObjects = parsedData.filter((o: UnityObject) => o.classId === '1');
        const transforms = parsedData.filter((o: UnityObject) => o.classId === '4' || o.classId === '224');

        const childrenMap: Record<string, string[]> = {};
        const parentMap: Record<string, string> = {};
        const transformToGo: Record<string, string> = {};

        transforms.forEach((t: UnityObject) => {
            const goRef = t.data.m_GameObject?.fileID;
            if (goRef) transformToGo[String(t.id)] = String(goRef);

            const children = t.data.m_Children || [];
            childrenMap[String(t.id)] = children.flatMap((c) => (c?.fileID ? [String(c.fileID)] : []));
            childrenMap[String(t.id)].forEach((childId: string) => {
                parentMap[childId] = String(t.id);
            });
        });

        const rootTransforms = transforms.filter((t: UnityObject) => !parentMap[String(t.id)]);

        const renderNode = (tId: string): HierarchyItem => {
            const goId = transformToGo[tId];
            const go = gameObjects.find(g => String(g.id) === String(goId));
            const children = childrenMap[tId] || [];

            return {
                id: goId || tId,
                name: (go?.name && go.name !== 'GameObject' && go.name !== 'Unnamed') ? go.name : (go?.id ? `Object ${go.id}` : 'Unnamed'),
                children: children.map(renderNode)
            };
        };

        return rootTransforms.map((t: UnityObject) => renderNode(t.id));
    }, [parsedData, ext]);

    const selectedObject = parsedData.find(o => o.id === selectedId);

    if (parsedData.length === 0) {
        return (
            // No `opacity` on top: `.status-pane` already paints itself in
            // `--text-muted`, and dimming a muted grey again reads as almost
            // nothing once the theme is light.
            <div className={`status-pane status-pane--filled status-pane--stacked ${styles.emptyState}`}>
                <Database size={48} />
                <div className={styles.emptyText}>
                    <p className={styles.emptyTitle}>{t('preview.specialized.unityNoObjects')}</p>
                    <p className={styles.emptyHint}>{t('preview.specialized.unityInvalid')}</p>
                </div>
            </div>
        );
    }

    return (
        <div className="vw-shell vw-shell--row">
            {/* Sidebar: Hierarchy or Object List.

                The three surfaces this viewer builds are a deliberate stack: the
                list and the property block sit at one tone and the inspector
                between them sits a step higher, so the thing being read is the
                thing that is raised. `.vw-panel` is the sunken half of that by
                construction; the inspector therefore keeps the plain
                `--viewer-canvas` ground `.vw-shell` gives it and the property
                block drops back to `--bar-sunken`, which keeps both relationships
                pointing the way they did. */}
            <div className="vw-panel vw-panel--left vw-panel--wide vw-scroll">
                {hierarchy ? (
                    <>
                        <div className="vw-section">
                            <TreePalm size={14} /> {t('preview.specialized.hierarchy')}
                        </div>
                        <div className={styles.hierarchyList}>
                            {hierarchy.map((node) => (
                                <HierarchyNode key={node.id} node={node} onSelect={setSelectedId} selectedId={selectedId} depth={0} />
                            ))}
                        </div>
                    </>
                ) : (
                    <>
                        <div className="vw-section">{t('preview.specialized.objects')}</div>
                        {parsedData.map((obj: UnityObject) => (
                            <button
                                type="button"
                                key={obj.id}
                                onClick={() => setSelectedId(obj.id)}
                                aria-current={selectedId === obj.id ? 'true' : undefined}
                                className={`vw-row${selectedId === obj.id ? ' is-active' : ''}`}
                            >
                                <span className="vw-row-name">{obj.name}</span>
                                <span className="vw-row-count">({obj.classId})</span>
                            </button>
                        ))}
                    </>
                )}
            </div>

            {/* Inspector */}
            <div className={`vw-scroll ${styles.inspector}`}>
                {selectedObject ? (
                    <div>
                        <div className={styles.inspectorHeader}>
                            <h2 className={styles.objectName}>{selectedObject.name}</h2>
                            <div className={styles.objectMeta}>{t('preview.specialized.id')}: {selectedObject.id} • {t('preview.specialized.class')}: {UNITY_CLASSES[selectedObject.classId] || t('common.unknown')} ({selectedObject.classId})</div>
                        </div>
                        {/* `--bar-sunken` over `.vw-card`'s own fill: the property block
                            is a well cut into the inspector, not a card laid on it,
                            and `--surface-color` would put it a step ABOVE the
                            surface it is recessed into. */}
                        <div className={`vw-card ${styles.propertyBlock}`}>
                            <JsonNode data={selectedObject.data} label="data" isRoot={true} />
                        </div>
                    </div>
                ) : (
                    <div className="status-pane status-pane--filled status-pane--stacked">
                        <Settings size={48} opacity={0.2} />
                        {t('preview.selectToInspect')}
                    </div>
                )}
            </div>
        </div>
    );
};

const HierarchyNode = ({ node, onSelect, selectedId, depth }: { node: HierarchyItem, onSelect: (id: string) => void, selectedId: string | null, depth: number }) => {
    const [expanded, setExpanded] = useState(true);
    const isSelected = selectedId === node.id;

    return (
        <div>
            {/* Opening a node and choosing it are two buttons, side by side. */}
            <div className={`vw-row${isSelected ? ' is-active' : ''}`}>
                {node.children.length > 0 && (
                    <button
                        type="button"
                        onClick={() => setExpanded(!expanded)}
                        aria-expanded={expanded}
                        aria-label={node.name}
                        className={`ui-plain-button ${styles.expandToggle} ${expanded ? styles.expandToggleExpanded : styles.expandToggleCollapsed}`}
                    >▶</button>
                )}
                {node.children.length === 0 && <span className={styles.expandSpacer} />}
                <button
                    type="button"
                    onClick={() => onSelect(node.id)}
                    aria-current={isSelected ? 'true' : undefined}
                    className={`ui-plain-button ${styles.nodeSelect}`}
                >
                    <Boxes size={12} className={styles.nodeIcon} />
                    <span className="vw-row-name">{node.name}</span>
                </button>
            </div>
            {/* The indent used to be a per-level `margin-left` on this wrapper;
                `.vw-tree-children` carries both the step and the guide line the
                rest of the viewers' trees draw, so `depth` now only decides how
                deep the recursion goes. */}
            {expanded && node.children.length > 0 && (
                <div className="vw-tree-children">
                    {node.children.map((child) => (
                        <HierarchyNode key={child.id} node={child} onSelect={onSelect} selectedId={selectedId} depth={depth + 1} />
                    ))}
                </div>
            )}
        </div>
    );
};

const JsonNode: React.FC<{ data: unknown, label: string, isRoot?: boolean }> = ({ data, label, isRoot }) => {
    const [expanded, setExpanded] = useState(isRoot || false);

    let isObject = data !== null && typeof data === 'object';
    let displayData = data;

    // Check if string might be JSON
    if (typeof data === 'string' && (data.startsWith('{') || data.startsWith('['))) {
        try {
            const parsed = JSON.parse(data);
            if (typeof parsed === 'object' && parsed !== null) {
                displayData = parsed;
                isObject = true;
            }
        } catch {
            // Not partial JSON or malformed, keep as string
        }
    }

    const isArray = Array.isArray(displayData);

    if (!isObject) {
        return (
            <div className={styles.jsonLeaf}>
                <span className="vw-syn-key">{label}:</span>
                <span className={`${typeof data === 'string' ? 'vw-syn-string' : 'vw-syn-number'} ${styles.leafValue}`}>
                    {typeof data === 'string' ? `"${data}"` : String(data)}
                </span>
            </div>
        );
    }

    return (
        <div className={styles.jsonBranch}>
            <button
                type="button"
                onClick={() => setExpanded(!expanded)}
                aria-expanded={expanded}
                className={`ui-plain-button ${styles.branchHeader}`}
            >
                {/* The disclosure arrow and the "Object" / "Array(n)" annotation are
                    the viewer talking about the data, not part of it, so they take
                    the chrome's muted ink rather than a `--syntax-*` role. */}
                {expanded ? <ChevronDown size={14} className={styles.disclosureIcon} /> : <ChevronRight size={14} className={styles.disclosureIcon} />}
                <span className="vw-syn-key">{label}:</span>
                <span className={styles.branchType}>
                    {isArray ? `Array(${(displayData as unknown[]).length})` : 'Object'}
                </span>
            </button>
            {expanded && (
                <div className={`vw-tree-children ${styles.branchChildren}`}>
                    {Object.entries(displayData as object).map(([key, val]) => (
                        <JsonNode key={key} label={key} data={val} />
                    ))}
                </div>
            )}
        </div>
    );
};

export default UnityStructureView;
