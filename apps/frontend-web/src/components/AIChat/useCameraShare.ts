import { useEffect, useRef, useState } from 'react';
import useEventCallback from '../../hooks/useEventCallback';
import { randomUUID } from '../../utils/randomId';
import { captureFrameDataUrl } from './cameraCapture';
import type { ChatAttachment } from './chatTypes';

/** How often the shared camera's latest frame is taken. */
export const SHARE_FRAME_INTERVAL_MS = 2000;
/** A frame older than this is not sent: the camera stopped giving them. */
const FRAME_MAX_AGE_MS = 10_000;

export type ShareFailure = 'denied' | 'failed';

/**
 * Showing the camera to the model during a spoken conversation
 * (chat-media-input-2026-10-24.md, H2). While `on`, the camera is open, and
 * every {@link SHARE_FRAME_INTERVAL_MS} its current frame (shrunk, as the
 * composer's camera shrinks a photo) replaces the one held. Only the latest
 * frame exists: nothing accumulates, nothing is stored, and `takeFrame` hands
 * it out as the attachment of the next request, which is the only place it
 * goes. Turning it off (or leaving) stops the camera and forgets the frame.
 *
 * The preview is a `<video>` the page shows (`setVideo` is its ref
 * callback; the element is state, so the camera opens once it is on screen),
 * so a camera that is open is always visible.
 */
export const useCameraShare = (onFailure: (reason: ShareFailure) => void) => {
    const [on, setOn] = useState(false);
    const [video, setVideo] = useState<HTMLVideoElement | null>(null);
    const frameRef = useRef<{ dataUrl: string; size: number; at: number } | null>(null);
    const failureRef = useRef(onFailure);
    useEffect(() => {
        failureRef.current = onFailure;
    }, [onFailure]);

    useEffect(() => {
        if (!on || !video) return undefined;
        let cancelled = false;
        let stream: MediaStream | null = null;
        let timer: number | null = null;
        navigator.mediaDevices
            .getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false })
            .then((opened) => {
                if (cancelled) {
                    opened.getTracks().forEach((track) => track.stop());
                    return;
                }
                stream = opened;
                video.srcObject = opened;
                void video.play().catch(() => undefined);
                timer = window.setInterval(() => {
                    const frame = captureFrameDataUrl(video);
                    if (frame) frameRef.current = { ...frame, at: Date.now() };
                }, SHARE_FRAME_INTERVAL_MS);
            })
            .catch((error: unknown) => {
                if (cancelled) return;
                failureRef.current(error instanceof DOMException && error.name === 'NotAllowedError' ? 'denied' : 'failed');
                setOn(false);
            });
        return () => {
            cancelled = true;
            if (timer !== null) window.clearInterval(timer);
            stream?.getTracks().forEach((track) => track.stop());
            frameRef.current = null;
        };
    }, [on, video]);

    /** The latest frame as the attachment of the request being sent, or none (off, or no fresh frame). */
    const takeFrame = useEventCallback((): ChatAttachment | null => {
        const frame = frameRef.current;
        if (!on || !frame || Date.now() - frame.at > FRAME_MAX_AGE_MS) return null;
        return {
            id: randomUUID(),
            kind: 'image',
            name: 'camera-live.jpg',
            mime: 'image/jpeg',
            size: frame.size,
            dataUrl: frame.dataUrl,
            live: true,
        };
    });

    return { on, setOn, setVideo, takeFrame };
};

export type CameraShare = ReturnType<typeof useCameraShare>;
