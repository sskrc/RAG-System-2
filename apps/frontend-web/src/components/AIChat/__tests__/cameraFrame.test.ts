import { describe, expect, it } from 'vitest';
import { CAMERA_FRAME_MIME } from '../cameraCapture';
import { attachmentPayloads, cameraFrameMarker, isCameraFrameMarker, restoreAttachmentForEditing, sentAttachments } from '../chatAttachments';
import type { ChatAttachment } from '../chatTypes';

const frame: ChatAttachment = {
    id: 'f1',
    kind: 'image',
    name: 'camera-live.jpg',
    mime: 'image/jpeg',
    size: 1234,
    dataUrl: 'data:image/jpeg;base64,AAAA',
    live: true,
};
const photo: ChatAttachment = { ...frame, id: 'p1', name: 'photo.jpg', live: undefined };

describe('a shared camera frame', () => {
    it('goes in the request as a live image, and an ordinary picture does not', () => {
        const [sentFrame, sentPhoto] = attachmentPayloads([frame, photo]);
        expect(sentFrame).toMatchObject({ kind: 'image', data: frame.dataUrl, live: true });
        expect('live' in sentPhoto).toBe(false);
    });

    it('is shown in the bubble as the marker, with none of its bytes', () => {
        const [shown, kept] = sentAttachments([frame, photo]);
        expect(shown).toEqual(cameraFrameMarker('f1'));
        expect(shown.dataUrl).toBeUndefined();
        expect(shown.previewUrl).toBeUndefined();
        expect(kept.dataUrl).toBe(photo.dataUrl);
    });

    it('is recognised by its type, as the server records it, and is not put back for editing', () => {
        expect(isCameraFrameMarker({ mime: CAMERA_FRAME_MIME })).toBe(true);
        expect(isCameraFrameMarker({ mime: 'image/jpeg' })).toBe(false);
        expect(restoreAttachmentForEditing(cameraFrameMarker('f1'))).toBeNull();
    });
});
