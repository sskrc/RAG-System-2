// Shogi: KIF / KI2 (Japanese text, Shift_JIS as often as UTF-8), CSA, JKF
// (JSON), SFEN and USI. Every format is turned into a start position plus a
// list of moves, and the positions are replayed from there.

import type { InfoRows, PlyEntry } from './types';
import { MAX_GAMES, MAX_PLIES } from './types';
import { digitOf, splitLines, toFullWidthDigit, toKanjiDigit } from './text';

/** CSA piece codes. */
export type Kind = 'FU' | 'KY' | 'KE' | 'GI' | 'KI' | 'KA' | 'HI' | 'OU' | 'TO' | 'NY' | 'NK' | 'NG' | 'UM' | 'RY';
export type HandKind = 'FU' | 'KY' | 'KE' | 'GI' | 'KI' | 'KA' | 'HI';
export const HAND_KINDS: HandKind[] = ['HI', 'KA', 'KI', 'GI', 'KE', 'KY', 'FU'];

export interface Piece { side: 0 | 1; kind: Kind; } // side 0 = sente (black, ▲), 1 = gote (white, △)

/** Cell index = (rank - 1) * 9 + (9 - file): the left-most column on screen is file 9. */
export interface ShogiPosition {
    board: Array<Piece | null>;
    hands: [Partial<Record<HandKind, number>>, Partial<Record<HandKind, number>>];
    turn: 0 | 1;
}

export const cellOf = (file: number, rank: number) => (rank - 1) * 9 + (9 - file);

const PROMOTED: Partial<Record<Kind, Kind>> = { FU: 'TO', KY: 'NY', KE: 'NK', GI: 'NG', KA: 'UM', HI: 'RY' };
const UNPROMOTED: Partial<Record<Kind, HandKind>> = {
    TO: 'FU', NY: 'KY', NK: 'KE', NG: 'GI', UM: 'KA', RY: 'HI', FU: 'FU', KY: 'KY', KE: 'KE', GI: 'GI', KI: 'KI', KA: 'KA', HI: 'HI',
};

export const KIND_CHAR: Record<Kind, string> = {
    FU: '歩', KY: '香', KE: '桂', GI: '銀', KI: '金', KA: '角', HI: '飛', OU: '玉', TO: 'と', NY: '杏', NK: '圭', NG: '全', UM: '馬', RY: '龍',
};

const CHAR_KIND: Record<string, Kind> = {
    歩: 'FU', 香: 'KY', 桂: 'KE', 銀: 'GI', 金: 'KI', 角: 'KA', 飛: 'HI', 玉: 'OU', 王: 'OU', と: 'TO', 杏: 'NY', 圭: 'NK', 全: 'NG', 馬: 'UM', 龍: 'RY', 竜: 'RY',
};

const HIRATE_ROWS = [
    ['KY', 'KE', 'GI', 'KI', 'OU', 'KI', 'GI', 'KE', 'KY'],
    [null, 'HI', null, null, null, null, null, 'KA', null],
    ['FU', 'FU', 'FU', 'FU', 'FU', 'FU', 'FU', 'FU', 'FU'],
] as const;

function hirate(): ShogiPosition {
    const board: ShogiPosition['board'] = new Array(81).fill(null);
    for (let c = 0; c < 9; c++) {
        for (let r = 0; r < 3; r++) {
            const k = HIRATE_ROWS[r][c];
            if (k) {
                board[r * 9 + c] = { side: 1, kind: k };
                // The sente side is the same picture rotated by 180 degrees.
                board[(8 - r) * 9 + (8 - c)] = { side: 0, kind: k };
            }
        }
    }
    return { board, hands: [{}, {}], turn: 0 };
}

/** Pieces the upper player (gote) lacks in each handicap, as [file, rank]; the sente side is untouched. */
const HANDICAPS: Record<string, Array<[number, number]>> = {
    平手: [],
    香落ち: [[1, 1]], 左香落ち: [[1, 1]], 右香落ち: [[9, 1]],
    角落ち: [[8, 2]], 飛車落ち: [[2, 2]], 飛香落ち: [[2, 2], [1, 1]],
    二枚落ち: [[2, 2], [8, 2]], 三枚落ち: [[2, 2], [8, 2], [9, 1]],
    四枚落ち: [[2, 2], [8, 2], [9, 1], [1, 1]],
    五枚落ち: [[2, 2], [8, 2], [9, 1], [1, 1], [2, 1]], 左五枚落ち: [[2, 2], [8, 2], [9, 1], [1, 1], [8, 1]],
    六枚落ち: [[2, 2], [8, 2], [9, 1], [1, 1], [2, 1], [8, 1]],
    八枚落ち: [[2, 2], [8, 2], [9, 1], [1, 1], [2, 1], [8, 1], [3, 1], [7, 1]],
    十枚落ち: [[2, 2], [8, 2], [9, 1], [1, 1], [2, 1], [8, 1], [3, 1], [7, 1], [4, 1], [6, 1]],
};

function handicapPosition(name: string): ShogiPosition | null {
    const key = name.replace(/\s/g, '');
    const removed = HANDICAPS[key];
    if (!removed) return null;
    const pos = hirate();
    for (const [f, r] of removed) pos.board[cellOf(f, r)] = null;
    if (removed.length) pos.turn = 1;
    return pos;
}

function clonePosition(p: ShogiPosition): ShogiPosition {
    return { board: p.board.slice(), hands: [{ ...p.hands[0] }, { ...p.hands[1] }], turn: p.turn };
}

export interface ShogiMove {
    side: 0 | 1;
    /** [file, rank] of the origin, or null for a drop. */
    from: [number, number] | null;
    to: [number, number];
    /** The piece that stands on `to` afterwards (promotion applied). */
    kind: Kind;
    label: string;
    comment?: string;
}

function applyShogiMove(pos: ShogiPosition, m: ShogiMove): ShogiPosition {
    const next = clonePosition(pos);
    const hand = next.hands[m.side];
    if (m.from) {
        const fc = cellOf(m.from[0], m.from[1]);
        next.board[fc] = null;
    } else {
        const hk = UNPROMOTED[m.kind] ?? 'FU';
        if (hand[hk]) hand[hk] = hand[hk]! - 1;
    }
    const tc = cellOf(m.to[0], m.to[1]);
    const cap = next.board[tc];
    if (cap) {
        const hk = UNPROMOTED[cap.kind];
        if (hk) hand[hk] = (hand[hk] ?? 0) + 1;
    }
    next.board[tc] = { side: m.side, kind: m.kind };
    next.turn = m.side === 0 ? 1 : 0;
    return next;
}

const SIDE_MARK = ['▲', '△'];

function moveLabel(m: Pick<ShogiMove, 'side' | 'from' | 'to' | 'kind'> & { promote?: boolean; same?: boolean }): string {
    const sq = m.same ? '同' : `${toFullWidthDigit(m.to[0])}${toKanjiDigit(m.to[1])}`;
    const base = m.kind === 'RY' || m.kind === 'UM' || m.kind === 'TO' || m.kind === 'NY' || m.kind === 'NK' || m.kind === 'NG'
        ? (m.promote ? KIND_CHAR[UNPROMOTED[m.kind] as Kind] : KIND_CHAR[m.kind])
        : KIND_CHAR[m.kind];
    return `${SIDE_MARK[m.side]}${sq}${base}${m.promote ? '成' : ''}${m.from ? '' : '打'}`;
}

export interface ShogiRecord {
    info: InfoRows;
    start: ShogiPosition;
    moves: ShogiMove[];
    /** The last line of the record: 投了, 詰み, ... */
    ending?: string;
    comment?: string;
    /** Number of variations (変化) in the file that the board does not follow. */
    variations: number;
    /** A move that could not be placed: the record stops before it. */
    brokenAt?: { index: number; text: string };
    /** Which side moves first (for formats that do not mark it). */
    startsWith: 0 | 1;
}

export interface ShogiPly extends PlyEntry { move: ShogiMove | null }

export function replay(rec: ShogiRecord): ShogiPosition[] {
    const out = [rec.start];
    let p = rec.start;
    for (const m of rec.moves) { p = applyShogiMove(p, m); out.push(p); }
    return out;
}

export function shogiEntries(rec: ShogiRecord): PlyEntry[] {
    return rec.moves.map((m, i) => ({ label: `${i + 1}. ${m.label}`, note: m.comment }));
}

// ───────────────────────── movement (KI2 needs it to find the piece) ─────────────────────────

const STEP: Record<Kind, Array<[number, number]>> = {
    // [dFile, dRank] for sente: "forward" is a smaller rank.
    FU: [[0, -1]],
    KY: [],
    KE: [[-1, -2], [1, -2]],
    GI: [[0, -1], [-1, -1], [1, -1], [-1, 1], [1, 1]],
    KI: [[0, -1], [-1, -1], [1, -1], [-1, 0], [1, 0], [0, 1]],
    KA: [],
    HI: [],
    OU: [[0, -1], [-1, -1], [1, -1], [-1, 0], [1, 0], [0, 1], [-1, 1], [1, 1]],
    TO: [[0, -1], [-1, -1], [1, -1], [-1, 0], [1, 0], [0, 1]],
    NY: [[0, -1], [-1, -1], [1, -1], [-1, 0], [1, 0], [0, 1]],
    NK: [[0, -1], [-1, -1], [1, -1], [-1, 0], [1, 0], [0, 1]],
    NG: [[0, -1], [-1, -1], [1, -1], [-1, 0], [1, 0], [0, 1]],
    UM: [[0, -1], [-1, 0], [1, 0], [0, 1]],
    RY: [[-1, -1], [1, -1], [-1, 1], [1, 1]],
};
const SLIDE: Partial<Record<Kind, Array<[number, number]>>> = {
    KY: [[0, -1]],
    KA: [[-1, -1], [1, -1], [-1, 1], [1, 1]],
    UM: [[-1, -1], [1, -1], [-1, 1], [1, 1]],
    HI: [[0, -1], [0, 1], [-1, 0], [1, 0]],
    RY: [[0, -1], [0, 1], [-1, 0], [1, 0]],
};

function canMoveTo(pos: ShogiPosition, side: 0 | 1, kind: Kind, from: [number, number], to: [number, number]): boolean {
    const sgn = side === 0 ? 1 : -1; // gote moves "up" the other way, and its files mirror
    const df = (to[0] - from[0]) * sgn;
    const dr = (to[1] - from[1]) * sgn;
    for (const [sf, sr] of STEP[kind]) if (sf === df && sr === dr) return true;
    for (const [sf, sr] of SLIDE[kind] ?? []) {
        // A multiple of the direction, with the squares between empty.
        const k = sf !== 0 ? df / sf : dr / sr;
        if (!Number.isInteger(k) || k < 1 || sf * k !== df || sr * k !== dr) continue;
        let clear = true;
        for (let i = 1; i < k; i++) {
            const f = from[0] + sf * i * sgn, r = from[1] + sr * i * sgn;
            if (pos.board[cellOf(f, r)]) { clear = false; break; }
        }
        if (clear) return true;
    }
    return false;
}

// ───────────────────────── KIF / KI2 ─────────────────────────

const END_WORDS = ['投了', '中断', '千日手', '持将棋', '詰み', '切れ負け', '反則勝ち', '反則負け', '不戦勝', '不戦敗', '入玉勝ち', '不詰', '封じ手'];

const TERMINATORS = new RegExp(`^(${END_WORDS.join('|')})`);

const zenNum = '[１-９1-9]';
const kanNum = '[一二三四五六七八九1-9１-９]';

function parseKifHeader(lines: string[]): { info: InfoRows; handicap: string; sente: string; gote: string } {
    const info: InfoRows = [];
    let handicap = '';
    let sente = '', gote = '';
    for (const line of lines) {
        const m = /^([^：:\s*#][^：:]*)[：:](.*)$/.exec(line);
        if (!m) continue;
        const k = m[1].trim(), v = m[2].trim();
        if (!v) continue;
        if (k === '手合割') handicap = v;
        if (k === '先手' || k === '下手') sente = v;
        if (k === '後手' || k === '上手') gote = v;
        if (/持駒|手数|変化/.test(k)) continue;
        info.push([k, v]);
    }
    return { info, handicap, sente, gote };
}

/** BOD diagram: 後手の持駒 / 9 8 7 ... / |v香 ... |一 / 先手の持駒. */
function parseBod(lines: string[]): { pos: ShogiPosition; used: boolean } {
    const pos: ShogiPosition = { board: new Array(81).fill(null), hands: [{}, {}], turn: 0 };
    let used = false;
    for (const line of lines) {
        const row = /^\|(.*)\|\s*([一二三四五六七八九])\s*$/.exec(line);
        if (row) {
            used = true;
            const rank = digitOf(row[2]);
            const cells = row[1];
            for (let c = 0; c < 9; c++) {
                const a = cells[c * 2] ?? ' ';
                const b = cells[c * 2 + 1] ?? ' ';
                const kind = CHAR_KIND[b];
                if (kind && (a === 'v' || a === 'V' || a === ' ')) pos.board[(rank - 1) * 9 + c] = { side: a === ' ' ? 0 : 1, kind };
            }
            continue;
        }
        const hand = /^(先手|後手|下手|上手)の持駒[：:](.*)$/.exec(line);
        if (hand) {
            used = true;
            const side: 0 | 1 = hand[1] === '先手' || hand[1] === '下手' ? 0 : 1;
            if (/なし/.test(hand[2])) continue;
            const re = /([歩香桂銀金角飛])\s*([一二三四五六七八九十]*)/g;
            let m: RegExpExecArray | null;
            while ((m = re.exec(hand[2])) !== null) {
                const kind = CHAR_KIND[m[1]] as HandKind;
                let n = 1;
                if (m[2]) n = m[2] === '十' ? 10 : m[2].startsWith('十') ? 10 + digitOf(m[2][1]) : m[2].endsWith('十') ? digitOf(m[2][0]) * 10 : digitOf(m[2][0]);
                pos.hands[side][kind] = n;
            }
        }
        if (/^後手番/.test(line)) pos.turn = 1;
    }
    return { pos, used };
}

const parseSquare = (s: string): [number, number] | null => {
    const f = digitOf(s[0] ?? ''), r = digitOf(s[1] ?? '');
    return f >= 1 && f <= 9 && r >= 1 && r <= 9 ? [f, r] : null;
};

export function parseKif(text: string): ShogiRecord {
    const lines = splitLines(text.replace(/^\uFEFF/, ''));
    const startIdx = lines.findIndex((l) => /^手数[-－ー]+指手/.test(l.trim()));
    const headLines = startIdx >= 0 ? lines.slice(0, startIdx) : lines.filter((l) => !/^\s*\d+\s/.test(l));
    const { info, handicap } = parseKifHeader(headLines);
    const bod = parseBod(headLines);
    let start = (handicap && handicapPosition(handicap)) || hirate();
    if (bod.used) {
        start = bod.pos;
        if (headLines.some((l) => /^後手番/.test(l.trim()))) start.turn = 1;
    }
    const rec: ShogiRecord = { info, start, moves: [], variations: 0, startsWith: start.turn };
    const body = startIdx >= 0 ? lines.slice(startIdx + 1) : lines;
    let pos = start;
    let prevTo: [number, number] | null = null;
    let comment = '';
    const flushComment = () => {
        if (!comment) return;
        if (rec.moves.length) {
            const last = rec.moves[rec.moves.length - 1];
            last.comment = [last.comment, comment].filter(Boolean).join('\n');
        } else rec.comment = [rec.comment, comment].filter(Boolean).join('\n');
        comment = '';
    };
    for (const raw of body) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        if (line.startsWith('*')) { comment += (comment ? '\n' : '') + line.slice(1); continue; }
        if (/^変化[：:]/.test(line)) { rec.variations++; flushComment(); break; }
        if (line.startsWith('&') || line.startsWith('まで')) continue;
        const m = /^(\d+)\s+(.+)$/.exec(line);
        if (!m) continue;
        flushComment();
        let rest = m[2].replace(/\(\s*[\d:]+\s*\/\s*[\d:]+\s*\)\s*\+?\s*$/, '').trim();
        rest = rest.replace(/\s+\d+:\d+(\/[\d:]+)?\s*$/, '').trim();
        const term = TERMINATORS.exec(rest);
        if (term) { rec.ending = term[1]; continue; }
        if (rec.moves.length >= MAX_PLIES) break;
        const mv = /^(同\s*|(?:[１-９1-9])(?:[一二三四五六七八九1-9１-９]))(成[香桂銀]|[歩香桂銀金角飛玉王と杏圭全馬龍竜])(成|不成)?(打)?\s*(?:\((\d)(\d)\))?/.exec(rest);
        if (!mv) { rec.brokenAt = { index: rec.moves.length, text: rest }; break; }
        const side: 0 | 1 = pos.turn;
        const to: [number, number] | null = mv[1].startsWith('同') ? prevTo : parseSquare(mv[1]);
        if (!to) { rec.brokenAt = { index: rec.moves.length, text: rest }; break; }
        const pieceStr = mv[2];
        const baseKind = pieceStr.startsWith('成') ? PROMOTED[CHAR_KIND[pieceStr[1]]]! : CHAR_KIND[pieceStr];
        const drop = !!mv[4] || !mv[5];
        let kind: Kind = baseKind;
        let from: [number, number] | null = null;
        if (!drop) {
            from = [Number(mv[5]), Number(mv[6])];
            const piece = pos.board[cellOf(from[0], from[1])];
            kind = piece?.kind ?? baseKind;
            if (mv[3] === '成') kind = PROMOTED[kind] ?? kind;
        }
        const move: ShogiMove = {
            side, from, to, kind,
            label: `${SIDE_MARK[side]}${rest.replace(/\s+/g, '')}`,
        };
        rec.moves.push(move);
        pos = applyShogiMove(pos, move);
        prevTo = to;
    }
    flushComment();
    return rec;
}

export function parseKi2(text: string): ShogiRecord {
    const lines = splitLines(text.replace(/^\uFEFF/, ''));
    const headLines = lines.filter((l) => !/^[▲△☗☖]/.test(l.trim()) && !l.trim().startsWith('*'));
    const { info, handicap } = parseKifHeader(headLines);
    const bod = parseBod(headLines);
    let start = (handicap && handicapPosition(handicap)) || hirate();
    if (bod.used) start = bod.pos;
    const rec: ShogiRecord = { info, start, moves: [], variations: 0, startsWith: start.turn };
    let pos = start;
    let prevTo: [number, number] | null = null;
    let comment = '';
    const flushComment = () => {
        if (!comment) return;
        if (rec.moves.length) {
            const last = rec.moves[rec.moves.length - 1];
            last.comment = [last.comment, comment].filter(Boolean).join('\n');
        } else rec.comment = [rec.comment, comment].filter(Boolean).join('\n');
        comment = '';
    };
    const tokenRe = new RegExp(`([▲△☗☖])(同\\s*|${zenNum}${kanNum})(成[香桂銀]|[歩香桂銀金角飛玉王と杏圭全馬龍竜])([右左直]?[上引寄行]?)?(不成|成|打)?`, 'g');
    outer:
    for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        if (line.startsWith('*')) { comment += (comment ? '\n' : '') + line.slice(1); continue; }
        if (/^変化[：:]/.test(line)) { rec.variations++; break; }
        if (!/[▲△☗☖]/.test(line)) continue;
        flushComment();
        tokenRe.lastIndex = 0;
        let m: RegExpExecArray | null;
        let lastEnd = 0;
        while ((m = tokenRe.exec(line)) !== null) {
            const between = line.slice(lastEnd, m.index);
            const term = TERMINATORS.exec(between.trim().replace(/^[▲△☗☖]/, ''));
            if (term) rec.ending = term[1];
            lastEnd = m.index + m[0].length;
            const side: 0 | 1 = m[1] === '▲' || m[1] === '☗' ? 0 : 1;
            const to: [number, number] | null = m[2].startsWith('同') ? prevTo : parseSquare(m[2]);
            if (!to || rec.moves.length >= MAX_PLIES) { rec.brokenAt = { index: rec.moves.length, text: m[0] }; break outer; }
            const pieceStr = m[3];
            const wasPromoted = pieceStr.startsWith('成');
            const kindWritten: Kind = wasPromoted ? PROMOTED[CHAR_KIND[pieceStr[1]]]! : CHAR_KIND[pieceStr];
            const mods = m[4] ?? '';
            const tail = m[5] ?? '';
            let from: [number, number] | null = null;
            let kind = kindWritten;
            if (tail !== '打') {
                const cands: Array<[number, number]> = [];
                for (let r = 1; r <= 9; r++) {
                    for (let f = 1; f <= 9; f++) {
                        const p = pos.board[cellOf(f, r)];
                        if (p && p.side === side && p.kind === kindWritten && canMoveTo(pos, side, kindWritten, [f, r], to)) cands.push([f, r]);
                    }
                }
                // "打" is written only when a piece on the board could also move there.
                const inHand = (pos.hands[side][UNPROMOTED[kindWritten] ?? 'FU'] ?? 0) > 0;
                if (!cands.length && inHand) {
                    const dropMove: ShogiMove = { side, from: null, to, kind: kindWritten, label: m[0].replace(/\s+/g, '').replace('☗', '▲').replace('☖', '△') };
                    rec.moves.push(dropMove);
                    pos = applyShogiMove(pos, dropMove);
                    prevTo = to;
                    continue;
                }
                let pick = cands;
                const sgn = side === 0 ? 1 : -1;
                const keep = (fn: (c: [number, number]) => boolean) => { const k = pick.filter(fn); if (k.length) pick = k; };
                if (mods.includes('直')) keep((c) => c[0] === to[0] && (to[1] - c[1]) * sgn < 0);
                if (mods.includes('寄') || mods.includes('行')) keep((c) => c[1] === to[1]);
                if (mods.includes('上')) keep((c) => (to[1] - c[1]) * sgn < 0);
                if (mods.includes('引')) keep((c) => (to[1] - c[1]) * sgn > 0);
                if (mods.includes('右') || mods.includes('左')) {
                    // Right is the side of the player's own right hand: smaller file for sente.
                    const right = (c: [number, number]) => (side === 0 ? -c[0] : c[0]);
                    const best = mods.includes('右') ? Math.max(...pick.map(right)) : Math.min(...pick.map(right));
                    keep((c) => right(c) === best);
                }
                if (!pick.length) { rec.brokenAt = { index: rec.moves.length, text: m[0] }; break outer; }
                from = pick[0];
                if (tail === '成') kind = PROMOTED[kindWritten] ?? kindWritten;
            }
            const move: ShogiMove = { side, from, to, kind, label: m[0].replace(/\s+/g, '').replace('☗', '▲').replace('☖', '△') };
            rec.moves.push(move);
            pos = applyShogiMove(pos, move);
            prevTo = to;
        }
        const tailText = line.slice(lastEnd).trim().replace(/^[▲△☗☖]/, '');
        const term = TERMINATORS.exec(tailText);
        if (term) rec.ending = term[1];
    }
    flushComment();
    return rec;
}

// ───────────────────────── CSA ─────────────────────────

const CSA_KINDS = new Set(['FU', 'KY', 'KE', 'GI', 'KI', 'KA', 'HI', 'OU', 'TO', 'NY', 'NK', 'NG', 'UM', 'RY']);

const CSA_ENDINGS: Record<string, string> = {
    TORYO: '投了', CHUDAN: '中断', SENNICHITE: '千日手', TIME_UP: '切れ負け', ILLEGAL_MOVE: '反則', JISHOGI: '持将棋',
    KACHI: '入玉勝ち', HIKIWAKE: '引き分け', MATTA: '待った', TSUMI: '詰み', FUZUMI: '不詰', ERROR: 'エラー', ILLEGAL_ACTION: '反則',
};

/** A CSA file can hold several games separated by a line with a single slash. */
export function parseCsaFile(text: string): ShogiRecord[] {
    const chunks: string[][] = [[]];
    for (const line of splitLines(text.replace(/^\uFEFF/, ''))) {
        if (line.trim() === '/') chunks.push([]); else chunks[chunks.length - 1].push(line);
    }
    return chunks.map(parseCsa).filter((r) => r.moves.length > 0 || r.start.board.some(Boolean)).slice(0, MAX_GAMES);
}

function parseCsa(lines: string[]): ShogiRecord {
    const info: InfoRows = [];
    let start: ShogiPosition = hirate();
    let custom = false;
    const board: ShogiPosition['board'] = new Array(81).fill(null);
    const hands: ShogiPosition['hands'] = [{}, {}];
    let turn: 0 | 1 = 0;
    const names: [string, string] = ['', ''];
    const rec: ShogiRecord = { info, start, moves: [], variations: 0, startsWith: 0 };
    let pos: ShogiPosition | null = null;
    const ensureStart = () => {
        if (pos) return;
        if (custom) start = { board, hands, turn };
        else { start = hirate(); start.turn = turn; }
        rec.start = start;
        rec.startsWith = start.turn;
        pos = start;
    };
    let comment = '';
    const flush = () => {
        if (!comment) return;
        if (rec.moves.length) {
            const last = rec.moves[rec.moves.length - 1];
            last.comment = [last.comment, comment].filter(Boolean).join('\n');
        } else rec.comment = [rec.comment, comment].filter(Boolean).join('\n');
        comment = '';
    };
    let sawPI = false;
    for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        if (line.startsWith("'")) { if (pos) comment += (comment ? '\n' : '') + line.slice(1); continue; }
        // Several commands can share a line, separated by commas.
        for (const cmd of line.split(',')) {
            const c = cmd.trim();
            if (!c) continue;
            if (/^V\d/.test(c)) continue;
            if (c.startsWith('N+')) { names[0] = c.slice(2); continue; }
            if (c.startsWith('N-')) { names[1] = c.slice(2); continue; }
            if (c.startsWith('$')) {
                const i = c.indexOf(':');
                if (i > 0) info.push([c.slice(1, i), c.slice(i + 1)]);
                continue;
            }
            if (/^PI/.test(c)) {
                sawPI = true;
                start = hirate();
                for (let i = 2; i + 3 < c.length + 1; i += 4) {
                    const f = Number(c[i]), r = Number(c[i + 1]);
                    if (f >= 1 && r >= 1) start.board[cellOf(f, r)] = null;
                }
                for (let i = 0; i < 81; i++) board[i] = start.board[i];
                custom = true;
                continue;
            }
            const prow = /^P([1-9])(.*)$/.exec(c);
            if (prow) {
                custom = true;
                const r = Number(prow[1]);
                const cells = prow[2];
                for (let k = 0; k < 9; k++) {
                    const seg = cells.slice(k * 3, k * 3 + 3);
                    const sm = /^([+-])([A-Z]{2})$/.exec(seg);
                    board[(r - 1) * 9 + k] = sm && CSA_KINDS.has(sm[2]) ? { side: sm[1] === '+' ? 0 : 1, kind: sm[2] as Kind } : null;
                }
                continue;
            }
            const ph = /^P([+-])(.*)$/.exec(c);
            if (ph && !pos) {
                custom = true;
                const side: 0 | 1 = ph[1] === '+' ? 0 : 1;
                const body = ph[2];
                for (let i = 0; i + 4 <= body.length; i += 4) {
                    const sq = body.slice(i, i + 2), kind = body.slice(i + 2, i + 4);
                    if (sq === '00') {
                        const hk = kind === 'AL' ? null : (kind as HandKind);
                        if (hk) hands[side][hk] = (hands[side][hk] ?? 0) + 1;
                    } else if (CSA_KINDS.has(kind)) board[(Number(sq[1]) - 1) * 9 + (9 - Number(sq[0]))] = { side, kind: kind as Kind };
                }
                continue;
            }
            if (c === '+' || c === '-') { turn = c === '+' ? 0 : 1; ensureStart(); continue; }
            const mv = /^([+-])(\d\d)(\d\d)([A-Z]{2})$/.exec(c);
            if (mv) {
                ensureStart();
                flush();
                if (rec.moves.length >= MAX_PLIES) continue;
                const side: 0 | 1 = mv[1] === '+' ? 0 : 1;
                const to: [number, number] = [Number(mv[3][0]), Number(mv[3][1])];
                const from = mv[2] === '00' ? null : ([Number(mv[2][0]), Number(mv[2][1])] as [number, number]);
                const kind = mv[4] as Kind;
                const prev = from ? pos!.board[cellOf(from[0], from[1])] : null;
                const promote = !!prev && prev.kind !== kind;
                const label = `${moveLabel({ side, from, to, kind, promote })}${from ? `(${from[0]}${from[1]})` : ''}`;
                const move: ShogiMove = { side, from, to, kind, label };
                rec.moves.push(move);
                pos = applyShogiMove(pos!, move);
                continue;
            }
            if (c.startsWith('%')) { rec.ending = CSA_ENDINGS[c.slice(1)] ?? c.slice(1); continue; }
            if (/^T\d+/.test(c)) continue;
        }
    }
    ensureStart();
    flush();
    void sawPI;
    if (names[0]) info.unshift(['先手', names[0]]);
    if (names[1]) info.splice(names[0] ? 1 : 0, 0, ['後手', names[1]]);
    return rec;
}

// ───────────────────────── JKF ─────────────────────────

interface JkfPiece { color: number; kind?: string }
interface JkfMove {
    move?: { color: number; from?: { x: number; y: number } | null; to?: { x: number; y: number }; piece?: string; same?: boolean; promote?: boolean };
    comments?: string[];
    special?: string;
}

const JKF_PRESETS: Record<string, string> = {
    HIRATE: '平手', KY: '香落ち', KY_R: '右香落ち', KA: '角落ち', HI: '飛車落ち', HIKY: '飛香落ち', '2': '二枚落ち', '3': '三枚落ち',
    '4': '四枚落ち', '5': '五枚落ち', '5_L': '左五枚落ち', '6': '六枚落ち', '8': '八枚落ち', '10': '十枚落ち',
};

export function parseJkf(text: string): ShogiRecord | null {
    let j: {
        header?: Record<string, string>;
        initial?: { preset?: string; data?: { color?: number; board?: JkfPiece[][]; hands?: Array<Record<string, number>> } };
        moves?: JkfMove[];
    };
    try { j = JSON.parse(text); } catch { return null; }
    if (!j || typeof j !== 'object' || !Array.isArray(j.moves)) return null;
    const info: InfoRows = Object.entries(j.header ?? {}).filter(([, v]) => typeof v === 'string' && v).map(([k, v]) => [k, String(v)] as [string, string]);
    let start: ShogiPosition = hirate();
    const preset = j.initial?.preset;
    if (preset && preset !== 'OTHER') {
        start = handicapPosition(JKF_PRESETS[preset] ?? '平手') ?? hirate();
    } else if (preset === 'OTHER' && j.initial?.data?.board) {
        const d = j.initial.data;
        const board: ShogiPosition['board'] = new Array(81).fill(null);
        for (let x = 1; x <= 9; x++) {
            for (let y = 1; y <= 9; y++) {
                const p = d.board?.[x - 1]?.[y - 1];
                if (p && p.kind && CSA_KINDS.has(p.kind)) board[cellOf(x, y)] = { side: p.color === 0 ? 0 : 1, kind: p.kind as Kind };
            }
        }
        const hands: ShogiPosition['hands'] = [{}, {}];
        [0, 1].forEach((s) => { for (const [k, n] of Object.entries(d.hands?.[s] ?? {})) hands[s as 0 | 1][k as HandKind] = Number(n); });
        start = { board, hands, turn: d.color === 1 ? 1 : 0 };
    }
    const rec: ShogiRecord = { info, start, moves: [], variations: 0, startsWith: start.turn };
    let pos = start;
    for (const m of j.moves) {
        const comment = m.comments?.join('\n');
        if (m.special) {
            rec.ending = CSA_ENDINGS[m.special] ?? m.special;
            continue;
        }
        if (!m.move) {
            if (comment) {
                if (rec.moves.length) rec.moves[rec.moves.length - 1].comment = comment; else rec.comment = comment;
            }
            continue;
        }
        if (rec.moves.length >= MAX_PLIES) break;
        const mv = m.move;
        const side: 0 | 1 = mv.color === 1 ? 1 : 0;
        const to: [number, number] = mv.to ? [mv.to.x, mv.to.y] : [0, 0];
        const from = mv.from ? ([mv.from.x, mv.from.y] as [number, number]) : null;
        const base = (mv.piece ?? 'FU') as Kind;
        const kind = mv.promote ? PROMOTED[base] ?? base : base;
        const move: ShogiMove = {
            side, from, to, kind,
            label: `${moveLabel({ side, from, to, kind: base, promote: !!mv.promote, same: mv.same })}${from ? `(${from[0]}${from[1]})` : ''}`,
            comment,
        };
        rec.moves.push(move);
        pos = applyShogiMove(pos, move);
        if (m && (m as { forks?: unknown[] }).forks?.length) rec.variations += (m as { forks: unknown[] }).forks.length;
    }
    return rec;
}

// ───────────────────────── SFEN / USI ─────────────────────────

const SFEN_KINDS: Record<string, Kind> = { p: 'FU', l: 'KY', n: 'KE', s: 'GI', g: 'KI', b: 'KA', r: 'HI', k: 'OU' };

function parseSfen(sfen: string): ShogiPosition | null {
    const parts = sfen.trim().split(/\s+/);
    const rows = parts[0]?.split('/');
    if (!rows || rows.length !== 9) return null;
    const board: ShogiPosition['board'] = new Array(81).fill(null);
    for (let r = 0; r < 9; r++) {
        let c = 0;
        const row = rows[r];
        for (let i = 0; i < row.length; i++) {
            const ch = row[i];
            if (ch >= '1' && ch <= '9') { c += Number(ch); continue; }
            let promoted = false;
            let k = ch;
            if (ch === '+') { promoted = true; k = row[++i] ?? ''; }
            const kind = SFEN_KINDS[k.toLowerCase()];
            if (!kind || c > 8) return null;
            board[r * 9 + c] = { side: k === k.toLowerCase() ? 1 : 0, kind: promoted ? PROMOTED[kind] ?? kind : kind };
            c++;
        }
        if (c !== 9) return null;
    }
    const hands: ShogiPosition['hands'] = [{}, {}];
    const hs = parts[2] ?? '-';
    if (hs !== '-') {
        const re = /(\d*)([plnsgbrPLNSGBR])/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(hs)) !== null) {
            const n = m[1] ? Number(m[1]) : 1;
            const kind = SFEN_KINDS[m[2].toLowerCase()] as HandKind;
            const side = m[2] === m[2].toLowerCase() ? 1 : 0;
            hands[side][kind] = (hands[side][kind] ?? 0) + n;
        }
    }
    return { board, hands, turn: parts[1] === 'w' ? 1 : 0 };
}

const USI_RANK = 'abcdefghi';

function usiMoves(start: ShogiPosition, tokens: string[]): ShogiRecord['moves'] {
    const out: ShogiMove[] = [];
    let pos = start;
    for (const t of tokens) {
        if (out.length >= MAX_PLIES) break;
        const side = pos.turn;
        const drop = /^([PLNSGBR])\*([1-9])([a-i])$/.exec(t);
        const norm = /^([1-9])([a-i])([1-9])([a-i])(\+?)$/.exec(t);
        let move: ShogiMove | null = null;
        if (drop) {
            const kind = SFEN_KINDS[drop[1].toLowerCase()];
            const to: [number, number] = [Number(drop[2]), USI_RANK.indexOf(drop[3]) + 1];
            move = { side, from: null, to, kind, label: moveLabel({ side, from: null, to, kind }) };
        } else if (norm) {
            const from: [number, number] = [Number(norm[1]), USI_RANK.indexOf(norm[2]) + 1];
            const to: [number, number] = [Number(norm[3]), USI_RANK.indexOf(norm[4]) + 1];
            const piece = pos.board[cellOf(from[0], from[1])];
            if (!piece) break;
            const kind = norm[5] ? PROMOTED[piece.kind] ?? piece.kind : piece.kind;
            move = { side, from, to, kind, label: `${moveLabel({ side, from, to, kind: piece.kind, promote: !!norm[5] })}(${from[0]}${from[1]})` };
        }
        if (!move) break;
        out.push(move);
        pos = applyShogiMove(pos, move);
    }
    return out;
}

/** `.sfen` / `.usi`: one position (or `position ... moves ...` command) per line. */
export function parseSfenFile(text: string): Array<{ title: string; rec: ShogiRecord }> {
    const out: Array<{ title: string; rec: ShogiRecord }> = [];
    for (const raw of splitLines(text.replace(/^\uFEFF/, ''))) {
        let line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        line = line.replace(/^position\s+/, '');
        let start: ShogiPosition | null;
        let moveTokens: string[] = [];
        const mi = line.search(/(^|\s)moves(\s|$)/);
        const head = mi >= 0 ? line.slice(0, mi).trim() : line;
        if (mi >= 0) moveTokens = line.slice(mi).trim().split(/\s+/).slice(1);
        if (/^startpos$/.test(head)) start = hirate();
        else start = parseSfen(head.replace(/^sfen\s+/, ''));
        if (!start) continue;
        const moves = usiMoves(start, moveTokens);
        out.push({
            title: head === 'startpos' ? '平手' : head.replace(/^sfen\s+/, '').split(' ')[0].slice(0, 24),
            rec: { info: [], start, moves, variations: 0, startsWith: start.turn },
        });
        if (out.length >= MAX_GAMES) break;
    }
    return out;
}
