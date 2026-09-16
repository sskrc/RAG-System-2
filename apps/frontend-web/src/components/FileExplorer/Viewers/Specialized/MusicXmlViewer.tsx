import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Music, Code, Play } from 'lucide-react';
import JSZip from 'jszip';
import ViewModeTabs from '../Common/ViewModeTabs';
import ScoreView from '../Audio/ScoreView';
import TextEditor from '../Code/TextEditor';
import type { ViewerProps } from '../Registry';
import { buildContentUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';

const MidiDAWPlayer = React.lazy(() => import('../Audio/MidiDAWPlayer'));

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

const normalizeMusicXmlSource = async (filename: string, data: string | ArrayBuffer) => {
    const isMxl = filename.toLowerCase().endsWith('.mxl');

    if (typeof data === 'string') {
        return {
            xmlText: data.replace(/^\uFEFF/, ''),
            playbackFilename: filename.replace(/\.(mxl|xml|musicxml)$/i, '.musicxml')
        };
    }

    const xmlText = isMxl ? await extractMusicXmlFromMxl(data) : decodeUtf8(data);
    return {
        xmlText: xmlText.replace(/^\uFEFF/, ''),
        playbackFilename: filename.replace(/\.(mxl|xml|musicxml)$/i, '.musicxml')
    };
};

const MusicXmlViewer: React.FC<ViewerProps> = ({
    fileUuid,
    filename,
    shareToken,
    shareSubPath,
    initialTick = 0,
    initialData
}) => {
    const { t } = useTranslation();
    const [viewMode, setViewMode] = useState<'score' | 'daw' | 'code'>('score');
    const [content, setContent] = useState<string | null>(null);
    const [xmlData, setXmlData] = useState<string | null>(typeof initialData === 'string' ? initialData : null);
    const [playbackFilename, setPlaybackFilename] = useState(filename);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let dead = false;
        const fetchData = async () => {
            setLoading(true);
            setError(null);
            try {
                let source: string | ArrayBuffer;

                if (initialData) {
                    source = initialData;
                } else {
                    const fetchUrl = buildContentUrl(fileUuid, shareToken);

                    const res = await apiFetch(fetchUrl);
                    if (dead) return;
                    source = await res.arrayBuffer();
                }

                const normalized = await normalizeMusicXmlSource(filename, source);
                if (dead) return;

                setXmlData(normalized.xmlText);
                setContent(normalized.xmlText);
                setPlaybackFilename(normalized.playbackFilename);
            } catch (e) {
                console.error('Failed to fetch MusicXML data:', e);
                if (!dead) {
                    setXmlData(null);
                    setContent(null);
                    setError(e instanceof Error ? e.message : String(e));
                }
            } finally {
                if (!dead) setLoading(false);
            }
        };

        fetchData();
        return () => { dead = true; };
    }, [fileUuid, filename, shareToken, initialData]);

    const handleContentChange = (newVal: string) => {
        setContent(newVal);
        setXmlData(newVal);
        setPlaybackFilename(filename.replace(/\.(mxl|xml|musicxml)$/i, '.musicxml'));
    };

    if (loading) {
        return (
            <StatusPane tone="loading">{t('preview.specialized.musicXmlLoading')}</StatusPane>
        );
    }

    if (error) {
        return (
            <div className="status-pane status-pane--filled status-pane--stacked status-pane--padded status-pane--error">
                <AlertCircle size={36} />
                <strong>{t('preview.musicXmlLoadFailed', 'MusicXMLを読み込めませんでした')}</strong>
                <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>{error}</span>
            </div>
        );
    }

    return (
        <div className="vw-shell">
            {/* No `.vw-bar-tabs` wrapper: the tab group carries its own
                `margin-left: auto`, and as the bar's only child that is what
                keeps the strip on the trailing edge where it already sat. */}
            <div className="vw-bar">
                <ViewModeTabs
                    active={viewMode}
                    onChange={setViewMode as any}
                    items={[
                        { key: 'score', label: <><Music size={14} />{t('preview.score', 'SCORE')}</> },
                        { key: 'daw', label: <><Play size={14} />{t('preview.daw', 'DAW')}</> },
                        { key: 'code', label: <><Code size={14} />{t('preview.code', 'CODE')}</> },
                    ]}
                />
            </div>

            {/* Content Area */}
            <div style={{ flex: 1, position: 'relative', overflow: 'hidden' }}>
                {/* Nothing here paints the score. A score is PAPER - black ink on a
                    white page, whatever the app chrome is doing - and the page is
                    drawn by `ScoreView`, which owns its own ground and is therefore
                    where the `data-theme="light"` island belongs. This shell only
                    hands it the rectangle, so it deliberately adds no background of
                    its own that would show through as a second page colour. */}
                {viewMode === 'score' && xmlData && (
                    <ScoreView xmlContent={xmlData} />
                )}

                {viewMode === 'daw' && (
                    <React.Suspense fallback={<StatusPane tone="loading">{t('preview.specialized.midiPlayerLoading')}</StatusPane>}>
                        <MidiDAWPlayer
                            fileUuid={fileUuid}
                            filename={playbackFilename}
                            initialData={xmlData || undefined}
                            initialTick={initialTick}
                            shareToken={shareToken}
                            shareSubPath={shareSubPath}
                        />
                    </React.Suspense>
                )}

                {viewMode === 'code' && content !== null && (
                    <TextEditor
                        value={content}
                        onChange={handleContentChange}
                        filename={filename}
                        fileUuid={fileUuid}
                    />
                )}
            </div>
        </div>
    );
};

export default MusicXmlViewer;
