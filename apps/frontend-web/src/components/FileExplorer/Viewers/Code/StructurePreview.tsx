import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight } from 'lucide-react';
import * as TOML from 'smol-toml';
import yaml from 'js-yaml';
import JSON5 from 'json5';
import StatusPane from '../../../common/StatusPane';
import type { EditorPreviewProps } from './editorPreviews';
import styles from './StructurePreview.module.css';

type StructuredData = null | string | number | boolean | StructuredData[] | { [key: string]: StructuredData };
type StructuredRecord = Record<string, StructuredData>;

export type StructureFormat = 'json' | 'json5' | 'toml' | 'ini' | 'toon' | 'list' | 'yaml' | 'xml';

/** The file names the keys: without a prototype, `__proto__` and `constructor` are keys like any other. */
const emptyRecord = (): StructuredRecord => Object.create(null) as StructuredRecord;

const parseIni = (value: string): StructuredRecord => {
    const result = emptyRecord();
    let currentSection: StructuredRecord = result;
    for (const line of value.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith(';') || trimmed.startsWith('#')) continue;
        if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
            const section = emptyRecord();
            result[trimmed.substring(1, trimmed.length - 1)] = section;
            currentSection = section;
        } else {
            const [key, ...vals] = trimmed.split('=');
            if (key) currentSection[key.trim()] = vals.join('=').trim();
        }
    }
    return result;
};

const parseToon = (value: string): StructuredRecord => {
    const result = emptyRecord();
    for (const line of value.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
        const parts = trimmed.split(':');
        if (parts.length >= 2) result[parts[0].trim()] = parts.slice(1).join(':').trim();
    }
    return result;
};

const parseXml = (value: string): StructuredData => {
    const xmlDoc = new DOMParser().parseFromString(value, 'text/xml');
    if (xmlDoc.getElementsByTagName('parsererror').length > 0) return null;
    const parseNode = (node: Node): StructuredData => {
        if (node.nodeType === 3) return node.nodeValue?.trim() || null;
        if (node.nodeType !== 1) return null;
        const el = node as Element;
        const obj = emptyRecord();
        for (let i = 0; i < el.attributes.length; i++) {
            const attr = el.attributes[i];
            obj[`@${attr.name}`] = attr.value;
        }
        let textContent = '';
        let hasElements = false;
        for (let i = 0; i < el.childNodes.length; i++) {
            const child = el.childNodes[i];
            if (child.nodeType === 1) {
                hasElements = true;
                const name = child.nodeName;
                const parsed = parseNode(child);
                if (obj[name]) {
                    const existing = obj[name];
                    obj[name] = Array.isArray(existing) ? [...existing, parsed] : [existing, parsed];
                } else {
                    obj[name] = parsed;
                }
            } else if (child.nodeType === 3) {
                textContent += child.nodeValue?.trim() || '';
            }
        }
        if (!hasElements && Object.keys(obj).length === 0) return textContent || '';
        if (textContent) obj['#text'] = textContent;
        return obj;
    };
    return { [xmlDoc.documentElement.nodeName]: parseNode(xmlDoc.documentElement) };
};

/** The text as a tree, or null when it does not parse as `format`. */
const parseStructure = (value: string, format: StructureFormat): StructuredData | undefined => {
    try {
        switch (format) {
            case 'json': return JSON.parse(value);
            case 'json5': return JSON5.parse(value);
            case 'toml': return TOML.parse(value) as StructuredData;
            case 'ini': return parseIni(value);
            case 'toon': return parseToon(value);
            case 'list': return value.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
            case 'yaml': return yaml.load(value) as StructuredData;
            case 'xml': return parseXml(value);
        }
    } catch {
        return null;
    }
};

const JsonNode: React.FC<{ data: StructuredData | unknown, label: string, isRoot?: boolean }> = ({ data, label, isRoot }) => {
    const [expanded, setExpanded] = useState(isRoot || false);
    const isObject = data !== null && typeof data === 'object';
    const isArray = Array.isArray(data);

    // The spans below name the ROLE each piece of the tree plays and never a
    // color. What they replace was VS Code Dark+ written out literally - the
    // key in #9cdcfe, strings in #ce9178, everything else in #b5cea8, the
    // collapsible header in #569cd6 - which is what kept this tree unreadable
    // on anything but a near-black ground.
    if (!isObject) {
        return (
            <div className={styles.jsonLeaf}>
                <span className="vw-syn-key">{label}:</span>
                <span className={typeof data === 'string' ? 'vw-syn-string' : 'vw-syn-number'}>
                    {typeof data === 'string' ? `"${data}"` : String(data)}
                </span>
            </div>
        );
    }

    return (
        <div className={styles.jsonBranch}>
            {/* The keyword color is on the row rather than on the chevron so
                the icon picks it up through `currentColor`, which is how it
                already worked. */}
            <button
                type="button"
                onClick={() => setExpanded(!expanded)}
                aria-expanded={expanded}
                className={`ui-plain-button vw-syn-keyword ${styles.jsonBranchHeader}`}
            >
                {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span className="vw-syn-key">{label}:</span>
                {/* "Object" / "Array(3)" is this viewer annotating the data,
                    not anything the file says, so it is arguably chrome and a
                    later reader could reasonably reach for --text-muted. It
                    takes the syntax family's dim role instead because it sits
                    inside ink that family owns, and an app grey dropped into a
                    code listing is the mixture this pass is undoing. */}
                <span className={`vw-syn-comment ${styles.jsonContainerType}`}>
                    {isArray ? `Array(${data.length})` : 'Object'}
                </span>
            </button>
            {expanded && (
                <div className="vw-tree-children">
                    {Object.entries(data as Record<string, unknown>).map(([key, val]) => (
                        <JsonNode key={key} label={key} data={val} />
                    ))}
                </div>
            )}
        </div>
    );
};

/**
 * Structured text (JSON, JSON5, TOML, INI, TOON, a list, YAML, XML) as a
 * tree, beside the editor. A structure tree is a code listing, not app text:
 * `.vw-code` carries the mono face and `--syntax-plain` as its ink, and the
 * ground is `--code-bg` - the same ground the editor beside it sits on.
 */
const StructurePreview: React.FC<EditorPreviewProps & { format: StructureFormat }> = ({ value, format }) => {
    const { t } = useTranslation();
    const data = useMemo(() => parseStructure(value, format), [value, format]);
    if (data === null || data === undefined) {
        return <StatusPane tone="error">{t('preview.invalidDataStructure')}</StatusPane>;
    }
    return (
        <div className={`vw-code ${styles.structurePane}`}>
            <JsonNode data={data} label="root" isRoot={true} />
        </div>
    );
};

export default StructurePreview;
