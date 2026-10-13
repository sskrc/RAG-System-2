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
import styles from './SidebarPreview.module.css';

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
            <div className={styles.header}>
                <Eye size={16} />
                <h5 className={styles.title}>{t('sidebar.preview')}</h5>
            </div>
            <div className={`glass ${styles.previewWell}`}>
                {isXbmFile(file.name) && file.file_uuid ? (
                    <div className={styles.xbmFrame}>
                        <XbmPreview fileUuid={file.file_uuid} />
                    </div>
                ) : isDdsFile(file.name) && file.file_uuid ? (
                    <div className={styles.ddsFrame}>
                        <DdsPreview fileUuid={file.file_uuid} filename={file.name} storageMode={file.storage_mode} />
                    </div>
                ) : isTgaFile(file.name) && file.file_uuid ? (
                    <div className={styles.tgaFrame}>
                        <TgaPreview fileUuid={file.file_uuid} filename={file.name} storageMode={file.storage_mode} />
                    </div>
                ) : isImageFile(file.name) && file.file_uuid ? (
                    <img
                        src={(isPhysicalStorage || !isBrowserViewableImage(file.name) || isPsdFile(file.name) || isXcfFile(file.name)) && !isPhysicalStorage ? api.fs(`files/${file.file_uuid}/thumbnail`) : api.fs(`files/${file.file_uuid}`)}
                        alt={file.name}
                        className={styles.image}
                    />) : (isPhysicalStorage && isImageFile(file.name) && !isBrowserViewableImage(file.name)) ? (
                        <div className={styles.imageThumbnailFrame}>
                            <Thumbnail file={file} size="100%" />
                        </div>
                    ) : is3DFile(file.name) && !isX3dFile(file.name) && file.file_uuid ? (
                        <div className={styles.modelFrame}>
                            <ThreeDPreview
                                fileUuid={file.file_uuid}
                                filename={file.name}
                                compact={true}
                                storageMode={file.storage_mode}
                            />
                        </div>
                    ) : isGCodeFile(file.name) && file.file_uuid ? (
                        <div className={styles.gcodeFrame}>
                            <GCodeViewer
                                fileUuid={file.file_uuid}
                                filename={file.name}
                                compact={true}
                            />
                        </div>
                    ) : isBrowserPlayableAudio(file.name) && file.file_uuid ? (
                        <div className={styles.audioPlayerFrame}>
                            <AudioAnalysisPlayer
                                fileUuid={file.file_uuid}
                                filename={file.name}
                                compact={true}
                                storageMode={file.storage_mode}
                            // Note: AudioAnalysisPlayer might need internal ref if it's browser playable
                            />
                            {/* Audio element for sidebar-to-fullscreen handoff */}
                            <audio ref={sidebarAudioRef} src={api.fs(`files/${file.file_uuid}`)} className={styles.handoffAudio} />
                        </div>
                    ) : (isBrowserPlayableVideo(file.name) && !isWebmAudioOnly(file.name, richMetadata)) && file.file_uuid ? (
                        <div ref={sidebarMediaContainerRef} className={styles.videoContainer}>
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
                                className={styles.video}
                            />
                            <div
                                onClick={() => {
                                    const el = sidebarVideoRef.current;
                                    if (!el) return;
                                    if (sidebarMediaPlaying) { el.pause(); setSidebarMediaPlaying(false); }
                                    else { el.play().catch(() => { }); setSidebarMediaPlaying(true); }
                                }}
                                className={styles.videoCover}
                            >
                                <div className={styles.posterLayer} style={{ opacity: hasStartedVideo ? 0 : 1 }}>
                                    {isPhysicalStorage ? (
                                        <div className={styles.posterBlank} />
                                    ) : (
                                        <Thumbnail file={file} size="100%" />
                                    )}
                                </div>
                                <div className={styles.playOverlay} style={{
                                    background: sidebarMediaPlaying ? 'transparent' : 'var(--on-media-dim)',
                                }}>
                                    <div style={{
                                        // Paused shows an accent disc, playing a plain dark plate. The
                                        // accent stays translucent so the frame reads through it, and it
                                        // is --accent-solid rather than --on-media-accent because the
                                        // disc carries a white glyph instead of being an "on" tint.
                                        background: sidebarMediaPlaying
                                            ? 'var(--on-media-plate)'
                                            : 'color-mix(in srgb, var(--accent-solid) 85%, transparent)',
                                    }}
                                        className={`${sidebarMediaPlaying ? 'sidebar-media-play-btn is-playing' : 'sidebar-media-play-btn'} ${styles.playButton}`}
                                    >
                                        {sidebarMediaPlaying
                                            ? <Pause size={20} fill="currentColor" />
                                            : <Play size={20} fill="currentColor" className={styles.playIcon} />
                                        }
                                    </div>
                                </div>
                            </div>
                        </div>
                ) : isUrlFile(file.name) && file.file_uuid ? (
                    <div className={styles.urlFrame}>
                        <UrlPreview
                            fileUuid={file.file_uuid!}
                            filename={file.name}
                            compact
                        />
                    </div>
                ) : isComicArchiveFile(file.name) && file.file_uuid ? (
                    <div className={styles.comicFrame}>
                        <ComicViewer
                            fileUuid={file.file_uuid!}
                            filename={file.name}
                            compact
                        />
                    </div>
                ) : isEmbeddedPreviewFile(file.name) && file.file_uuid ? (
                    <div className={styles.embeddedFrame}>
                        <EmbeddedImagePreview
                            fileUuid={file.file_uuid!}
                            filename={file.name}
                            compact
                        />
                    </div>
                ) : isEpubFile(file.name) && file.file_uuid ? (
                    <div className={styles.epubFrame}>
                        <EpubPreview
                            fileUuid={file.file_uuid!}
                            filename={file.name}
                            compact
                        />
                    </div>
                    ) : isX3dFile(file.name) && file.file_uuid ? (
                        <div className={styles.x3dFrame}>
                            <X3dPreview
                                fileUuid={file.file_uuid!}
                                filename={file.name}
                                compact
                            />
                        </div>
                    ) : isGeoMapFile(file.name) ? (
                        <div className={styles.mapFrame}>
                            <GeoMapPreview
                                fileUuid={file.file_uuid || undefined}
                                filename={file.name}
                                compact
                                initialData={previewContent || undefined}
                            />
                        </div>
                    ) : isTextFile(file.name) ? (
                        <div className={styles.textPreview}>
                            {previewLoading ? 'Loading content...' : (previewContent || 'Empty file.')}
                        </div>
                    ) : (isAudioFile(file.name) || isWebmAudioOnly(file.name, richMetadata)) && file.file_uuid ? (
                        <div className={styles.audioThumbnailFrame}>
                            <Thumbnail file={file} size="100%" />
                            <audio ref={sidebarAudioRef} src={api.fs(`files/${file.file_uuid}`)} className={styles.handoffAudio} />
                        </div>
                    ) : isVideoFile(file.name) && file.file_uuid ? (
                        <div className={styles.videoThumbnailFrame}>
                            <Thumbnail file={file} size="100%" />
                        </div>
                    ) : null}
            </div >
        </div>
    );
};

export default SidebarPreview;
