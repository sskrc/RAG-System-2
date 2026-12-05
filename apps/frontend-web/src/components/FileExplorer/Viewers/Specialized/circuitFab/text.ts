// Text decoding shared by the circuit parsers and the content checks.

/** UTF-16 (LTspice writes it for some files) when there is a BOM or every other byte is NUL, else UTF-8. */
export function decodeText(bytes: Uint8Array): string {
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
    if (bytes.length >= 8 && bytes[1] === 0 && bytes[3] === 0 && bytes[5] === 0 && bytes[0] !== 0) return new TextDecoder('utf-16le').decode(bytes);
    const text = new TextDecoder('utf-8').decode(bytes);
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** The head as text, for the content checks. */
export const headText = (head: Uint8Array, max = 8192): string => decodeText(head.subarray(0, max));

export const lines = (text: string): string[] => text.split(/\r\n|\r|\n/);

/** A number for a table cell. */
export function fmt(n: number, digits = 6): string {
    if (!Number.isFinite(n)) return '';
    const a = Math.abs(n);
    if (a !== 0 && (a >= 1e7 || a < 1e-4)) return n.toExponential(Math.max(1, digits - 3));
    return String(Number(n.toPrecision(digits)));
}

export const formatBytes = (n: number): string => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);
