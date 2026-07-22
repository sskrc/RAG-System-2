import React, { useCallback, useState, useMemo, useEffect } from 'react';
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

export const UnityStructureView: React.FC<UnityStructureViewProps> = ({ value, filename }) => {
    const { t } = useTranslation();
    const [parsedData, setParsedData] = useState<UnityObject[]>([]);
    const [selectedId, setSelectedId] = useState<string | null>(null);

    const ext = filename.split('.').pop()?.toLowerCase() || '';

    const parseUnityYaml = useCallback((text: string) => {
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
        setParsedData(objects);
    }, []);

    useEffect(() => {
        if (value) {
            parseUnityYaml(value);
        }
    }, [parseUnityYaml, value]);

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
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', opacity: 0.5, gap: '12px', height: '100%', color: '#ccc', background: '#1e1e1e' }}>
                <Database size={48} />
                <div style={{ textAlign: 'center' }}>
                    <p style={{ fontWeight: 600 }}>{t('preview.specialized.unityNoObjects')}</p>
                    <p style={{ fontSize: '12px' }}>{t('preview.specialized.unityInvalid')}</p>
                </div>
            </div>
        );
    }

    return (
        <div style={{ display: 'flex', height: '100%', background: '#1e1e1e', color: '#ccc', overflow: 'hidden', width: '100%' }}>
            {/* Sidebar: Hierarchy or Object List */}
            <div style={{ width: '300px', borderRight: '1px solid #333', overflowY: 'auto', padding: '12px' }}>
                {hierarchy ? (
                    <>
                        <div style={{ fontSize: '12px', fontWeight: 600, marginBottom: '8px', opacity: 0.8, display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <TreePalm size={14} /> {t('preview.specialized.hierarchy')}
                        </div>
                        <div style={{ paddingLeft: '8px' }}>
                            {hierarchy.map((node: any) => (
                                <HierarchyNode key={node.id} node={node} onSelect={setSelectedId} selectedId={selectedId} depth={0} />
                            ))}
                        </div>
                    </>
                ) : (
                    <>
                        <div style={{ fontSize: '12px', fontWeight: 600, marginBottom: '8px', opacity: 0.8 }}>{t('preview.specialized.objects')}</div>
                        {parsedData.map((obj: UnityObject) => (
                            <div
                                key={obj.id}
                                onClick={() => setSelectedId(obj.id)}
                                style={{ padding: '4px 8px', cursor: 'pointer', background: selectedId === obj.id ? '#3d3d3d' : 'none', borderRadius: '4px', fontSize: '12px' }}
                            >
                                {obj.name} <span style={{ opacity: 0.4, fontSize: '10px' }}>({obj.classId})</span>
                            </div>
                        ))}
                    </>
                )}
            </div>

            {/* Inspector */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '24px', background: '#252526' }}>
                {selectedObject ? (
                    <div>
                        <div style={{ marginBottom: '16px', borderBottom: '1px solid #3d3d3d', paddingBottom: '12px' }}>
                            <h2 style={{ fontSize: '18px', fontWeight: 600, color: '#fff' }}>{selectedObject.name}</h2>
                            <div style={{ fontSize: '11px', opacity: 0.6 }}>{t('preview.specialized.id')}: {selectedObject.id} • {t('preview.specialized.class')}: {UNITY_CLASSES[selectedObject.classId] || t('common.unknown')} ({selectedObject.classId})</div>
                        </div>
                        <div style={{ fontSize: '12px', background: '#1e1e1e', padding: '16px', borderRadius: '8px', border: '1px solid #333' }}>
                            <JsonNode data={selectedObject.data} label="data" isRoot={true} />
                        </div>
                    </div>
                ) : (
                    <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#666', flexDirection: 'column', gap: '12px' }}>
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
        <div style={{ marginLeft: depth > 0 ? '12px' : 0 }}>
            <div
                onClick={() => onSelect(node.id)}
                style={{
                    padding: '2px 8px',
                    cursor: 'pointer',
                    background: isSelected ? '#3d3d3d' : 'none',
                    borderRadius: '4px',
                    fontSize: '12px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px'
                }}
            >
                {node.children.length > 0 && (
                    <span onClick={(e) => { e.stopPropagation(); setExpanded(!expanded); }} style={{ width: '12px', fontSize: '10px', transition: 'transform 0.2s', transform: expanded ? 'rotate(90deg)' : 'none', display: 'inline-block' }}>▶</span>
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
            <div style={{ display: 'flex', gap: '8px', paddingLeft: '16px', margin: '2px 0' }}>
                <span style={{ color: '#9cdcfe', fontSize: '11px' }}>{label}:</span>
                <span style={{ color: typeof data === 'string' ? '#ce9178' : '#b5cea8', fontSize: '11px', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                    {typeof data === 'string' ? `"${data}"` : String(data)}
                </span>
            </div>
        );
    }

    return (
        <div style={{ margin: '2px 0' }}>
            <div
                onClick={() => setExpanded(!expanded)}
                style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}
            >
                {expanded ? <ChevronDown size={14} style={{ color: '#888' }} /> : <ChevronRight size={14} style={{ color: '#888' }} />}
                <span style={{ color: '#9cdcfe', fontSize: '11px' }}>{label}:</span>
                <span style={{ color: '#888', fontSize: '10px' }}>
                    {isArray ? `Array(${displayData.length})` : 'Object'}
                </span>
            </div>
            {expanded && (
                <div style={{ borderLeft: '1px solid #444', marginLeft: '7px', paddingLeft: '8px', marginTop: '2px' }}>
                    {Object.entries(displayData).map(([key, val]) => (
                        <JsonNode key={key} label={key} data={val} />
                    ))}
                </div>
            )}
        </div>
    );
};

export default UnityStructureView;
