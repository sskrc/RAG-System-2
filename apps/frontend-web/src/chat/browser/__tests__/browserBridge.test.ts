import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { BrowserBridge, BrowserBridgeError } from '../browserBridge';
import { BROWSER_OPS, browserChannelName, browserPageUrl, type BrowserRequest } from '../browserProtocol';

const publicFile = (name: string) => fileURLToPath(new URL(`../../../../public/${name}`, import.meta.url));
const envFile = fileURLToPath(new URL('../../../../../../deploy/content-security-policies.env', import.meta.url));

const open: { close(): void }[] = [];
afterEach(() => {
    while (open.length) open.pop()!.close();
});

/** The page's end of the channel, standing in for public/browser-page.js. */
const page = (conversation: string, answer: (request: BrowserRequest) => object | null) => {
    const channel = new BroadcastChannel(browserChannelName(conversation));
    open.push(channel);
    channel.onmessage = (event) => {
        const request = event.data as BrowserRequest;
        if (request?.kind !== 'req') return;
        const body = answer(request);
        if (body) channel.postMessage({ kind: 'res', id: request.id, ...body });
    };
    return channel;
};
const bridge = (conversation: string, options = {}) => {
    const made = new BrowserBridge(conversation, options);
    open.push(made);
    return made;
};

describe('the browser bridge', () => {
    it('sends a request with an id and gives the answer that carries it', async () => {
        const seen: BrowserRequest[] = [];
        page('c1', (request) => {
            seen.push(request);
            return { ok: true, result: { url: 'https://example.com/', title: 'Example Domain', state: 'complete', timedOut: false } };
        });
        const result = await bridge('c1').call('navigate', { url: 'https://example.com/' });
        expect(result.title).toBe('Example Domain');
        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatchObject({ kind: 'req', op: 'navigate', arg: { url: 'https://example.com/' } });
        expect(seen[0].id).toMatch(/\S/);
    });

    it('keeps two conversations apart and two calls apart', async () => {
        page('a', (request) => ({ ok: true, result: { conversation: 'a', op: request.op } }));
        page('b', () => ({ ok: true, result: { conversation: 'b' } }));
        const [first, second] = await Promise.all([
            bridge('a').call('ping', {}),
            bridge('b').call('ping', {}),
        ]);
        expect(first).toMatchObject({ conversation: 'a' });
        expect(second).toMatchObject({ conversation: 'b' });
    });

    it('turns the page\'s error into a rejection with its code', async () => {
        page('c2', () => ({ ok: false, error: 'no such element', code: 'x' }));
        const error = await bridge('c2').call('click', { ref: 3 }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(BrowserBridgeError);
        expect(error).toMatchObject({ failure: 'failed', message: 'no such element', code: 'x' });
    });

    it('says the page is not open when nothing answers a ping, and times out another call', async () => {
        const quiet = bridge('nobody', { pingTimeoutMs: 40 });
        await expect(quiet.ping()).rejects.toMatchObject({ failure: 'not_open' });
        await expect(quiet.call('snapshot', {}, { timeoutMs: 40 })).rejects.toMatchObject({ failure: 'timeout' });
    });

    it('stops a call that is aborted, and refuses one after close', async () => {
        const made = bridge('c3');
        const controller = new AbortController();
        const pending = made.call('snapshot', {}, { signal: controller.signal, timeoutMs: 5000 });
        controller.abort();
        await expect(pending).rejects.toMatchObject({ failure: 'aborted' });
        made.close();
        await expect(made.call('ping', {})).rejects.toMatchObject({ failure: 'closed' });
    });

    it('ends the calls that are waiting when it closes', async () => {
        const made = bridge('c4');
        const pending = made.call('snapshot', {}, { timeoutMs: 5000 });
        made.close();
        await expect(pending).rejects.toMatchObject({ failure: 'closed' });
    });

    it('names the page of a conversation', () => {
        expect(browserChannelName('abc')).toBe('chat-browser:abc');
        expect(browserPageUrl('a b&c')).toBe('/browser.html?c=a%20b%26c');
    });
});

describe('the browser page (public/browser.html, browser-page.js, browser-ops.js)', () => {
    it('answers every op of the protocol, and only those', () => {
        const source = readFileSync(publicFile('browser-page.js'), 'utf8');
        const handlers = source.slice(source.indexOf('const handlers = {'), source.indexOf('// One engine, one request at a time.'));
        const names = [...handlers.matchAll(/^ {2}async (\w+)\(/gm)].map((m) => m[1]);
        expect(names.sort()).toEqual([...BROWSER_OPS].sort());
    });

    it('carries the policy the server sends for it', () => {
        const env = readFileSync(envFile, 'utf8');
        const policy = env.match(/^BROWSER_PAGE_CONTENT_SECURITY_POLICY="([^"]*)"$/m)?.[1];
        expect(policy).toBeTruthy();
        const html = readFileSync(publicFile('browser.html'), 'utf8');
        const meta = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"/)?.[1];
        expect(meta).toBe(policy);
        expect(policy).toContain("'wasm-unsafe-eval'");
        expect(policy).toContain('worker-src');
        expect(policy!.replace("'wasm-unsafe-eval'", '')).not.toContain("'unsafe-eval'");
    });

    it('puts an argument into a script as JSON and nothing else', async () => {
        const ops = (await import(/* @vite-ignore */ pathToFileURL(publicFile('browser-ops.js')).href)) as {
            script: (fn: (arg: unknown) => unknown, arg: unknown) => string;
        };
        const echo = (arg: unknown) => JSON.stringify(arg);
        for (const arg of [
            { selector: `a'); alert(1); ('` },
            { text: '"; document.body.remove(); "' },
            { text: '   ${1+1} `x`' },
            { selector: '</script>' },
        ]) {
            const run = new Function(`return ${ops.script(echo, arg)}`) as () => string;
            expect(JSON.parse(run())).toEqual(arg);
        }
    });

    it('sends functions that need nothing outside themselves (they run as source, in the page)', async () => {
        const ops = (await import(/* @vite-ignore */ pathToFileURL(publicFile('browser-ops.js')).href)) as Record<string, unknown>;
        const document = { querySelector: () => null, querySelectorAll: () => [] };
        for (const name of ['click', 'type']) {
            const source = (ops[name] as (arg: unknown) => unknown).toString();
            // A name the function leans on that is not its own is a ReferenceError in the page.
            const run = runInNewContext(`(${source})`, { document, JSON, Number }) as (arg: unknown) => string;
            expect(JSON.parse(run({ ref: 1, selector: 'a', text: 'x' })), name).toEqual({ ok: false, error: 'no such element' });
        }
    });
});
