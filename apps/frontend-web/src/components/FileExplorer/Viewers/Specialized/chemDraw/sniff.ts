/**
 * `.smi` is also SAMI, a subtitle format (`<SAMI>` ... `<SYNC Start=...>`).
 * The head of a SMILES file is lines of atoms, branches and bonds; SAMI is
 * markup and never passes the character test.
 */

const SMILES_CHARS = /^[A-Za-z0-9@+\-[\]()=#$:/\\.%*]+$/;

export function looksLikeSmiles(head: Uint8Array): boolean {
    const text = new TextDecoder().decode(head.subarray(0, Math.min(head.length, 4096))).replace(/^\uFEFF/, '');
    if (/^\s*<\s*sami\b/i.test(text)) return false;
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
    if (lines.length === 0) return false;
    // A header row ("SMILES name") is fine; every other line starts with a SMILES token.
    const first = lines.slice(0, 20);
    const ok = first.filter(l => SMILES_CHARS.test(l.split(/\s+/)[0] ?? ''));
    return ok.length >= Math.max(1, Math.ceil(first.length * 0.8));
}
