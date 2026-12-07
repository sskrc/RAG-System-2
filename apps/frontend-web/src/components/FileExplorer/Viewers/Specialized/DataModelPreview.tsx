import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Database, FileJson, Network, PenTool, Sigma, Table2 } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import RawText from './hobbyData/RawText';
import { useParsedFile } from './hobbyData/useParsedFile';
import { matFlavor, matV73Description, readMatV4 } from './dataModel/mat';
import { readMatV5, type MatFile } from './matFile/matV5';
import { readLmdb, type LmdbFile } from './dataModel/lmdb';
import { readPbi, type PbiFile } from './dataModel/pbix';
import { readQvd, type QvdTable } from './dataModel/qvd';
import { readRFile, type RFile } from './dataModel/rdata';
import { readTldr, type TlDoc } from './dataModel/tldr';
import { readUml, type UmlModel } from './dataModel/uml';
import LmdbView from './dataModel/LmdbView';
import MatView from './dataModel/MatView';
import PbixView from './dataModel/PbixView';
import QvdView from './dataModel/QvdView';
import RDataView from './dataModel/RDataView';
import TldrView from './dataModel/TldrView';
import UmlView from './dataModel/UmlView';

// Data and model files that are read for what they hold: a tldraw drawing, a UML model (XMI, StarUML),
// an LMDB data file, R serializations, MATLAB MAT-files (Level 4 and 5), Power BI reports and Qlik QVD tables.
// Each is parsed in the browser (dataModel/) and shown in its own way; the text formats also offer the file as written.

interface DataModelPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

type Opened =
    | { kind: 'tldr'; doc: TlDoc; text: string }
    | { kind: 'uml'; model: UmlModel; text: string }
    | { kind: 'lmdb'; db: LmdbFile }
    | { kind: 'r'; file: RFile }
    | { kind: 'mat'; file: MatFile }
    | { kind: 'mat73'; description: string }
    | { kind: 'pbi'; file: PbiFile }
    | { kind: 'qvd'; table: QvdTable };

function decodeText(b: Uint8Array): string {
    const s = b.length >= 2 && b[0] === 0xff && b[1] === 0xfe ? new TextDecoder('utf-16le').decode(b) : new TextDecoder('utf-8').decode(b);
    return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

function open(bytes: Uint8Array, filename: string): Opened {
    const ext = (filename.split('.').pop() ?? '').toLowerCase();
    switch (ext) {
        case 'tldr': {
            const text = decodeText(bytes);
            return { kind: 'tldr', doc: readTldr(text), text };
        }
        case 'xmi': case 'uml': case 'mdj': {
            const text = decodeText(bytes);
            return { kind: 'uml', model: readUml(text), text };
        }
        case 'lmdb': case 'mdb': return { kind: 'lmdb', db: readLmdb(bytes) };
        case 'rdata': case 'rds': case 'rda': return { kind: 'r', file: readRFile(bytes) };
        case 'mat': {
            const flavor = matFlavor(bytes.subarray(0, 65536));
            if (flavor === 'v5') return { kind: 'mat', file: readMatV5(bytes) };
            if (flavor === 'v4') return { kind: 'mat', file: readMatV4(bytes) };
            if (flavor === 'v73') return { kind: 'mat73', description: matV73Description(bytes) };
            throw new Error('format');
        }
        case 'pbix': case 'pbit': return { kind: 'pbi', file: readPbi(bytes) };
        case 'qvd': return { kind: 'qvd', table: readQvd(bytes) };
        default: throw new Error('format');
    }
}

const KNOWN_ERRORS = new Set(['empty', 'format', 'large']);

type Tab = 'view' | 'raw';

const DataModelPreview: React.FC<DataModelPreviewProps> = (props) => {
    const { t } = useTranslation();
    const state = useParsedFile<Opened>(props, open);
    const [tab, setTab] = useState<Tab>('view');
    const rawText = state.status === 'ready' && (state.data.kind === 'tldr' || state.data.kind === 'uml') ? state.data.text : null;
    const decode = useCallback(() => rawText ?? '', [rawText]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') {
        return <StatusPane tone="error">{KNOWN_ERRORS.has(state.code) ? t(`preview.dataModel.errors.${state.code}`) : state.message}</StatusPane>;
    }
    const d = state.data;
    let icon = <Database size={16} />;
    let note = '';
    let body: React.ReactNode = null;
    switch (d.kind) {
        case 'tldr':
            icon = <PenTool size={16} />;
            note = t('preview.dataModel.tldr.stats', { shapes: d.doc.shapeCount.toLocaleString(), pages: d.doc.pages.length });
            body = <TldrView doc={d.doc} />;
            break;
        case 'uml':
            icon = <Network size={16} />;
            note = `${d.model.name ? `${d.model.name} · ` : ''}${t('preview.dataModel.uml.format', { format: d.model.format })}`;
            body = <UmlView model={d.model} />;
            break;
        case 'lmdb':
            icon = <Database size={16} />;
            note = t('preview.dataModel.lmdb.stats', { n: d.db.main.entries.toLocaleString(), dbs: d.db.databases.length });
            body = <LmdbView db={d.db} />;
            break;
        case 'r':
            icon = <FileJson size={16} />;
            note = t(d.file.kind === 'rdata' ? 'preview.dataModel.r.statsRdata' : 'preview.dataModel.r.statsRds', { n: d.file.objects.length });
            body = <RDataView file={d.file} />;
            break;
        case 'mat':
            icon = <Sigma size={16} />;
            note = t('preview.dataModel.mat.stats', { n: d.file.variables.length });
            body = <MatView file={d.file} />;
            break;
        case 'mat73':
            icon = <Sigma size={16} />;
            body = <StatusPane tone="info">{t('preview.dataModel.mat.v73', { description: d.description })}</StatusPane>;
            break;
        case 'pbi':
            icon = <Table2 size={16} />;
            note = t('preview.dataModel.pbix.stats', { pages: d.file.pages.length, tables: d.file.tables.length });
            body = <PbixView file={d.file} />;
            break;
        case 'qvd':
            icon = <Table2 size={16} />;
            note = t('preview.dataModel.qvd.stats', { records: d.table.records.toLocaleString(), fields: d.table.fields.length });
            body = <QvdView table={d.table} />;
            break;
    }
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                {icon}
                <span className="vw-bar-title">{props.filename}</span>
                <span className="vw-bar-note">{note}</span>
                {rawText !== null && (
                    <div className="vw-bar-actions">
                        <ViewModeTabs
                            active={tab}
                            onChange={setTab}
                            items={[
                                { key: 'view', label: t('preview.dataModel.view') },
                                { key: 'raw', label: t('preview.dataModel.raw') },
                            ]}
                        />
                    </div>
                )}
            </div>
            {tab === 'raw' && rawText !== null ? <RawText decode={decode} /> : body}
        </div>
    );
};

export default DataModelPreview;
