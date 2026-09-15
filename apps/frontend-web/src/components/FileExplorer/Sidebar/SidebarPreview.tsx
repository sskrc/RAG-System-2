import React, { useState } from 'react';
import { Eye, Play, Pause } from 'lucide-react';
import { Thumbnail } from '../Components/Thumbnail';
import AudioAnalysisPlayer from '../Viewers/Audio/AudioAnalysisPlayer';
import ThreeDPreview from '../Viewers/Specialized/ThreeDPreview';
import GCodeViewer from '../Viewers/Specialized/GCodeViewer';
import type { Inode } from '../../../types';
import UrlPreview from '../Viewers/Specialized/UrlPreview';
import X3dPreview from '../Viewers/Specialized/X3dPreview';
import EpubPreview from '../Viewers/Specialized/EpubPreview';
import XbmPreview from '../Viewers/Image/XbmPreview';
import DdsPreview from '../Viewers/Image/DdsPreview';
import TgaPreview from '../Viewers/Image/TgaPreview';
import GeoMapPreview from '../Viewers/Specialized/GeoMapPreview';
import { isImageFile, is3DFile, isGCodeFile, isAudioFile, isBrowserPlayableAudio, isVideoFile, isBrowserPlayableVideo, isWebmAudioOnly, isTextFile, isPsdFile, isXcfFile, isSidebarPreviewSupported, isBrowserViewableImage, isUrlFile, isX3dFile, isXbmFile, isDdsFile, isTgaFile, isEpubFile, isGeoMapFile, isComicArchiveFile, isEmbeddedPreviewFile } from '../../../utils/fileUtils';
import ComicViewer from '../Viewers/Specialized/ComicViewer';
import EmbeddedImagePreview from '../Viewers/Image/EmbeddedImagePreview';
import { api } from '../../../lib/api';

interface SidebarPreviewProps {
    file: Inode;
    previewContent: string | null;
    previewLoading: boolean;
    sidebarMediaPlaying: boolean;
    setSidebarMediaPlaying: (playing: boolean) => void;
    sidebarVideoRef: React.RefObject<HTMLVideoElement>;
    sidebarAudioRef: React.RefObject<HTMLAudioElement>;
    sidebarMediaContainerRef: React.RefObject<HTMLDivElement>;
    richMetadata?: any;
    t: any;
}

const SidebarPreview: React.FC<SidebarPreviewProps> = ({
    file,
    previewContent,
    previewLoading,
    sidebarMediaPlaying,
    setSidebarMediaPlaying,
    sidebarVideoRef,
    sidebarAudioRef,
    sidebarMediaContainerRef,
    richMetadata,
    t
}) => {
    const [hasStartedVideo, setHasStartedVideo] = useState(false);

    // Reset the "video has started" flag when the previewed file changes.
    // Done during render (React's "storing information from previous renders"
    // pattern) rather than in an effect, so the thumbnail overlay is never
    // committed with the previous file's value for one frame.
    const fileKey = `${file.id}:${file.file_uuid ?? ''}`;
    const [prevFileKey, setPrevFileKey] = useState(fileKey);
    if (prevFileKey !== fileKey) {
        setPrevFileKey(fileKey);
        setHasStartedVideo(false);
    }

    const isPhysicalStorage = file.storage_mode === 'FileSystem';

    if (file.kind !== 'File' || !isSidebarPreviewSupported(file.name)) return null;

    return (
        <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
                <Eye size={16} />
                <h5 style={{ fontSize: '14px', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t('sidebar.preview')}</h5>
            </div>
            <div className="glass" style={{
                padding: '12px',
                background: '#0a0a0f',
                maxHeight: '400px',
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                userSelect: 'none'
            }}>
                {isXbmFile(file.name) && file.file_uuid ? (
                    <div style={{ width: '100%', height: '220px', borderRadius: '8px', overflow: 'hidden' }}>
                        <XbmPreview fileUuid={file.file_uuid} />
                    </div>
                ) : isDdsFile(file.name) && file.file_uuid ? (
                    <div style={{ width: '100%', height: '260px', borderRadius: '8px', overflow: 'hidden' }}>
                        <DdsPreview fileUuid={file.file_uuid} filename={file.name} storageMode={file.storage_mode} />
                    </div>
                ) : isTgaFile(file.name) && file.file_uuid ? (
                    <div style={{ width: '100%', height: '260px', borderRadius: '8px', overflow: 'hidden' }}>
                        <TgaPreview fileUuid={file.file_uuid} filename={file.name} storageMode={file.storage_mode} />
                    </div>
                ) : isImageFile(file.name) && file.file_uuid ? (
                    <img
                        src={(isPhysicalStorage || !isBrowserViewableImage(file.name) || isPsdFile(file.name) || isXcfFile(file.name)) && !isPhysicalStorage ? api.fs(`files/${file.file_uuid}/thumbnail`) : api.fs(`files/${file.file_uuid}`)}
                        alt={file.name}
                        style={{ maxWidth: '100%', height: 'auto', borderRadius: '4px' }}
                    />) : (isPhysicalStorage && isImageFile(file.name) && !isBrowserViewableImage(file.name)) ? (
                        <div style={{ width: '100%', aspectRatio: '1/1', background: '#0a0a14', borderRadius: '4px', overflow: 'hidden' }}>
                            <Thumbnail file={file} size="100%" />
                        </div>
                    ) : is3DFile(file.name) && !isX3dFile(file.name) && file.file_uuid ? (
                        <div style={{ width: '100%', height: '300px', borderRadius: '8px', overflow: 'hidden' }}>
                            <ThreeDPreview
                                fileUuid={file.file_uuid}
                                filename={file.name}
                                compact={true}
                                parentIno={file.parent_id}
                                storageMode={file.storage_mode}
                            />
                        </div>
                    ) : isGCodeFile(file.name) && file.file_uuid ? (
                        <div style={{ width: '100%', height: '300px', borderRadius: '8px', overflow: 'hidden' }}>
                            <GCodeViewer
                                fileUuid={file.file_uuid}
                                filename={file.name}
                                compact={true}
                            />
                        </div>
                    ) : isBrowserPlayableAudio(file.name) && file.file_uuid ? (
                        <div style={{ width: '100%', borderRadius: '8px', overflow: 'hidden' }}>
                            <AudioAnalysisPlayer
                                fileUuid={file.file_uuid}
                                filename={file.name}
                                compact={true}
                                storageMode={file.storage_mode}
                            // Note: AudioAnalysisPlayer might need internal ref if it's browser playable
                            />
                            {/* Audio element for sidebar-to-fullscreen handoff */}
                            <audio ref={sidebarAudioRef} src={api.fs(`files/${file.file_uuid}`)} style={{ display: 'none' }} />
                        </div>
                    ) : (isBrowserPlayableVideo(file.name) && !isWebmAudioOnly(file.name, richMetadata)) && file.file_uuid ? (
                        <div ref={sidebarMediaContainerRef} style={{ width: '100%', position: 'relative' }}>
                            <video
                                ref={sidebarVideoRef}
                                src={api.fs(`files/${file.file_uuid}`)}
                                poster={isPhysicalStorage ? undefined : api.fs(`files/${file.file_uuid}/thumbnail`)}
                                playsInline
                                preload="metadata"
                                onPlay={() => {
                                    setHasStartedVideo(true);
                                    setSidebarMediaPlaying(true);
                                }}
                                onPause={() => setSidebarMediaPlaying(false)}
                                onEnded={() => setSidebarMediaPlaying(false)}
                                style={{
                                    display: 'block',
                                    width: '100%',
                                    aspectRatio: '16/9',
                                    borderRadius: '4px'
                                }}
                            />
                            <div
                                onClick={() => {
                                    const el = sidebarVideoRef.current;
                                    if (!el) return;
                                    if (sidebarMediaPlaying) { el.pause(); setSidebarMediaPlaying(false); }
                                    else { el.play().catch(() => { }); setSidebarMediaPlaying(true); }
                                }}
                                style={{
                                    width: '100%', aspectRatio: '16/9', borderRadius: '8px',
                                    overflow: 'hidden', position: 'relative', cursor: 'pointer',
                                    background: '#0a0a14',
                                }}
                            >
                                <div style={{ position: 'absolute', inset: 0, opacity: hasStartedVideo ? 0 : 1, transition: 'opacity 0.2s ease' }}>
                                    {isPhysicalStorage ? (
                                        <div style={{ width: '100%', height: '100%', background: '#0a0a14' }} />
                                    ) : (
                                        <Thumbnail file={file} size="100%" />
                                    )}
                                </div>
                                <div style={{
                                    position: 'absolute', inset: 0, display: 'flex',
                                    alignItems: 'center', justifyContent: 'center',
                                    background: sidebarMediaPlaying ? 'rgba(0,0,0,0)' : 'rgba(0,0,0,0.4)',
                                    transition: 'background 0.2s',
                                }}>
                                    <div style={{
                                        width: 48, height: 48, borderRadius: '50%',
                                        background: sidebarMediaPlaying ? 'rgba(0,0,0,0.5)' : 'rgba(99,102,241,0.85)',
                                        display: 'flex',
                                        alignItems: 'center', justifyContent: 'center',
                                        boxShadow: '0 4px 20px rgba(0,0,0,0.5)',
                                        opacity: sidebarMediaPlaying ? 0 : 1,
                                        transition: 'opacity 0.2s',
                                    }}
                                        className="sidebar-media-play-btn"
                                    >
                                        {sidebarMediaPlaying
                                            ? <Pause size={20} fill="#fff" color="#fff" />
                                            : <Play size={20} fill="#fff" color="#fff" style={{ marginLeft: 2 }} />
                                        }
                                    </div>
                                </div>
                            </div>
                        </div>
                ) : isUrlFile(file.name) && file.file_uuid ? (
                    <div style={{ width: '100%' }}>
                        <UrlPreview
                            fileUuid={file.file_uuid!}
                            filename={file.name}
                            compact
                        />
                    </div>
                ) : isComicArchiveFile(file.name) && file.file_uuid ? (
                    <div style={{ width: '100%', height: '320px', borderRadius: '8px', overflow: 'hidden' }}>
                        <ComicViewer
                            fileUuid={file.file_uuid!}
                            filename={file.name}
                            compact
                        />
                    </div>
                ) : isEmbeddedPreviewFile(file.name) && file.file_uuid ? (
                    <div style={{ width: '100%', height: '260px', borderRadius: '8px', overflow: 'hidden' }}>
                        <EmbeddedImagePreview
                            fileUuid={file.file_uuid!}
                            filename={file.name}
                            compact
                        />
                    </div>
                ) : isEpubFile(file.name) && file.file_uuid ? (
                    <div style={{ width: '100%', height: '360px', borderRadius: '8px', overflow: 'hidden' }}>
                        <EpubPreview
                            fileUuid={file.file_uuid!}
                            filename={file.name}
                            compact
                        />
                    </div>
                    ) : isX3dFile(file.name) && file.file_uuid ? (
                        <div style={{ width: '100%', height: '200px' }}>
                            <X3dPreview
                                fileUuid={file.file_uuid!}
                                filename={file.name}
                                compact
                                parentIno={file.parent_id}
                            />
                        </div>
                    ) : isGeoMapFile(file.name) ? (
                        <div style={{ width: '100%', height: '320px', borderRadius: '8px', overflow: 'hidden' }}>
                            <GeoMapPreview
                                fileUuid={file.file_uuid || undefined}
                                filename={file.name}
                                compact
                                initialData={previewContent || undefined}
                            />
                        </div>
                    ) : isTextFile(file.name) ? (
                        <div style={{
                            width: '100%',
                            fontSize: '12px',
                            fontFamily: 'monospace',
                            lineHeight: '1.5',
                            color: '#d1d5db',
                            whiteSpace: 'pre-wrap',
                            maxHeight: '200px',
                            overflowY: 'auto',
                            userSelect: 'text'
                        }}>
                            {previewLoading ? 'Loading content...' : (previewContent || 'Empty file.')}
                        </div>
                    ) : (isAudioFile(file.name) || isWebmAudioOnly(file.name, richMetadata)) && file.file_uuid ? (
                        <div style={{ width: '100%', aspectRatio: '1/1', borderRadius: '8px', overflow: 'hidden', background: '#0a0a14' }}>
                            <Thumbnail file={file} size="100%" />
                            <audio ref={sidebarAudioRef} src={api.fs(`files/${file.file_uuid}`)} style={{ display: 'none' }} />
                        </div>
                    ) : isVideoFile(file.name) && file.file_uuid ? (
                        <div style={{ width: '100%', aspectRatio: '1/1', borderRadius: '8px', overflow: 'hidden', background: '#000' }}>
                            <Thumbnail file={file} size="100%" />
                        </div>
                    ) : null}
            </div >
        </div>
    );
};

export default SidebarPreview;
