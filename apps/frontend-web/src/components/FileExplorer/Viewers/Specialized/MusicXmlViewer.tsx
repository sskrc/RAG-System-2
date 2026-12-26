import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle } from 'lucide-react';
import JSZip from 'jszip';
import ScoreView from '../Audio/ScoreView';
import ScoreTabs, { type ScoreTab } from '../Audio/ScoreTabs';
import ScorePlayback from '../Audio/ScorePlayback';
import TextEditor from '../Code/TextEditor';
import type { TextChangeMeta } from '../Code/CollaborativeMonacoEditor';
import { useTextFileSave } from '../Code/useTextFileSave';
import type { ViewerBytesProps, ViewerFileProps } from '../Registry';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import styles from './MusicXmlViewer.module.css';
import { useContentUrl } from '../Common/ShareContext';

const decodeUtf8 = (buffer: ArrayBuffer) => new TextDecoder('utf-8').decode(buffer).replace(/^\uFEFF/, '');

const normalizeZipPath = (path: string) => path.replace(/^\/+/, '').replace(/\\/g, '/');

const findZipFileCaseInsensitive = (zip: JSZip, path: string) => {
    const normalized = normalizeZipPath(path);
    return zip.file(normalized) ||
        Object.values(zip.files).find(file => !file.dir && file.name.toLowerCase() === normalized.toLowerCase()) ||
        null;
};

const getMusicXmlPathFromContainer = async (zip: JSZip) => {
    const container = findZipFileCaseInsensitive(zip, 'META-INF/container.xml');
    if (!container) return null;

    const containerText = await container.async('text');
    const doc = new DOMParser().parseFromString(containerText, 'application/xml');
    const rootFiles = Array.from(doc.getElementsByTagName('rootfile'));
    const rootFile = rootFiles.find(el => el.getAttribute('media-type') === 'application/vnd.recordare.musicxml+xml') ||
        rootFiles.find(el => el.getAttribute('media-type') === 'application/vnd.recordare.musicxml') ||
        rootFiles[0];

    return rootFile?.getAttribute('full-path') || null;
};

const extractMusicXmlFromMxl = async (buffer: ArrayBuffer) => {
    const zip = await JSZip.loadAsync(buffer);
    const containerPath = await getMusicXmlPathFromContainer(zip);
    const scoreFile = containerPath ? findZipFileCaseInsensitive(zip, containerPath) : null;

    const fallbackFile = scoreFile || Object.values(zip.files).find(file => {
        const lower = file.name.toLowerCase();
        return !file.dir && lower.endsWith('.xml') && !lower.startsWith('meta-inf/');
    });

    if (!fallbackFile) {
        throw new Error('No MusicXML score was found inside the MXL archive.');
    }

    return fallbackFile.async('text');
};

/** The score's MusicXML: the file's text, or the score inside an `.mxl` archive. */
const normalizeMusicXmlSource = async (filename: string, data: ArrayBuffer) => {
    const xmlText = filename.toLowerCase().endsWith('.mxl') ? await extractMusicXmlFromMxl(data) : decodeUtf8(data);
    return xmlText.replace(/^\uFEFF/, '');
};

interface MusicXmlViewerProps extends ViewerFileProps, ViewerBytesProps {
    readOnly?: boolean;
    onDirtyStateChange?: (dirty: boolean) => void;
    registerSaveHandler?: (handler: () => Promise<boolean>) => () => void;
}

const MusicXmlViewer: React.FC<MusicXmlViewerProps> = ({
    fileUuid,
    filename,
    shareToken,
    bytes,
    readOnly = false,
    onDirtyStateChange,
    registerSaveHandler,
}) => {
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const { t } = useTranslation();
    const [viewMode, setViewMode] = useState<ScoreTab>('score');
    const [xmlData, setXmlData] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    // The CODE tab saves like the text editor does (PA-190). `.mxl` is a zip -
    // the XML shown is the one inside it and cannot be written back as the
    // file - so it stays read-only, as it does on a share link and for bytes
    // in hand (the payload of a `.gz`, which is not the file either).
    const codeEditable = !readOnly && !bytes && !/\.mxl$/i.test(filename) && Boolean(fileUuid);
    const { loaded, changed } = useTextFileSave({
        fileUuid,
        editable: codeEditable,
        onDirtyStateChange,
        registerSaveHandler,
        label: 'MusicXML',
    });

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        const fetchData = async () => {
            setLoading(true);
            setError(null);
            try {
                const source = bytes
                    ? bytes.slice().buffer
                    : await (await apiFetch(contentUrl, { signal })).arrayBuffer();
                if (signal.aborted) return;

                const xmlText = await normalizeMusicXmlSource(filename, source);
                if (signal.aborted) return;

                setXmlData(xmlText);
                loaded(xmlText);
            } catch (e) {
                if (signal.aborted) return;
                console.error('Failed to fetch MusicXML data:', e);
                setXmlData(null);
                setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!signal.aborted) setLoading(false);
            }
        };

        fetchData();
        return () => controller.abort();
    }, [filename, bytes, loaded, contentUrl]);

    const handleContentChange = (newVal: string, meta?: TextChangeMeta) => {
        setXmlData(newVal);
        changed(newVal, meta);
    };

    if (loading) {
        return (
            <StatusPane tone="loading">{t('preview.specialized.musicXmlLoading')}</StatusPane>
        );
    }

    if (error || xmlData === null) {
        return (
            <div className="status-pane status-pane--filled status-pane--stacked status-pane--padded status-pane--error">
                <AlertCircle size={36} />
                <strong>{t('preview.musicXmlLoadFailed')}</strong>
                <span className={styles.errorDetail}>{error}</span>
            </div>
        );
    }

    return (
        <ScoreTabs active={viewMode} onChange={setViewMode}>
            {viewMode === 'score' && <ScoreView xmlContent={xmlData} />}
            {viewMode === 'daw' && (
                <ScorePlayback musicXml={xmlData} filename={filename} fileUuid={fileUuid} shareToken={shareToken} />
            )}
            {viewMode === 'code' && (
                <TextEditor
                    value={xmlData}
                    onChange={handleContentChange}
                    filename={filename}
                    fileUuid={fileUuid}
                    readOnly={!codeEditable}
                />
            )}
        </ScoreTabs>
    );
};

export default MusicXmlViewer;
