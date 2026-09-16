import React, { useState, useMemo } from 'react';
import yaml from 'js-yaml';
import { TreePalm, Boxes, Settings, Database } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, ChevronDown } from 'lucide-react';

interface UnityObject {
    id: string;
    classId: string;
    data: any;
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

                const data = yaml.load(yamlContent) as any;
                const key = Object.keys(data || {})[0];
                if (!key) return;
                const actualData = data[key];

                let name = actualData?.m_Name;
                if (!name) {
                    // For some objects like Prefabs, name might be in a different place
                    if (actualData?.m_RootOrder !== undefined) {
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

export const UnityStructureView: React.FC<UnityStructureViewProps> = ({ value, filename }) => {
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
            childrenMap[String(t.id)] = children.map((c: any) => String(c.fileID)).filter(Boolean);
            childrenMap[String(t.id)].forEach((childId: string) => {
                parentMap[childId] = String(t.id);
            });
        });

        const rootTransforms = transforms.filter((t: UnityObject) => !parentMap[String(t.id)]);

        const renderNode = (tId: string): any => {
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
            <div className="status-pane status-pane--filled status-pane--stacked" style={{ flex: 1 }}>
                <Database size={48} />
                <div style={{ textAlign: 'center' }}>
                    <p style={{ fontWeight: 'var(--weight-semibold)' }}>{t('preview.specialized.unityNoObjects')}</p>
                    <p style={{ fontSize: 'var(--text-2)' }}>{t('preview.specialized.unityInvalid')}</p>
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
                        <div style={{ paddingLeft: 'var(--space-4)' }}>
                            {hierarchy.map((node: any) => (
                                <HierarchyNode key={node.id} node={node} onSelect={setSelectedId} selectedId={selectedId} depth={0} />
                            ))}
                        </div>
                    </>
                ) : (
                    <>
                        <div className="vw-section">{t('preview.specialized.objects')}</div>
                        {parsedData.map((obj: UnityObject) => (
                            <div
                                key={obj.id}
                                onClick={() => setSelectedId(obj.id)}
                                className={`vw-row${selectedId === obj.id ? ' is-active' : ''}`}
                            >
                                <span className="vw-row-name">{obj.name}</span>
                                <span className="vw-row-count">({obj.classId})</span>
                            </div>
                        ))}
                    </>
                )}
            </div>

            {/* Inspector */}
            <div className="vw-scroll" style={{ flex: 1, overflowY: 'auto', padding: 'var(--space-8)' }}>
                {selectedObject ? (
                    <div>
                        <div style={{ marginBottom: 'var(--space-6)', borderBottom: '1px solid var(--border-color)', paddingBottom: 'var(--space-5)' }}>
                            <h2 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)' }}>{selectedObject.name}</h2>
                            <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>{t('preview.specialized.id')}: {selectedObject.id} • {t('preview.specialized.class')}: {UNITY_CLASSES[selectedObject.classId] || t('common.unknown')} ({selectedObject.classId})</div>
                        </div>
                        {/* `--bar-sunken` over `.vw-card`'s own fill: the property block
                            is a well cut into the inspector, not a card laid on it,
                            and `--surface-color` would put it a step ABOVE the
                            surface it is recessed into. */}
                        <div className="vw-card" style={{ fontSize: 'var(--text-2)', background: 'var(--bar-sunken)' }}>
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

const HierarchyNode = ({ node, onSelect, selectedId, depth }: { node: any, onSelect: (id: string) => void, selectedId: string | null, depth: number }) => {
    const [expanded, setExpanded] = useState(true);
    const isSelected = selectedId === node.id;

    return (
        <div>
            <div
                onClick={() => onSelect(node.id)}
                className={`vw-row${isSelected ? ' is-active' : ''}`}
            >
                {node.children.length > 0 && (
                    <span onClick={(e) => { e.stopPropagation(); setExpanded(!expanded); }} style={{ width: '12px', fontSize: 'var(--text-1)', transition: 'transform var(--duration-base)', transform: expanded ? 'rotate(90deg)' : 'none', display: 'inline-block' }}>▶</span>
                )}
                {node.children.length === 0 && <span style={{ width: '12px' }} />}
                <Boxes size={12} style={{ opacity: 0.6 }} />
                <span className="vw-row-name">{node.name}</span>
            </div>
            {/* The indent used to be a per-level `margin-left` on this wrapper;
                `.vw-tree-children` carries both the step and the guide line the
                rest of the viewers' trees draw, so `depth` now only decides how
                deep the recursion goes. */}
            {expanded && node.children.length > 0 && (
                <div className="vw-tree-children">
                    {node.children.map((child: any) => (
                        <HierarchyNode key={child.id} node={child} onSelect={onSelect} selectedId={selectedId} depth={depth + 1} />
                    ))}
                </div>
            )}
        </div>
    );
};

const JsonNode: React.FC<{ data: any, label: string, isRoot?: boolean }> = ({ data, label, isRoot }) => {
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
            <div style={{ display: 'flex', gap: 'var(--space-4)', paddingLeft: 'var(--space-6)', margin: 'var(--space-1) 0' }}>
                <span className="vw-syn-key">{label}:</span>
                <span className={typeof data === 'string' ? 'vw-syn-string' : 'vw-syn-number'} style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                    {typeof data === 'string' ? `"${data}"` : String(data)}
                </span>
            </div>
        );
    }

    return (
        <div style={{ margin: 'var(--space-1) 0' }}>
            <div
                onClick={() => setExpanded(!expanded)}
                style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', cursor: 'pointer' }}
            >
                {/* The disclosure arrow and the "Object" / "Array(n)" annotation are
                    the viewer talking about the data, not part of it, so they take
                    the chrome's muted ink rather than a `--syntax-*` role. */}
                {expanded ? <ChevronDown size={14} style={{ color: 'var(--text-muted)' }} /> : <ChevronRight size={14} style={{ color: 'var(--text-muted)' }} />}
                <span className="vw-syn-key">{label}:</span>
                <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-1)' }}>
                    {isArray ? `Array(${displayData.length})` : 'Object'}
                </span>
            </div>
            {expanded && (
                <div className="vw-tree-children" style={{ marginTop: 'var(--space-1)' }}>
                    {Object.entries(displayData).map(([key, val]) => (
                        <JsonNode key={key} label={key} data={val} />
                    ))}
                </div>
            )}
        </div>
    );
};

export default UnityStructureView;
