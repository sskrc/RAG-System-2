import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { App, AppOptions, ViewConfig } from 'dwv';
import type { App as DwvApp } from 'dwv';

interface DicomPreviewProps {
    fileUuid: string;
    filename: string;
    compact?: boolean;
    shareToken?: string;
    shareSubPath?: string;
}

const buildFileUrl = (fileUuid: string, shareToken?: string) => {
    if (shareToken) {
        let url = `/api/v1/public/shares/${shareToken}/content`;
        const uuid = fileUuid?.trim();
        if (uuid) url += `?uuid=${encodeURIComponent(uuid)}`;
        return url;
    }

    return `/api/fs/files/${fileUuid}`;
};

const getDwvErrorMessage = (event: unknown) => {
    if (event && typeof event === 'object') {
        const error = 'error' in event ? (event as { error?: unknown }).error : undefined;
        if (error instanceof Error) {
            return error.message;
        }
        if (error && typeof error === 'object' && 'message' in error) {
            const message = (error as { message?: unknown }).message;
            if (typeof message === 'string' && message.length > 0) {
                return message;
            }
        }

        if ('message' in event) {
            const message = (event as { message?: unknown }).message;
            if (typeof message === 'string' && message.length > 0) {
                return message;
            }
        }
    }

    return 'Failed to load DICOM';
};

const DicomPreview: React.FC<DicomPreviewProps> = ({ fileUuid, filename, shareToken, shareSubPath }) => {
    const { t } = useTranslation();
    const rootRef = useRef<HTMLDivElement>(null);
    const layerGroupId = useMemo(
        () => `dwv-layer-group-${fileUuid.replace(/[^a-zA-Z0-9_-]/g, '-')}`,
        [fileUuid]
    );
    const appRef = useRef<DwvApp | null>(null);
    const cleanupRef = useRef<(() => void) | null>(null);
    const loadedRef = useRef(false);
    const resizeFrameRef = useRef<number | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const fitToContainer = () => {
        try {
            appRef.current?.fitToContainer();
        } catch {
            // Ignore resize calls that happen before DWV has rendered a layer.
        }
    };

    useEffect(() => {
        let cancelled = false;

        const setup = async () => {
            if (!rootRef.current) return;

            cleanupRef.current?.();
            cleanupRef.current = null;
            appRef.current = null;
            loadedRef.current = false;
            rootRef.current.innerHTML = '';
            setLoading(true);
            setError(null);

            const layerGroup = document.createElement('div');
            layerGroup.id = layerGroupId;
            layerGroup.className = 'dwv-dicom-layerGroup';
            rootRef.current.appendChild(layerGroup);

            const app = new App();
            appRef.current = app;

            const options = new AppOptions({ '*': [new ViewConfig(layerGroupId)] });
            options.viewOnFirstLoadItem = true;

            const handleLoad = () => {
                if (cancelled) return;
                loadedRef.current = true;
                setLoading(false);
                window.requestAnimationFrame(() => {
                    fitToContainer();
                });
            };

            const handleError = (event: unknown) => {
                if (cancelled) return;
                setError(getDwvErrorMessage(event));
                setLoading(false);
            };

            const handleAbort = () => {
                if (cancelled) return;
                setError('DICOM loading was aborted');
                setLoading(false);
            };

            const resizeObserver = new ResizeObserver(() => {
                if (!loadedRef.current) return;
                if (resizeFrameRef.current !== null) {
                    window.cancelAnimationFrame(resizeFrameRef.current);
                }
                resizeFrameRef.current = window.requestAnimationFrame(() => {
                    resizeFrameRef.current = null;
                    fitToContainer();
                });
            });

            try {
                app.init(options);
                app.getToolboxController().enableShortcuts(false);
                app.addEventListener('load', handleLoad);
                app.addEventListener('error', handleError);
                app.addEventListener('abort', handleAbort);
                resizeObserver.observe(rootRef.current);

                cleanupRef.current = () => {
                    resizeObserver.disconnect();
                    if (resizeFrameRef.current !== null) {
                        window.cancelAnimationFrame(resizeFrameRef.current);
                        resizeFrameRef.current = null;
                    }
                    loadedRef.current = false;
                    app.removeEventListener('load', handleLoad);
                    app.removeEventListener('error', handleError);
                    app.removeEventListener('abort', handleAbort);
                    try { app.abortAllLoads(); } catch { /* ignore */ }
                    try { app.getToolboxController().enableShortcuts(false); } catch { /* ignore */ }
                    try { app.reset(); } catch { /* ignore */ }
                    if (rootRef.current) {
                        rootRef.current.innerHTML = '';
                    }
                };

                const fileUrl = buildFileUrl(fileUuid, shareToken);
                const response = await fetch(fileUrl);
                if (!response.ok) {
                    throw new Error(`Failed to access file: ${response.status} ${response.statusText}`);
                }

                const blob = await response.blob();
                if (cancelled) return;

                const dicomFile = new File([blob], filename || `${fileUuid}.dcm`, {
                    type: blob.type || 'application/dicom',
                });
                const dataId = app.loadFiles([dicomFile]);
                if (dataId === '-1') {
                    throw new Error('DWV could not start loading this DICOM file');
                }
            } catch (err) {
                if (!cancelled) {
                    const message = err instanceof Error ? err.message : 'Failed to initialize DWV';
                    setError(message);
                    setLoading(false);
                }
            }
        };

        setup();

        return () => {
            cancelled = true;
            cleanupRef.current?.();
            cleanupRef.current = null;
            appRef.current = null;
            loadedRef.current = false;
        };
    }, [fileUuid, filename, layerGroupId, shareToken, shareSubPath]);

    return (
        <div
            className="dwv-dicom-shell"
            style={{ width: '100%', height: '100%', position: 'relative', background: '#050505' }}
            onContextMenu={(event) => event.preventDefault()}
        >
            <div
                ref={rootRef}
                style={{ width: '100%', height: '100%', overflow: 'hidden' }}
            />

            {loading && (
                <div className="dwv-dicom-stateOverlay">
                    <div style={{ textAlign: 'center' }}>
                        <Loader2 className="animate-spin" size={32} style={{ margin: '0 auto 12px' }} />
                        <p>{t('preview.loadingPreview')}</p>
                    </div>
                </div>
            )}

            {error && (
                <div className="dwv-dicom-stateOverlay error">
                    <div>
                        <AlertCircle size={48} style={{ margin: '0 auto 16px' }} />
                        <p>{error}</p>
                    </div>
                </div>
            )}

            <style>{`
                .dwv-dicom-shell {
                    overflow: hidden;
                }

                .dwv-dicom-layerGroup {
                    width: 100%;
                    height: 100%;
                    min-height: 220px;
                    position: relative;
                    background: #050505;
                    overflow: hidden;
                }

                .dwv-dicom-layerGroup .layer {
                    position: absolute;
                    inset: 0;
                    width: 100%;
                    height: 100%;
                    overflow: hidden;
                }

                .dwv-dicom-layerGroup canvas {
                    display: block;
                    vertical-align: middle;
                }

                .dwv-dicom-layerGroup span {
                    display: none;
                }

                .dwv-dicom-layerGroup hr {
                    pointer-events: none;
                    border: none;
                    position: absolute;
                    margin: 0;
                }

                .dwv-dicom-stateOverlay {
                    position: absolute;
                    inset: 0;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    background: rgba(0, 0, 0, 0.54);
                    color: #ffffff;
                    z-index: 5;
                }

                .dwv-dicom-stateOverlay.error {
                    background: rgba(0, 0, 0, 0.72);
                    color: #fca5a5;
                    padding: 20px;
                    text-align: center;
                }
            `}</style>
        </div>
    );
};

export default DicomPreview;
