// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { gzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import GzipPreview from '../GzipPreview';
import GrowiMarkdownPreview from '../../../../Markdown/GrowiMarkdownPreview';
import { createAssetResolver } from '../../Common/siblings';

// security-review-fixes-2026-10-12.md SE-8: the text GzipPreview hands to TextEditor
// is not a file of its own, so the editor was given no file to resolve a
// markdown reference against. The references of `notes.md.gz` are resolved
// against the .gz itself (the folder it sits in), through its share link when
// it was opened from one.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const editorProps = vi.hoisted(() => ({ last: null as Record<string, unknown> | null }));
const vcdProps = vi.hoisted(() => ({ last: null as Record<string, unknown> | null }));
const served = vi.hoisted(() => ({ text: '# hi\n\n<img src="/\\other.test/a.png">\n' }));

vi.mock('../../Code/TextEditor', () => ({
    default: (props: Record<string, unknown>) => {
        editorProps.last = props;
        return null;
    },
}));

vi.mock('../VcdPreview', () => ({
    default: (props: Record<string, unknown>) => {
        vcdProps.last = props;
        return null;
    },
}));

vi.mock('../../../../../lib/api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../../lib/api')>();
    return {
        ...actual,
        apiFetch: async () => {
            const gz = gzipSync(new TextEncoder().encode(served.text));
            return { arrayBuffer: async () => gz.buffer.slice(gz.byteOffset, gz.byteOffset + gz.byteLength) };
        },
    };
});

const mount = async (props: { shareToken?: string; filename?: string }) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const filename = props.filename ?? 'notes.md.gz';
    const context = {
        actualFileUuid: 'gz-uuid',
        actualFilename: filename,
        shareToken: props.shareToken,
        fileSizeBytes: 100,
        isShareMode: Boolean(props.shareToken),
        readOnly: Boolean(props.shareToken),
        setIsDirty: () => {},
        registerSaveHandler: () => () => {},
    };
    await act(async () => {
        root.render(<GzipPreview fileUuid="gz-uuid" filename={filename} shareToken={props.shareToken} context={context} />);
    });
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return () => act(() => root.unmount());
};

describe('GzipPreview', () => {
    beforeEach(() => {
        editorProps.last = null;
        vcdProps.last = null;
        served.text = '# hi\n\n<img src="/\\other.test/a.png">\n';
    });
    afterEach(() => {
        document.body.innerHTML = '';
    });

    it('tells the editor which file the decompressed text sits beside', async () => {
        const unmount = await mount({});
        expect(editorProps.last).not.toBeNull();
        expect(editorProps.last!.filename).toBe('notes.md');
        expect(editorProps.last!.assetBaseFileUuid).toBe('gz-uuid');
        expect(editorProps.last!.readOnly).toBe(true);
        await unmount();
    });

    it('carries the share token along, so a shared .gz resolves its siblings through the share', async () => {
        const unmount = await mount({ shareToken: 'tok' });
        expect(editorProps.last!.assetBaseFileUuid).toBe('gz-uuid');
        expect(editorProps.last!.shareToken).toBe('tok');
        await unmount();
    });

    // architecture-review-viewer-sniff-2026-10-18.md: the payload goes to the
    // viewer its inner name has, with the bytes in hand.
    it('hands the payload of trace.vcd.gz to the VCD viewer', async () => {
        served.text = '$timescale 1ns $end\n$enddefinitions $end\n#0\n';
        const unmount = await mount({ filename: 'trace.vcd.gz' });
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(vcdProps.last).not.toBeNull();
        expect(vcdProps.last!.filename).toBe('trace.vcd');
        expect(vcdProps.last!.fileUuid).toBe('gz-uuid');
        expect(new TextDecoder().decode(vcdProps.last!.bytes as Uint8Array)).toBe(served.text);
        expect(editorProps.last).toBeNull();
        await unmount();
    });

    it('a markdown preview with no base file never draws an <img> for a spelling of another host', () => {
        const html = renderToStaticMarkup(
            <GrowiMarkdownPreview
                content={'<img src="/\\other.test/a.png">\n\n<img src="\\\\other.test\\b.png">\n\n![c](/\\other.test/c.png)'}
                variant="light"
                resolveAssetUrl={createAssetResolver({})}
            />,
        );
        expect(html).not.toContain('other.test');
    });
});
