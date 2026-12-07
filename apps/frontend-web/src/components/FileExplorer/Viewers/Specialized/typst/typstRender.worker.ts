/**
 * Compiles a Typst document to SVG with typst.ts (the Typst compiler and renderer as WebAssembly), off the page.
 *
 * The compiler's wasm glue calls `new Function` while it is built (wasm-bindgen's `Function::new_no_args`),
 * which the app's CSP does not allow. Like the STEP importer (stepImport.worker.ts), it runs in a worker whose
 * own response carries `'unsafe-eval'`: Caddy serves `/assets/typstRender.worker-*` with it
 * (setup/container/80-caddy.sh), so the eval stays in a context with no DOM and no cookies. The file name is
 * what that rule matches.
 *
 * Nothing leaves the origin. typst.ts would fetch its default fonts from a CDN unless a font loader that says
 * `assets: false` is among its `beforeBuild` functions, so the fonts come from /libs/typst/fonts/ through one such
 * loader, and no package registry is set (`#import "@preview/..."` fails instead of reaching a server).
 * The wasm files and the fonts are not in git (apps/frontend-web/public/libs/typst/README.md): when they are
 * missing the worker answers `missing`.
 */
import { $typst } from '@myriaddreamin/typst.ts';

/** Font sets beyond the Latin and math ones, loaded only for documents that need them (they are 27MB and 2MB). */
export type TypstExtra = 'cjk' | 'emoji';
/** `extras` is what the compiler is built with; only the first request of a worker counts (typstClient.ts restarts the worker to change it). */
export interface TypstRequest { id: number; source: string; extras: TypstExtra[] }
export type TypstResponse =
    | { id: number; svg: string }
    | { id: number; error: 'missing' | 'compile'; messages: string[] };

const BASE = '/libs/typst/';
const FONT_FILES = [
    'DejaVuSansMono-Bold.ttf', 'DejaVuSansMono-BoldOblique.ttf', 'DejaVuSansMono-Oblique.ttf', 'DejaVuSansMono.ttf',
    'LibertinusSerif-Bold.otf', 'LibertinusSerif-BoldItalic.otf', 'LibertinusSerif-Italic.otf', 'LibertinusSerif-Regular.otf',
    'LibertinusSerif-Semibold.otf', 'LibertinusSerif-SemiboldItalic.otf',
    'NewCM10-Bold.otf', 'NewCM10-BoldItalic.otf', 'NewCM10-Italic.otf', 'NewCM10-Regular.otf',
    'NewCMMath-Bold.otf', 'NewCMMath-Book.otf', 'NewCMMath-Regular.otf',
];

const EXTRA_FONT_FILES: Record<TypstExtra, string[]> = {
    cjk: ['NotoSerifJP-Regular.ttf', 'NotoSerifJP-Bold.ttf', 'NotoSansJP-Regular.ttf', 'NotoSansJP-Bold.ttf'],
    emoji: ['NotoEmoji.ttf'],
};

class Missing extends Error {}

/** A file of /libs/typst/. The SPA answers an unknown path with index.html and a 200, so wasm is told by its magic. */
async function fetchPart(name: string, wasm: boolean): Promise<Uint8Array> {
    // eslint-disable-next-line no-restricted-globals -- a static file of /libs in a worker (no apiFetch there), not an API request
    const res = await fetch(`${BASE}${name}`);
    if (!res.ok) throw new Missing(name);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (wasm && !(bytes[0] === 0 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d)) throw new Missing(name);
    if (!wasm && (bytes.length < 1024 || (res.headers.get('content-type') ?? '').includes('text/html'))) throw new Missing(name);
    return bytes;
}

interface FontBuilder { add_raw_font(font: Uint8Array): Promise<void> }

let ready: Promise<void> | null = null;

const start = (extras: TypstExtra[]): Promise<void> => {
    if (!ready) {
        ready = (async () => {
            // A set that is not installed is skipped: the document still compiles, with the fonts there are.
            const optional = extras.flatMap((e) => EXTRA_FONT_FILES[e]).map((f) => fetchPart(`fonts/${f}`, false).catch(() => null));
            const [compiler, renderer, ...base] = await Promise.all([
                fetchPart('typst_ts_web_compiler_bg.wasm', true),
                fetchPart('typst_ts_renderer_bg.wasm', true),
                ...FONT_FILES.map((f) => fetchPart(`fonts/${f}`, false)),
            ]);
            const fonts = [...base, ...(await Promise.all(optional)).filter((f): f is Uint8Array => f !== null)];
            const loader = Object.assign(
                async (_: unknown, { builder }: { builder: FontBuilder }) => {
                    for (const font of fonts) await builder.add_raw_font(font);
                },
                // typst.ts checks these two to know a font loader is present and not to add its CDN default
                { _kind: 'fontLoader', _preloadRemoteFontOptions: { assets: false } },
            );
            $typst.setCompilerInitOptions({ getModule: () => compiler, beforeBuild: [loader] });
            $typst.setRendererInitOptions({ getModule: () => renderer, beforeBuild: [loader] });
        })();
        ready.catch(() => { ready = null; });
    }
    return ready;
};

/** typst.ts throws the diagnostics as the text of a Rust `Vec<SourceDiagnostic>`: its messages are what the reader needs. */
const diagnostics = (thrown: unknown): string[] => {
    const text = typeof thrown === 'string' ? thrown : thrown instanceof Error ? thrown.message : JSON.stringify(thrown);
    const found = [...text.matchAll(/severity: (\w+)[\s\S]*?message: "((?:[^"\\]|\\.)*)"/g)].map((m) => `${m[1].toLowerCase()}: ${m[2].replace(/\\"/g, '"').replace(/\\n/g, '\n')}`);
    return found.length ? found : [text.slice(0, 1000)];
};

self.onmessage = async (event: MessageEvent<TypstRequest>) => {
    const { id, source, extras } = event.data;
    const reply = (response: TypstResponse) => (self as unknown as Worker).postMessage(response);
    try {
        await start(extras);
    } catch (e) {
        reply({ id, error: e instanceof Missing ? 'missing' : 'compile', messages: [e instanceof Error ? e.message : String(e)] });
        return;
    }
    try {
        // typst.ts appends a <script> for text selection, written with a bare `&&` that makes the SVG not well-formed XML:
        // as an image Chrome then refuses the whole file. An <img> runs no script, so the script is dropped.
        reply({ id, svg: (await $typst.svg({ mainContent: source })).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '') });
    } catch (e) {
        reply({ id, error: 'compile', messages: diagnostics(e) });
    }
};
