// Chess: FEN / EPD positions and PGN records. The movetext is read with a
// SAN resolver that finds the one piece that can make the move (pins and
// checks are honoured, so "Nbd7" and "Nd7" resolve like they do in a real
// game); the full rules (draws, repetition) are not checked.

import type { InfoRows, PlyEntry } from './types';
import { MAX_GAMES, MAX_PLIES } from './types';
import { splitLines } from './text';

/** Square index = rank-from-top * 8 + file, so index 0 is a8 and 63 is h1 (FEN order). */
export interface ChessPosition {
    board: string[]; // '' or one of PNBRQKpnbrqk
    turn: 'w' | 'b';
    castling: string; // subset of KQkq
    ep: number; // en-passant target square or -1
    halfmove: number;
    fullmove: number;
}

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const squareIndex = (name: string): number => (8 - Number(name[1])) * 8 + (name.charCodeAt(0) - 97);

function parseFen(fen: string): ChessPosition | null {
    const parts = fen.trim().split(/\s+/);
    const rows = parts[0].split('/');
    if (rows.length !== 8) return null;
    const board: string[] = [];
    for (const row of rows) {
        let n = 0;
        for (const ch of row) {
            if (ch >= '1' && ch <= '8') {
                for (let i = 0; i < Number(ch); i++) { board.push(''); n++; }
            } else if ('PNBRQKpnbrqk'.includes(ch)) {
                board.push(ch); n++;
            } else return null;
        }
        if (n !== 8) return null;
    }
    const turn = parts[1] === 'b' ? 'b' : 'w';
    const castling = parts[2] && parts[2] !== '-' ? parts[2].replace(/[^KQkq]/g, '') : '';
    const ep = parts[3] && /^[a-h][36]$/.test(parts[3]) ? squareIndex(parts[3]) : -1;
    return {
        board, turn, castling, ep,
        halfmove: Number(parts[4]) || 0,
        fullmove: Number(parts[5]) || 1,
    };
}

const isWhite = (p: string) => p !== '' && p === p.toUpperCase();
const colorOf = (p: string): 'w' | 'b' => (isWhite(p) ? 'w' : 'b');

const KNIGHT = [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]];
const KING = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const ORTH = [[1, 0], [-1, 0], [0, 1], [0, -1]];

function attacked(board: string[], sq: number, by: 'w' | 'b'): boolean {
    const f = sq % 8, r = Math.floor(sq / 8);
    const at = (ff: number, rr: number) => (ff < 0 || ff > 7 || rr < 0 || rr > 7 ? null : board[rr * 8 + ff]);
    const own = (p: string | null, kind: string) => p !== null && p !== '' && colorOf(p) === by && p.toUpperCase() === kind;
    for (const [df, dr] of KNIGHT) if (own(at(f + df, r + dr), 'N')) return true;
    for (const [df, dr] of KING) if (own(at(f + df, r + dr), 'K')) return true;
    // A white pawn one rank below (higher index) attacks upward.
    const pr = by === 'w' ? r + 1 : r - 1;
    if (own(at(f - 1, pr), 'P') || own(at(f + 1, pr), 'P')) return true;
    for (const dirs of [DIAG, ORTH]) {
        for (const [df, dr] of dirs) {
            let ff = f + df, rr = r + dr;
            while (ff >= 0 && ff < 8 && rr >= 0 && rr < 8) {
                const p = board[rr * 8 + ff];
                if (p) {
                    const u = p.toUpperCase();
                    if (colorOf(p) === by && (u === 'Q' || u === (dirs === DIAG ? 'B' : 'R'))) return true;
                    break;
                }
                ff += df; rr += dr;
            }
        }
    }
    return false;
}

export interface ChessMove { from: number; to: number; promotion?: string; }

/** Whether the piece on `from` can geometrically reach `to` (captures included, castling excluded). */
function canReach(pos: ChessPosition, from: number, to: number): boolean {
    const p = pos.board[from];
    if (!p) return false;
    const target = pos.board[to];
    if (target && colorOf(target) === colorOf(p)) return false;
    const f = from % 8, r = Math.floor(from / 8), tf = to % 8, tr = Math.floor(to / 8);
    const df = tf - f, dr = tr - r;
    const clear = () => {
        const sf = Math.sign(df), sr = Math.sign(dr);
        let ff = f + sf, rr = r + sr;
        while (ff !== tf || rr !== tr) {
            if (pos.board[rr * 8 + ff]) return false;
            ff += sf; rr += sr;
        }
        return true;
    };
    switch (p.toUpperCase()) {
        case 'N': return (Math.abs(df) === 1 && Math.abs(dr) === 2) || (Math.abs(df) === 2 && Math.abs(dr) === 1);
        case 'K': return Math.max(Math.abs(df), Math.abs(dr)) === 1;
        case 'B': return Math.abs(df) === Math.abs(dr) && df !== 0 && clear();
        case 'R': return (df === 0) !== (dr === 0) && clear();
        case 'Q': return ((df === 0) !== (dr === 0) || (Math.abs(df) === Math.abs(dr) && df !== 0)) && clear();
        case 'P': {
            const dir = isWhite(p) ? -1 : 1;
            const start = isWhite(p) ? 6 : 1;
            if (df === 0 && !target) {
                if (dr === dir) return true;
                return r === start && dr === 2 * dir && !pos.board[(r + dir) * 8 + f];
            }
            if (Math.abs(df) === 1 && dr === dir) return !!target || to === pos.ep;
            return false;
        }
        default: return false;
    }
}

/** Castling rights that a move from or to this corner square removes. */
const CORNER_RIGHT: Record<number, string> = { 63: 'K', 56: 'Q', 7: 'k', 0: 'q' };

function applyMove(pos: ChessPosition, m: ChessMove): ChessPosition {
    const board = pos.board.slice();
    const p = board[m.from];
    const u = p.toUpperCase();
    const white = isWhite(p);
    let castling = pos.castling;
    let ep = -1;
    const captured = board[m.to];
    board[m.from] = '';
    if (u === 'P' && m.to === pos.ep && !captured) board[m.to + (white ? 8 : -8)] = '';
    if (u === 'P' && Math.abs(m.to - m.from) === 16) ep = (m.to + m.from) / 2;
    board[m.to] = m.promotion ? (white ? m.promotion.toUpperCase() : m.promotion.toLowerCase()) : p;
    if (u === 'K' && Math.abs((m.to % 8) - (m.from % 8)) === 2) {
        const rank = Math.floor(m.from / 8) * 8;
        if (m.to % 8 === 6) { board[rank + 5] = board[rank + 7]; board[rank + 7] = ''; }
        else { board[rank + 3] = board[rank]; board[rank] = ''; }
    }
    if (u === 'K') castling = castling.replace(white ? /[KQ]/g : /[kq]/g, '');
    for (const sq of [m.from, m.to]) {
        const right = CORNER_RIGHT[sq];
        if (right) castling = castling.replace(right, '');
    }
    return {
        board, turn: pos.turn === 'w' ? 'b' : 'w', castling, ep,
        halfmove: u === 'P' || captured ? 0 : pos.halfmove + 1,
        fullmove: pos.fullmove + (pos.turn === 'b' ? 1 : 0),
    };
}

const legal = (pos: ChessPosition, m: ChessMove): boolean => {
    const next = applyMove(pos, m);
    const k = next.board.indexOf(pos.turn === 'w' ? 'K' : 'k');
    return k < 0 || !attacked(next.board, k, pos.turn === 'w' ? 'b' : 'w');
};

/** Resolve a SAN token on a position. Returns null when no piece can make the move. */
function resolveSan(pos: ChessPosition, raw: string): ChessMove | null {
    const san = raw.replace(/[+#!?]+$/g, '').trim();
    const me = pos.turn;
    const rank1 = me === 'w' ? 7 : 0;
    if (/^[O0]-[O0](-[O0])?$/.test(san)) {
        const from = rank1 * 8 + 4;
        const k = pos.board[from];
        if (!k || k.toUpperCase() !== 'K' || colorOf(k) !== me) return null;
        return { from, to: rank1 * 8 + (san.length > 3 ? 2 : 6) };
    }
    const m = /^([KQRBN])?([a-h])?([1-8])?x?([a-h][1-8])(?:=?([QRBN]))?$/.exec(san);
    if (!m) return null;
    const piece = m[1] ?? 'P';
    const to = squareIndex(m[4]);
    const fileHint = m[2] !== undefined ? m[2].charCodeAt(0) - 97 : -1;
    const rankHint = m[3] !== undefined ? 8 - Number(m[3]) : -1;
    for (let from = 0; from < 64; from++) {
        const p = pos.board[from];
        if (!p || colorOf(p) !== me || p.toUpperCase() !== piece) continue;
        if (fileHint >= 0 && from % 8 !== fileHint) continue;
        if (rankHint >= 0 && Math.floor(from / 8) !== rankHint) continue;
        if (!canReach(pos, from, to)) continue;
        const mv: ChessMove = { from, to, promotion: m[5] };
        if (legal(pos, mv)) return mv;
    }
    return null;
}

// ───────────────────────── PGN ─────────────────────────

export interface PgnMoveText {
    san: string;
    nag: string;
    comment: string;
    variations: string[];
}

export interface PgnGameRaw {
    tags: Array<[string, string]>;
    movetext: string;
}

export function splitPgn(text: string): PgnGameRaw[] {
    const games: PgnGameRaw[] = [];
    let tags: Array<[string, string]> = [];
    let body: string[] = [];
    let inBody = false;
    const flush = () => {
        if (tags.length || body.join('').trim()) games.push({ tags, movetext: body.join('\n') });
        tags = []; body = []; inBody = false;
    };
    for (const line of splitLines(text.replace(/^\uFEFF/, ''))) {
        const t = /^\s*\[\s*(\w+)\s+"((?:[^"\\]|\\.)*)"\s*\]\s*$/.exec(line);
        if (t) {
            if (inBody) flush();
            tags.push([t[1], t[2].replace(/\\(["\\])/g, '$1')]);
            continue;
        }
        if (line.startsWith('%')) continue;
        if (line.trim()) inBody = true;
        body.push(line);
        if (games.length >= MAX_GAMES) break;
    }
    flush();
    return games.filter((g) => g.tags.length > 0 || /[a-hKQRBNO]/.test(g.movetext));
}

const NAG_SYMBOLS: Record<number, string> = {
    1: '!', 2: '?', 3: '!!', 4: '??', 5: '!?', 6: '?!', 10: '=', 13: '∞', 14: '⩲', 15: '⩱', 16: '±', 17: '∓', 18: '+-', 19: '-+',
};

const RESULTS = new Set(['1-0', '0-1', '1/2-1/2', '*']);

/** Mainline moves with their comments; variations are kept as text beside the move they replace. */
function parseMovetext(text: string): { moves: PgnMoveText[]; lead: string; result: string } {
    const moves: PgnMoveText[] = [];
    let lead = '';
    let result = '';
    let i = 0;
    const n = text.length;
    let depth = 0;
    let varBuf = '';
    const last = () => moves[moves.length - 1];
    const addComment = (c: string) => {
        const s = c.trim();
        if (!s) return;
        if (depth > 0) { varBuf += ` {${s}}`; return; }
        if (moves.length === 0) lead += (lead ? '\n' : '') + s;
        else last().comment += (last().comment ? '\n' : '') + s;
    };
    while (i < n) {
        const ch = text[i];
        if (/\s/.test(ch)) { i++; continue; }
        if (ch === '{' || ch === ';') {
            const end = text.indexOf(ch === '{' ? '}' : '\n', i + 1);
            addComment(text.slice(i + 1, end < 0 ? n : end));
            i = end < 0 ? n : end + 1;
            continue;
        }
        if (ch === '(') {
            if (depth === 0) varBuf = ''; else varBuf += ' (';
            depth++; i++;
            continue;
        }
        if (ch === ')') {
            depth = Math.max(0, depth - 1);
            if (depth === 0) {
                if (moves.length && varBuf.trim()) last().variations.push(varBuf.trim());
                varBuf = '';
            } else varBuf += ' )';
            i++;
            continue;
        }
        let j = i;
        while (j < n && !/[\s{}();]/.test(text[j])) j++;
        const tok = text.slice(i, j);
        i = j;
        if (depth > 0) { varBuf += (varBuf ? ' ' : '') + tok; continue; }
        if (RESULTS.has(tok)) { result = tok; continue; }
        if (/^\d+\.*$/.test(tok)) continue;
        if (tok.startsWith('$')) {
            const sym = NAG_SYMBOLS[Number(tok.slice(1))];
            if (sym && moves.length) last().nag += sym;
            continue;
        }
        const t2 = tok.replace(/^\d+\.+/, '');
        if (!t2) continue;
        const bang = /[!?]+$/.exec(t2);
        if (moves.length >= MAX_PLIES) break;
        moves.push({ san: t2.replace(/[!?]+$/, ''), nag: bang ? bang[0] : '', comment: '', variations: [] });
    }
    return { moves, lead, result };
}

export interface ChessPly extends PlyEntry {
    from: number;
    to: number;
}

export interface ChessGame {
    info: InfoRows;
    positions: ChessPosition[];
    plies: ChessPly[];
    lead: string;
    result: string;
    /** A move that could not be resolved on the board: the record is shown up to the move before it. */
    brokenAt?: { index: number; san: string };
    /** Operations (EPD) that came with the position. */
    ops?: InfoRows;
}

const SEVEN_TAGS = ['Event', 'Site', 'Date', 'Round', 'White', 'Black', 'Result'];

/** "12. " before White's move, "12… " before Black's move only at the start of the record. */
function numberPrefix(before: ChessPosition, first: boolean): string {
    if (before.turn === 'w') return `${before.fullmove}. `;
    return first ? `${before.fullmove}… ` : '';
}

export function buildChessGame(raw: PgnGameRaw): ChessGame {
    const tag = (k: string) => raw.tags.find((t) => t[0] === k)?.[1];
    const startFen = tag('SetUp') === '0' ? undefined : tag('FEN');
    const start = (startFen && parseFen(startFen)) || parseFen(START_FEN)!;
    const { moves, lead, result } = parseMovetext(raw.movetext);
    const positions = [start];
    const plies: ChessPly[] = [];
    let brokenAt: ChessGame['brokenAt'];
    let pos = start;
    for (let i = 0; i < moves.length; i++) {
        const mv = moves[i];
        const before = pos;
        if (mv.san === 'Z0' || mv.san === '--' || mv.san === '@@@@') {
            pos = { ...pos, board: pos.board.slice(), turn: pos.turn === 'w' ? 'b' : 'w', ep: -1 };
            positions.push(pos);
            plies.push({ label: `${numberPrefix(before, i === 0)}${mv.san}`, from: -1, to: -1 });
            continue;
        }
        const resolved = resolveSan(pos, mv.san);
        if (!resolved) { brokenAt = { index: i, san: mv.san }; break; }
        pos = applyMove(pos, resolved);
        positions.push(pos);
        plies.push({
            label: `${numberPrefix(before, i === 0)}${mv.san}${mv.nag}`,
            note: mv.comment || undefined,
            extra: mv.variations.length ? mv.variations : undefined,
            from: resolved.from,
            to: resolved.to,
        });
    }
    const info: InfoRows = [];
    for (const k of SEVEN_TAGS) { const v = tag(k); if (v && v !== '?' && v !== '????.??.??') info.push([k, v]); }
    for (const [k, v] of raw.tags) if (!SEVEN_TAGS.includes(k) && v && v !== '?' && k !== 'SetUp') info.push([k, v]);
    return { info, positions, plies, lead, result: result || tag('Result') || '', brokenAt };
}

/** A one-line description of the game for the list: "White – Black". */
export function pgnHeadline(g: PgnGameRaw): { title: string; sub: string } {
    const get = (k: string) => g.tags.find((t) => t[0] === k)?.[1] ?? '';
    const w = get('White'), b = get('Black');
    const title = w || b ? `${w || '?'} – ${b || '?'}` : get('Event') || '—';
    const sub = [get('Result'), get('Date').replace(/\.\?\?/g, ''), get('Event')].filter((s) => s && s !== '?').join(' · ');
    return { title, sub };
}

// ───────────────────────── FEN / EPD ─────────────────────────

/** EPD: four FEN fields, then `opcode operands;` pairs. */
function parseEpdLine(line: string): { pos: ChessPosition; ops: InfoRows } | null {
    const m = /^\s*(\S+\s+[wb]\s+\S+\s+\S+)\s*(.*)$/.exec(line);
    if (!m) return null;
    const pos = parseFen(m[1]);
    if (!pos) return null;
    const ops: InfoRows = [];
    const re = /\s*([A-Za-z_][A-Za-z0-9_]*)\s*((?:"[^"]*"|[^;"])*);/g;
    let o: RegExpExecArray | null;
    while ((o = re.exec(m[2])) !== null) ops.push([o[1], o[2].trim().replace(/^"|"$/g, '')]);
    return { pos, ops };
}

/** FEN or EPD file: every non-empty line is a position. */
export function parsePositionFile(text: string): Array<{ title: string; game: ChessGame }> {
    const out: Array<{ title: string; game: ChessGame }> = [];
    for (const raw of splitLines(text)) {
        const line = raw.trim();
        if (!line || line.startsWith('#') || line.startsWith('%')) continue;
        const epd = parseEpdLine(line);
        if (!epd) continue;
        const id = epd.ops.find((o) => o[0] === 'id')?.[1];
        out.push({
            title: id || line.split(' ')[0].slice(0, 28),
            game: { info: [], positions: [epd.pos], plies: [], lead: '', result: '', ops: epd.ops },
        });
        if (out.length >= MAX_GAMES) break;
    }
    return out;
}
