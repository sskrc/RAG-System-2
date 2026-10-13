import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { App, AppOptions, ViewConfig } from 'dwv';
import type { App as DwvApp } from 'dwv';
import { buildContentUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';

interface DicomPreviewProps {
    fileUuid: string;
    filename: string;
    compact?: boolean;
    shareToken?: string;
    shareSubPath?: string;
}

const buildFileUrl = (fileUuid: string, shareToken?: string) => buildContentUrl(fileUuid, shareToken);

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
                // No `tools` in the options, so DWV builds no toolbox (and so
                // binds no keyboard shortcuts): getToolboxController() is null.
                app.init(options);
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
                    try { app.reset(); } catch { /* ignore */ }
                    if (rootRef.current) {
                        rootRef.current.innerHTML = '';
                    }
                };

                const fileUrl = buildFileUrl(fileUuid, shareToken);
                const response = await apiFetch(fileUrl);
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
        /* The viewer is one media stage: what fills it is the study's own
           pixels, so the ground is fixed across themes (a DICOM is read
           against a constant the way a film is read on a light box) and the
           grey ramp DWV draws is windowing - the image's data - which nothing
           here re-tints. */
        <div
            className="vw-stage"
            style={{ width: '100%', height: '100%' }}
            onContextMenu={(event) => event.preventDefault()}
        >
            <div
                ref={rootRef}
                style={{ width: '100%', height: '100%', overflow: 'hidden' }}
            />

            {/* Both states are the app speaking, not the study, so they take
                the shared panel rather than the hand-written scrim this had.
                `filled` (the default) is load-bearing here: the pane's ink is
                theme-following, and over a stage that stays near-black in
                every theme the light theme's grey-on-black would be the very
                mistake the --on-media family exists to prevent. Covering the
                canvas costs nothing while it is empty or failed. */}
            {loading && <StatusPane tone="loading" overlay onMedia>{t('preview.loadingPreview')}</StatusPane>}

            {error && <StatusPane tone="error" overlay onMedia>{error}</StatusPane>}

            {/* In the global layer like every non-module stylesheet (global.css). */}
            <style>{`
              @layer global {
                .dwv-dicom-layerGroup {
                    width: 100%;
                    height: 100%;
                    min-height: 220px;
                    position: relative;
                    background: var(--media-ground);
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
              }
            `}</style>
        </div>
    );
};

export default DicomPreview;
