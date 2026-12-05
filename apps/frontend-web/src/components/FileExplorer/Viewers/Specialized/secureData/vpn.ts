import { table, utf8, type Doc, type Section } from './doc';

// VPN configuration (.ovpn OpenVPN, .wg WireGuard): shown as written, with
// every key, certificate-key block and pre-shared secret replaced by a mark.

const SECRET_BLOCKS = new Set(['key', 'tls-auth', 'tls-crypt', 'tls-crypt-v2', 'pkcs12', 'secret', 'auth-user-pass', 'dh']);
const SECRET_WG = new Set(['privatekey', 'presharedkey']);

const parseWireguard = (text: string): Doc => {
    const sections: Section[] = [];
    let current: Section | null = null;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/\s+#.*$/, '').trim();
        if (!line || line.startsWith('#') || line.startsWith(';')) continue;
        const head = /^\[(.+)\]$/.exec(line);
        if (head) {
            current = { heading: head[1], kv: [] };
            sections.push(current);
            continue;
        }
        const eq = line.indexOf('=');
        if (eq < 0 || !current) continue;
        const key = line.slice(0, eq).trim();
        const value = line.slice(eq + 1).trim();
        current.kv!.push([key, SECRET_WG.has(key.toLowerCase()) ? '@@hidden' : value]);
    }
    return { title: 'WireGuard', notes: [{ i18n: 'secretsHidden' }], sections };
};

const parseOpenVpn = (text: string): Doc => {
    const rows: string[][] = [];
    const blocks: string[][] = [];
    const remotes: string[] = [];
    let block: { name: string; lines: number } | null = null;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (block) {
            if (line === `</${block.name}>`) {
                blocks.push([block.name, String(block.lines), SECRET_BLOCKS.has(block.name) ? '@@hidden' : '@@embedded']);
                block = null;
            } else block.lines++;
            continue;
        }
        if (!line || line.startsWith('#') || line.startsWith(';')) continue;
        const open = /^<([a-z0-9-]+)>$/.exec(line);
        if (open) { block = { name: open[1], lines: 0 }; continue; }
        const space = line.search(/\s/);
        const key = space < 0 ? line : line.slice(0, space);
        const value = space < 0 ? '' : line.slice(space + 1).trim();
        if (key === 'remote') remotes.push(value);
        rows.push([key, value]);
    }
    const sections: Section[] = [];
    if (remotes.length) sections.push({ heading: 'remotes', kv: remotes.map((r): [string, string] => ['remote', r]) });
    sections.push({ heading: 'directives', table: table(['directive', 'value'], rows) });
    if (blocks.length) sections.push({ heading: 'embedded', table: table(['block', 'lines', 'content'], blocks) });
    return { title: 'OpenVPN', notes: [{ i18n: 'secretsHidden' }], sections };
};

export const parseVpn = (bytes: Uint8Array): Doc => {
    const text = utf8(bytes.subarray(0, Math.min(bytes.length, 4_000_000)));
    return /^\s*\[Interface\]/im.test(text) ? parseWireguard(text) : parseOpenVpn(text);
};
