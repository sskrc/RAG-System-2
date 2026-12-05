import { b64decode, fmtDate, utf8, type Doc, type Section, type Val, FormatError } from './doc';

// A JSON Web Token (.jwt): header and payload pretty-printed, the time claims
// as dates. The signature is only measured, never verified.

const TIME_CLAIMS = ['exp', 'nbf', 'iat', 'auth_time'];

const decodeJson = (part: string): unknown => {
    try {
        return JSON.parse(utf8(b64decode(part)));
    } catch {
        throw new FormatError('jwt');
    }
};

export const parseJwt = (bytes: Uint8Array): Doc => {
    const text = utf8(bytes.subarray(0, Math.min(bytes.length, 200000)));
    const m = /([A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{2,}\.[A-Za-z0-9_-]*)(?:\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+))?/.exec(text);
    if (!m) throw new FormatError('jwt');
    const parts = m[0].split('.');
    const header = decodeJson(parts[0]) as Record<string, unknown>;
    const encrypted = parts.length === 5;
    const notes: Val[] = [{ i18n: 'jwtNotVerified' }];
    const sections: Section[] = [{ heading: 'header', text: JSON.stringify(header, null, 2) }];
    if (header && header.alg === 'none') notes.push({ i18n: 'jwtAlgNone' });
    if (encrypted) {
        notes.push({ i18n: 'jwtEncrypted' });
    } else {
        const payload = decodeJson(parts[1]);
        sections.push({ heading: 'payload', text: JSON.stringify(payload, null, 2) });
        if (payload && typeof payload === 'object') {
            const claims = payload as Record<string, unknown>;
            const kv: [string, Val][] = [];
            for (const key of TIME_CLAIMS) {
                const v = claims[key];
                if (typeof v === 'number') {
                    const ms = v * 1000;
                    kv.push([key, `${fmtDate(ms)}${key === 'exp' ? ` (${ms < Date.now() ? 'expired' : 'valid'})` : ''}`]);
                }
            }
            if (kv.length) sections.splice(1, 0, { heading: 'times', kv });
        }
        sections.push({ heading: 'signature', kv: [['size', { i18n: 'signatureBytes', params: { count: Math.floor(((parts[2] ?? '').length * 3) / 4) } }]] });
    }
    return { title: 'JWT', notes, sections };
};
