import { describe, expect, it } from 'vitest';
import {
    base64OfText,
    collectCssReferences,
    collectHtmlReferences,
    inlineHtmlAssets,
    joinRelativeReference,
    readBodyUpTo,
    rewriteHtmlReferences,
    type InlinedAsset,
    withDataUrlType,
} from '../inlineHtmlAssets';

const upper = (reference: string) => reference.toUpperCase();

describe('rewriteHtmlReferences', () => {
    it('rewrites the attributes that name a file', () => {
        const html = [
            '<img src="logo.png">',
            "<img src='a.png' alt='x'>",
            '<img src=bare.png>',
            '<script src="app.js"></script>',
            '<video poster="cover.jpg"><source src="clip.mp4"></video>',
            '<object data="thing.swf"></object>',
        ].join('\n');
        expect(rewriteHtmlReferences(html, upper)).toBe([
            '<img src="LOGO.PNG">',
            "<img src='A.PNG' alt='x'>",
            '<img src=BARE.PNG>',
            '<script src="APP.JS"></script>',
            '<video poster="COVER.JPG"><source src="CLIP.MP4"></video>',
            '<object data="THING.SWF"></object>',
        ].join('\n'));
    });

    it('leaves hyperlinks and non-loading link relations alone', () => {
        const html = [
            '<a href="other.html">next</a>',
            '<link rel="canonical" href="https://example.com/page">',
            '<link rel="stylesheet" href="site.css">',
        ].join('\n');
        expect(rewriteHtmlReferences(html, upper)).toBe([
            '<a href="other.html">next</a>',
            '<link rel="canonical" href="https://example.com/page">',
            '<link rel="stylesheet" href="SITE.CSS">',
        ].join('\n'));
    });

    it('keeps srcset descriptors', () => {
        expect(rewriteHtmlReferences('<img srcset="a.png 1x, b.png 2x">', upper))
            .toBe('<img srcset="A.PNG 1x, B.PNG 2x">');
    });

    it('rewrites url() in style elements and style attributes', () => {
        const html = '<style>body { background: url("bg.png") }</style><div style="background:url(hero.jpg)"></div>';
        expect(rewriteHtmlReferences(html, upper))
            .toBe('<style>body { background: url("BG.PNG") }</style><div style="background:url(HERO.JPG)"></div>');
    });

    it('leaves everything it does not touch byte for byte', () => {
        const html = '<!doctype html>\n<html lang="ja">\n<body>\n<p>&amp; café</p>\n<img  src="a.png"   width=10>\n</body>';
        expect(rewriteHtmlReferences(html, (reference) => reference)).toBe(html);
    });
});

describe('collectHtmlReferences', () => {
    it('reports each reference once, in document order', () => {
        const html = '<img src="a.png"><img src="a.png"><script src="b.js"></script><style>i{background:url(c.png)}</style>';
        expect(collectHtmlReferences(html)).toEqual(['a.png', 'b.js', 'c.png']);
    });
});

describe('joinRelativeReference', () => {
    it('resolves a stylesheet own reference against its folder', () => {
        expect(joinRelativeReference('css/site.css', '../img/a.png')).toBe('css/../img/a.png');
        expect(joinRelativeReference('css/site.css', 'fonts/a.woff2')).toBe('css/fonts/a.woff2');
        expect(joinRelativeReference('site.css', 'a.png')).toBe('a.png');
    });

    it('leaves absolute and external references alone', () => {
        expect(joinRelativeReference('css/site.css', '/img/a.png')).toBe('/img/a.png');
        expect(joinRelativeReference('css/site.css', 'https://x/a.png')).toBe('https://x/a.png');
    });
});

const asset = (dataUrl: string, bytes: number, text?: string, contentType?: string): InlinedAsset => ({
    dataUrl,
    bytes,
    text,
    contentType,
});

describe('inlineHtmlAssets', () => {
    const resolveUrl = (reference: string) =>
        reference.startsWith('http') ? reference : `/api/fs/files/doc/relative?path=${reference}`;

    it('embeds what the document refers to and leaves external URLs alone', async () => {
        const fetched: string[] = [];
        const html = '<img src="logo.png"><img src="https://example.com/x.png">';
        const out = await inlineHtmlAssets({
            html,
            resolveUrl,
            fetchAsset: async (url) => {
                fetched.push(url);
                return asset('data:image/png;base64,AAAA', 3);
            },
        });
        expect(out).toBe('<img src="data:image/png;base64,AAAA"><img src="https://example.com/x.png">');
        expect(fetched).toEqual(['/api/fs/files/doc/relative?path=logo.png']);
    });

    // PA-193: the app serves a user's scripts as text; the preview embeds
    // them as scripts again (a module script refuses any other type).
    it('embeds a script as a script whatever type it was served as', async () => {
        const html = '<script type="module" src="app.mjs"></script><img src="a.png">';
        const out = await inlineHtmlAssets({
            html,
            resolveUrl,
            fetchAsset: async (url) =>
                url.endsWith('app.mjs')
                    ? asset('data:text/plain;charset=utf-8;base64,ZXhwb3J0IHt9', 9)
                    : asset('data:image/png;base64,AAAA', 3),
        });
        expect(out).toBe(
            '<script type="module" src="data:text/javascript;charset=utf-8;base64,ZXhwb3J0IHt9"></script><img src="data:image/png;base64,AAAA">'
        );
        expect(withDataUrlType('data:;base64,AA', 'text/javascript')).toBe('data:text/javascript;base64,AA');
    });

    it('follows a stylesheet own url() one level, relative to the stylesheet', async () => {
        const out = await inlineHtmlAssets({
            html: '<link rel="stylesheet" href="css/site.css">',
            resolveUrl,
            fetchAsset: async (url) => {
                if (url.endsWith('site.css')) {
                    return asset('data:text/css;base64,x', 40, 'body{background:url(../img/bg.png)}', 'text/css');
                }
                return asset('data:image/png;base64,BBBB', 3);
            },
        });
        const embedded = /href="data:text\/css;charset=utf-8;base64,([^"]+)"/.exec(out);
        expect(embedded).not.toBeNull();
        expect(Buffer.from(embedded![1], 'base64').toString('utf8'))
            .toBe('body{background:url(data:image/png;base64,BBBB)}');
    });

    it('stops at the byte budget rather than embedding a whole video', async () => {
        const out = await inlineHtmlAssets({
            html: '<img src="small.png"><video src="huge.mp4"></video>',
            resolveUrl,
            fetchAsset: async (url) =>
                url.includes('huge')
                    ? asset('data:video/mp4;base64,CCCC', 50 * 1024 * 1024)
                    : asset('data:image/png;base64,AAAA', 8),
            maxTotalBytes: 1024,
        });
        expect(out).toBe('<img src="data:image/png;base64,AAAA"><video src="huge.mp4"></video>');
    });

    it('stops at the asset count', async () => {
        const out = await inlineHtmlAssets({
            html: '<img src="a.png"><img src="b.png">',
            resolveUrl,
            fetchAsset: async () => asset('data:image/png;base64,AAAA', 3),
            maxAssets: 1,
        });
        expect(out).toBe('<img src="data:image/png;base64,AAAA"><img src="b.png">');
    });

    it('fetches a file once however many places name it', async () => {
        const fetched: string[] = [];
        const out = await inlineHtmlAssets({
            html: '<link rel="stylesheet" href="css/site.css"><div style="background:url(css/bg.png)"></div>',
            resolveUrl,
            fetchAsset: async (url) => {
                fetched.push(url);
                if (url.endsWith('site.css')) {
                    return asset('data:text/css;base64,x', 20, 'i{background:url(bg.png)}', 'text/css');
                }
                return asset('data:image/png;base64,DDDD', 3);
            },
        });
        // css/bg.png is named by the stylesheet (as `bg.png`) and by the inline
        // style (as `css/bg.png`); both resolve to one URL.
        expect(fetched.filter((url) => url.includes('bg.png'))).toHaveLength(1);
        expect(out).toContain('style="background:url(data:image/png;base64,DDDD)"');
    });

    // PA-189: the fetcher is told what is left, so it can refuse a body from
    // its headers instead of downloading it first.
    it('tells the fetcher how many bytes are left', async () => {
        const budgets: number[] = [];
        await inlineHtmlAssets({
            html: '<img src="a.png"><img src="b.png"><img src="c.png">',
            resolveUrl,
            fetchAsset: async (_url, _wantText, maxBytes) => {
                budgets.push(maxBytes);
                return asset('data:image/png;base64,AAAA', 400);
            },
            maxTotalBytes: 1000,
        });
        expect(budgets).toEqual([1000, 600, 200]);
    });

    it('leaves a reference alone when the asset is not there', async () => {
        const out = await inlineHtmlAssets({
            html: '<img src="gone.png">',
            resolveUrl,
            fetchAsset: async () => null,
        });
        expect(out).toBe('<img src="gone.png">');
    });
});

describe('collectCssReferences', () => {
    it('reports each url() once', () => {
        expect(collectCssReferences('a{background:url(x.png)}b{background:url("x.png")}c{background:url(\'y.png\')}'))
            .toEqual(['x.png', 'y.png']);
    });
});

describe('base64OfText', () => {
    it('survives non-Latin text', () => {
        expect(Buffer.from(base64OfText('body::after{content:"日本語"}'), 'base64').toString('utf8'))
            .toBe('body::after{content:"日本語"}');
    });
});

describe('readBodyUpTo', () => {
    const response = (bytes: number, headers: Record<string, string> = {}) =>
        new Response(new Uint8Array(bytes), { headers });

    it('refuses a declared length over the budget without reading it', async () => {
        let reads = 0;
        const body = new ReadableStream<Uint8Array>(
            {
                pull(controller) {
                    reads += 1;
                    controller.enqueue(new Uint8Array(1024));
                },
            },
            { highWaterMark: 0 }
        );
        const res = new Response(body, { headers: { 'content-length': '5000000000', 'content-type': 'video/mp4' } });
        expect(await readBodyUpTo(res, 1024)).toBeNull();
        expect(reads).toBe(0);
    });

    it('stops reading an undeclared body once it passes the budget', async () => {
        expect(await readBodyUpTo(response(2048), 1024)).toBeNull();
    });

    it('returns the body with its type when it fits', async () => {
        const blob = await readBodyUpTo(response(16, { 'content-type': 'image/png' }), 1024);
        expect(blob?.size).toBe(16);
        expect(blob?.type).toBe('image/png');
    });
});
