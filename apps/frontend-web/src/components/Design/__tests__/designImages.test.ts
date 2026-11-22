import { describe, expect, it } from 'vitest';
import { pictureIdsOf, pictureType, withPictures } from '../designImages';

describe('pictures of the conversation in a design', () => {
    const page = `<img src="chat:file_a1" alt=""><div style="background:url('chat:file_b2')"></div><img src=chat:file_a1><p>chat:file_text は名前だけ</p>`;

    it('finds the pictures the page names, once each', () => {
        expect(pictureIdsOf(page)).toEqual(['file_a1', 'file_b2']);
    });

    it('puts in the pictures it has, and leaves the rest as they were', () => {
        const done = withPictures(page, new Map([['file_a1', 'data:image/png;base64,AAAA']]));
        expect(done).toContain('<img src="data:image/png;base64,AAAA" alt="">');
        expect(done).toContain('<img src=data:image/png;base64,AAAA>');
        expect(done).toContain("url('chat:file_b2')");
        expect(done).toContain('chat:file_text は名前だけ');
    });

    it('takes only pictures', () => {
        expect(pictureType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0]))).toBe('image/png');
        expect(pictureType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
        expect(pictureType(new TextEncoder().encode('<svg onload=x>'))).toBeNull();
        expect(pictureType(new TextEncoder().encode('<html>'))).toBeNull();
    });
});
