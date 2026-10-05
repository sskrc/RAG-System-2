/**
 * Reads a WebAudioFont preset file as data.
 *
 * A preset file is JavaScript that assigns one object literal to a global:
 *
 *     console.log('load _tone_0000_JCLive_sf2_file');
 *     var _tone_0000_JCLive_sf2_file={
 *         zones:[
 *             { midi:0 ,originalPitch:2400 ,ahdsr:true ,file:'SUQz…' }
 *             //_tone.Gd_pno_B6_R_
 *         ]
 *     };
 *
 * The player used to load it with a `<script>` tag, which ran a third party's
 * code in the app's origin and needed that host in the page's CSP
 * (spa-csp-2026-10-05.md). The object is a plain literal - unquoted or quoted
 * keys, single- or double-quoted strings, numbers, booleans, `//` and `/* *\/`
 * comments - so this reads it instead of running it. Anything else (a call, an
 * expression, a reference) makes the file unreadable: `null`, the same as a
 * file that failed to load.
 */

export type WafValue = string | number | boolean | null | WafValue[] | { [key: string]: WafValue };

/** Keys that would reach the prototype instead of being data. */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

class Reader {
    private pos = 0;
    private readonly text: string;

    constructor(text: string) {
        this.text = text;
    }

    fail(): never {
        throw new SyntaxError(`unexpected input at ${this.pos}`);
    }

    /** Whitespace and comments. */
    skip(): void {
        const text = this.text;
        for (;;) {
            const c = text.charCodeAt(this.pos);
            if (c === 32 || c === 9 || c === 10 || c === 13 || c === 0xfeff) {
                this.pos++;
            } else if (c === 47 /* / */ && text.charCodeAt(this.pos + 1) === 47) {
                const end = text.indexOf('\n', this.pos);
                this.pos = end < 0 ? text.length : end + 1;
            } else if (c === 47 && text.charCodeAt(this.pos + 1) === 42 /* * */) {
                const end = text.indexOf('*/', this.pos + 2);
                if (end < 0) this.fail();
                this.pos = end + 2;
            } else {
                return;
            }
        }
    }

    peek(): string {
        this.skip();
        return this.text[this.pos] ?? '';
    }

    expect(char: string): void {
        if (this.peek() !== char) this.fail();
        this.pos++;
    }

    at(): number {
        return this.pos;
    }

    seek(pos: number): void {
        this.pos = pos;
    }

    value(depth = 0): WafValue {
        if (depth > 32) this.fail();
        const c = this.peek();
        if (c === '{') return this.object(depth);
        if (c === '[') return this.array(depth);
        if (c === "'" || c === '"') return this.string();
        if (c === '-' || c === '+' || c === '.' || (c >= '0' && c <= '9')) return this.number();
        const word = this.identifier();
        if (word === 'true') return true;
        if (word === 'false') return false;
        if (word === 'null' || word === 'undefined') return null;
        return this.fail();
    }

    object(depth: number): { [key: string]: WafValue } {
        this.expect('{');
        const result: { [key: string]: WafValue } = {};
        while (this.peek() !== '}') {
            const c = this.peek();
            const key = c === "'" || c === '"' ? this.string() : c >= '0' && c <= '9' ? String(this.number()) : this.identifier();
            this.expect(':');
            const item = this.value(depth + 1);
            if (!UNSAFE_KEYS.has(key)) result[key] = item;
            if (this.peek() !== ',') break;
            this.pos++;
        }
        this.expect('}');
        return result;
    }

    array(depth: number): WafValue[] {
        this.expect('[');
        const result: WafValue[] = [];
        while (this.peek() !== ']') {
            result.push(this.value(depth + 1));
            if (this.peek() !== ',') break;
            this.pos++;
        }
        this.expect(']');
        return result;
    }

    string(): string {
        const text = this.text;
        const quote = text[this.pos];
        let out = '';
        let start = ++this.pos;
        for (;;) {
            const c = text[this.pos];
            if (c === undefined || c === '\n') this.fail();
            if (c === quote) {
                out += text.slice(start, this.pos++);
                return out;
            }
            if (c === '\\') {
                out += text.slice(start, this.pos);
                const escaped = text[this.pos + 1];
                if (escaped === undefined) this.fail();
                if (escaped === 'u') {
                    const hex = text.slice(this.pos + 2, this.pos + 6);
                    if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail();
                    out += String.fromCharCode(parseInt(hex, 16));
                    this.pos += 6;
                } else {
                    out += ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' } as Record<string, string>)[escaped] ?? escaped;
                    this.pos += 2;
                }
                start = this.pos;
            } else {
                this.pos++;
            }
        }
    }

    number(): number {
        const match = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(this.text.slice(this.pos, this.pos + 64));
        if (!match) this.fail();
        this.pos += match[0].length;
        return Number(match[0]);
    }

    identifier(): string {
        const match = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(this.text.slice(this.pos, this.pos + 256));
        if (!match) this.fail();
        this.pos += match[0].length;
        return match[0];
    }
}

/**
 * The object a preset file assigns to `variableName` (`var NAME = {…}` or
 * `NAME = {…}`), or null when the file has no such assignment, its value is
 * not a plain literal, or it has no `zones` array.
 */
export function parseWafPreset(source: string, variableName: string): { zones: WafValue[] } & Record<string, WafValue> | null {
    const escaped = variableName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const assignment = new RegExp(`(?:^|[\\s;])(?:var\\s+|window\\.)?${escaped}\\s*=`, 'm').exec(source);
    if (!assignment) return null;
    const reader = new Reader(source);
    reader.seek(assignment.index + assignment[0].length);
    try {
        const value = reader.value();
        if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
        if (!Array.isArray(value.zones)) return null;
        return value as { zones: WafValue[] } & Record<string, WafValue>;
    } catch {
        return null;
    }
}
