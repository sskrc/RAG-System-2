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
            <div className="status-pane status-pane--filled status-pane--stacked" style={{ flex: 1, opacity: 0.5 }}>
                <Database size={48} />
                <div style={{ textAlign: 'center' }}>
                    <p style={{ fontWeight: 'var(--weight-semibold)' }}>{t('preview.specialized.unityNoObjects')}</p>
                    <p style={{ fontSize: 'var(--text-2)' }}>{t('preview.specialized.unityInvalid')}</p>
                </div>
            </div>
        );
    }

    return (
        <div style={{ display: 'flex', height: '100%', background: '#1e1e1e', color: '#ccc', overflow: 'hidden', width: '100%' }}>
            {/* Sidebar: Hierarchy or Object List */}
            <div style={{ width: '300px', borderRight: '1px solid #333', overflowY: 'auto', padding: 'var(--space-5)' }}>
                {hierarchy ? (
                    <>
                        <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-4)', opacity: 0.8, display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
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
                        <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-4)', opacity: 0.8 }}>{t('preview.specialized.objects')}</div>
                        {parsedData.map((obj: UnityObject) => (
                            <div
                                key={obj.id}
                                onClick={() => setSelectedId(obj.id)}
                                style={{ padding: 'var(--space-2) var(--space-4)', cursor: 'pointer', background: selectedId === obj.id ? '#3d3d3d' : 'none', borderRadius: 'var(--radius-1)', fontSize: 'var(--text-2)' }}
                            >
                                {obj.name} <span style={{ opacity: 0.4, fontSize: 'var(--text-1)' }}>({obj.classId})</span>
                            </div>
                        ))}
                    </>
                )}
            </div>

            {/* Inspector */}
            <div style={{ flex: 1, overflowY: 'auto', padding: 'var(--space-8)', background: '#252526' }}>
                {selectedObject ? (
                    <div>
                        <div style={{ marginBottom: 'var(--space-6)', borderBottom: '1px solid #3d3d3d', paddingBottom: 'var(--space-5)' }}>
                            <h2 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', color: '#fff' }}>{selectedObject.name}</h2>
                            <div style={{ fontSize: 'var(--text-2)', opacity: 0.6 }}>{t('preview.specialized.id')}: {selectedObject.id} • {t('preview.specialized.class')}: {UNITY_CLASSES[selectedObject.classId] || t('common.unknown')} ({selectedObject.classId})</div>
                        </div>
                        <div style={{ fontSize: 'var(--text-2)', background: '#1e1e1e', padding: 'var(--space-6)', borderRadius: 'var(--radius-2)', border: '1px solid #333' }}>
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
        <div style={{ marginLeft: depth > 0 ? 'var(--space-5)' : 0 }}>
            <div
                onClick={() => onSelect(node.id)}
                style={{
                    padding: 'var(--space-1) var(--space-4)',
                    cursor: 'pointer',
                    background: isSelected ? '#3d3d3d' : 'none',
                    borderRadius: 'var(--radius-1)',
                    fontSize: 'var(--text-2)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 'var(--space-2)'
                }}
            >
                {node.children.length > 0 && (
                    <span onClick={(e) => { e.stopPropagation(); setExpanded(!expanded); }} style={{ width: '12px', fontSize: 'var(--text-1)', transition: 'transform var(--duration-base)', transform: expanded ? 'rotate(90deg)' : 'none', display: 'inline-block' }}>▶</span>
                )}
                {node.children.length === 0 && <span style={{ width: '12px' }} />}
                <Boxes size={12} style={{ opacity: 0.6 }} />
                {node.name}
            </div>
            {expanded && node.children.length > 0 && (
                <div>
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
                <span style={{ color: '#9cdcfe', fontSize: 'var(--text-2)' }}>{label}:</span>
                <span style={{ color: typeof data === 'string' ? '#ce9178' : '#b5cea8', fontSize: 'var(--text-2)', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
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
                {expanded ? <ChevronDown size={14} style={{ color: '#888' }} /> : <ChevronRight size={14} style={{ color: '#888' }} />}
                <span style={{ color: '#9cdcfe', fontSize: 'var(--text-2)' }}>{label}:</span>
                <span style={{ color: '#888', fontSize: 'var(--text-1)' }}>
                    {isArray ? `Array(${displayData.length})` : 'Object'}
                </span>
            </div>
            {expanded && (
                <div style={{ borderLeft: '1px solid #444', marginLeft: 'var(--space-3)', paddingLeft: 'var(--space-4)', marginTop: 'var(--space-1)' }}>
                    {Object.entries(displayData).map(([key, val]) => (
                        <JsonNode key={key} label={key} data={val} />
                    ))}
                </div>
            )}
        </div>
    );
};

export default UnityStructureView;
