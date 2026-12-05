// Mahjong: Tenhou's mjlog (XML), Tenhou's JSON record ("tenhou.net/6"
// format) and mjai event logs. All three are turned into one stream of
// events per round (draw, discard, meld, dora), and a replayer builds one
// frame per discard or meld: every seat's hand, melds, river, riichi stick
// and score.

import type { InfoRows, PlyEntry } from './types';
import { MAX_GAMES } from './types';

/** Tile code: 0..8 characters (man), 9..17 circles (pin), 18..26 bamboo (sou), 27..33 winds E S W N and dragons haku hatsu chun; 34..36 are the red fives of man, pin, sou. */
export type Tile = number;

export const tileType = (t: Tile): number => (t >= 34 ? [4, 13, 22][t - 34] : t);
export const isRedTile = (t: Tile): boolean => t >= 34;

const HONOR_CHARS = ['東', '南', '西', '北', '白', '發', '中'];
/** Short text for a tile: 5m, 0p (red five), 東. */
function tileText(t: Tile): string {
    const ty = tileType(t);
    if (ty >= 27) return HONOR_CHARS[ty - 27];
    const suit = 'mps'[Math.floor(ty / 9)];
    return `${isRedTile(t) ? 0 : (ty % 9) + 1}${suit}`;
}

const sortKey = (t: Tile) => tileType(t) * 2 + (isRedTile(t) ? 0 : 1);
const sorted = (hand: Tile[]) => hand.slice().sort((a, b) => sortKey(a) - sortKey(b));

export const WINDS = ['東', '南', '西', '北'];

export type MeldKind = 'chi' | 'pon' | 'daiminkan' | 'ankan' | 'kakan';

export interface MjMeld {
    kind: MeldKind;
    tiles: Tile[];
    /** Index in `tiles` of the tile taken from another player's discard, or -1. */
    called: number;
    from: number;
}

export interface RiverTile {
    tile: Tile;
    riichi: boolean;
    called: boolean;
    tsumogiri: boolean;
}

export interface MjFrame {
    hands: Tile[][];
    melds: MjMeld[][];
    rivers: RiverTile[][];
    riichi: boolean[];
    scores: number[];
    dora: Tile[];
    /** Seat that made the step this frame shows; -1 for the deal. */
    actor: number;
}

export type MjEvent =
    | { t: 'draw'; p: number; tile: Tile }
    | { t: 'discard'; p: number; tile: Tile; riichi: boolean; tsumogiri: boolean }
    | { t: 'meld'; p: number; kind: MeldKind; tiles: Tile[]; called: number; from: number }
    | { t: 'dora'; tile: Tile };

export interface MjResult {
    kind: 'agari' | 'ryukyoku';
    winner?: number;
    from?: number;
    /** "30符 3900点"-style text parts, kept as data so the view can translate the words. */
    fu?: number;
    points?: number;
    limit?: number; // 1 mangan .. 5 yakuman
    yaku: Array<{ name: string; han?: number }>;
    ryukyoku?: string;
    deltas: number[];
    /** Scores after the result, when the file says so. */
    after?: number[];
    handTiles?: Tile[];
    winTile?: Tile;
    melds?: MjMeld[];
}

export interface MjRound {
    title: string; // 東1局
    sub: string; // 0本場 供託 0
    dealer: number;
    frames: MjFrame[];
    entries: PlyEntry[];
    results: MjResult[];
}

export interface MjFile {
    info: InfoRows;
    names: string[];
    rounds: MjRound[];
}

// ───────────────────────── replay ─────────────────────────

interface RoundStart {
    wind: number; // 0 east, 1 south, 2 west
    kyoku: number; // 1..4
    honba: number;
    kyotaku: number;
    dealer: number;
    scores: number[];
    dora: Tile[];
    hands: Tile[][];
}

function removeTile(hand: Tile[], t: Tile) {
    let i = hand.indexOf(t);
    if (i < 0) i = hand.findIndex((x) => tileType(x) === tileType(t));
    if (i >= 0) hand.splice(i, 1);
}

function replayRound(start: RoundStart, events: MjEvent[], results: MjResult[]): MjRound {
    const hands = start.hands.map((h) => sorted(h));
    const melds: MjMeld[][] = [[], [], [], []];
    const rivers: RiverTile[][] = [[], [], [], []];
    const riichi = [false, false, false, false];
    const scores = start.scores.slice();
    const dora = start.dora.slice();
    const snap = (actor: number): MjFrame => ({
        hands: hands.map((h) => h.slice()),
        melds: melds.map((m) => m.map((x) => ({ ...x, tiles: x.tiles.slice() }))),
        rivers: rivers.map((r) => r.map((x) => ({ ...x }))),
        riichi: riichi.slice(),
        scores: scores.slice(),
        dora: dora.slice(),
        actor,
    });
    const frames = [snap(-1)];
    const entries: PlyEntry[] = [];
    const wind = (p: number) => WINDS[(p - start.dealer + 4) % 4];
    for (const ev of events) {
        if (ev.t === 'draw') {
            hands[ev.p].push(ev.tile);
        } else if (ev.t === 'dora') {
            dora.push(ev.tile);
        } else if (ev.t === 'discard') {
            removeTile(hands[ev.p], ev.tile);
            hands[ev.p] = sorted(hands[ev.p]);
            rivers[ev.p].push({ tile: ev.tile, riichi: ev.riichi, called: false, tsumogiri: ev.tsumogiri });
            if (ev.riichi) { riichi[ev.p] = true; scores[ev.p] -= 1000; }
            frames.push(snap(ev.p));
            entries.push({ label: `${wind(ev.p)} ${tileText(ev.tile)}${ev.riichi ? ' リ' : ''}` });
        } else {
            const { p, kind, tiles, called, from } = ev;
            if (kind === 'kakan') {
                removeTile(hands[p], tiles[called]);
                const pon = melds[p].find((m) => m.kind === 'pon' && tileType(m.tiles[0]) === tileType(tiles[0]));
                if (pon) { pon.kind = 'kakan'; pon.tiles = tiles.slice(); pon.called = called; }
                else melds[p].push({ kind, tiles, called, from });
            } else {
                tiles.forEach((t, i) => { if (i !== called) removeTile(hands[p], t); });
                melds[p].push({ kind, tiles, called, from });
                if (called >= 0 && from >= 0 && rivers[from].length) rivers[from][rivers[from].length - 1].called = true;
            }
            hands[p] = sorted(hands[p]);
            frames.push(snap(p));
            const name = kind === 'chi' ? 'チー' : kind === 'pon' ? 'ポン' : kind === 'daiminkan' ? 'カン' : kind === 'ankan' ? '暗カン' : '加カン';
            entries.push({ label: `${wind(p)} ${name} ${tiles.map(tileText).join('')}` });
        }
    }
    // The last frame: the result's points and the winner's hand.
    if (results.length) {
        const final = snap(-2);
        const only = results.length === 1 ? results[0] : null;
        if (only?.after) final.scores = only.after.slice();
        else for (const r of results) r.deltas.forEach((d, i) => { final.scores[i] += d; });
        const w = results.find((r) => r.kind === 'agari' && r.winner !== undefined);
        if (w?.handTiles) final.hands[w.winner!] = sorted(w.handTiles);
        if (w?.melds) final.melds[w.winner!] = w.melds;
        frames.push(final);
        const tsumo = results[0].kind === 'agari' && results.every((r) => r.from === r.winner);
        entries.push({ label: results[0].kind === 'ryukyoku' ? '流局' : tsumo ? 'ツモ' : 'ロン' });
    }
    const windName = ['東', '南', '西', '北'][start.wind] ?? '東';
    return {
        title: `${windName}${start.kyoku}局`,
        sub: `${start.honba}本場`,
        dealer: start.dealer,
        frames,
        entries,
        results,
    };
}

// ───────────────────────── Tenhou mjlog (XML) ─────────────────────────

const YAKU = [
    '門前清自摸和', '立直', '一発', '槍槓', '嶺上開花', '海底摸月', '河底撈魚', '平和', '断幺九', '一盃口',
    '自風 東', '自風 南', '自風 西', '自風 北', '場風 東', '場風 南', '場風 西', '場風 北', '役牌 白', '役牌 發', '役牌 中',
    '両立直', '七対子', '混全帯幺九', '一気通貫', '三色同順', '三色同刻', '三槓子', '対々和', '三暗刻', '小三元', '混老頭',
    '二盃口', '純全帯幺九', '混一色', '清一色', '人和', '天和', '地和', '大三元', '四暗刻', '四暗刻単騎', '字一色', '緑一色',
    '清老頭', '九蓮宝燈', '純正九蓮宝燈', '国士無双', '国士無双十三面', '大四喜', '小四喜', '四槓子', 'ドラ', '裏ドラ', '赤ドラ',
];

const RYUUKYOKU: Record<string, string> = {
    yao9: '九種九牌', reach4: '四家立直', ron3: '三家和了', kan4: '四槓散了', kaze4: '四風連打', nm: '流し満貫',
};

const idToTile = (id: number): Tile => {
    if (id === 16) return 34;
    if (id === 52) return 35;
    if (id === 88) return 36;
    return id >> 2;
};

function attrsOf(s: string): Record<string, string> {
    const out: Record<string, string> = {};
    const re = /([\w:-]+)\s*=\s*"([^"]*)"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s)) !== null) out[m[1]] = m[2];
    return out;
}

const ints = (s: string | undefined): number[] => (s ? s.split(',').filter((x) => x !== '').map(Number) : []);

const safeDecode = (s: string): string => {
    try { return decodeURIComponent(s); } catch { return s; }
};

/** Decode the `m` attribute of an N tag into a meld; ids are 0..135. */
function decodeMeld(m: number, who: number, lastDiscardId: number): MjEvent | null {
    const kui = m & 3;
    const from = (who + kui) % 4;
    if (m & 0x4) {
        let t = m >> 10;
        t = Math.floor(t / 3);
        const base = Math.floor(t / 7) * 9 + (t % 7);
        const ids = [base * 4 + ((m >> 3) & 3), (base + 1) * 4 + ((m >> 5) & 3), (base + 2) * 4 + ((m >> 7) & 3)];
        const called = ids.indexOf(lastDiscardId);
        return { t: 'meld', p: who, kind: 'chi', tiles: ids.map(idToTile), called: called >= 0 ? called : 0, from };
    }
    if (m & 0x8) {
        const t = Math.floor((m >> 9) / 3);
        const unused = (m >> 5) & 3;
        const ids = [0, 1, 2, 3].filter((h) => h !== unused).map((h) => t * 4 + h);
        const called = ids.indexOf(lastDiscardId);
        return { t: 'meld', p: who, kind: 'pon', tiles: ids.map(idToTile), called: called >= 0 ? called : 0, from };
    }
    if (m & 0x10) {
        const t = Math.floor((m >> 9) / 3);
        const added = (m >> 5) & 3;
        const ids = [0, 1, 2, 3].map((h) => t * 4 + h);
        return { t: 'meld', p: who, kind: 'kakan', tiles: ids.map(idToTile), called: added, from };
    }
    const hai0 = m >> 8;
    const t = Math.floor(hai0 / 4);
    const ids = [0, 1, 2, 3].map((h) => t * 4 + h);
    if (kui === 0) return { t: 'meld', p: who, kind: 'ankan', tiles: ids.map(idToTile), called: -1, from: -1 };
    const called = ids.indexOf(hai0);
    return { t: 'meld', p: who, kind: 'daiminkan', tiles: ids.map(idToTile), called: called >= 0 ? called : 3, from };
}

function resultFromAgari(a: Record<string, string>): MjResult {
    const sc = ints(a.sc);
    const deltas = [0, 1, 2, 3].map((i) => (sc[i * 2 + 1] ?? 0) * 100);
    const ten = ints(a.ten);
    const yaku: MjResult['yaku'] = [];
    const y = ints(a.yaku);
    for (let i = 0; i + 1 < y.length; i += 2) yaku.push({ name: YAKU[y[i]] ?? `#${y[i]}`, han: y[i + 1] });
    for (const id of ints(a.yakuman)) yaku.push({ name: YAKU[id] ?? `#${id}` });
    const handIds = ints(a.hai);
    const melds: MjMeld[] = [];
    const winner = Number(a.who ?? 0);
    for (const mv of ints(a.m)) {
        const ev = decodeMeld(mv, winner, -1);
        if (ev && ev.t === 'meld') melds.push({ kind: ev.kind, tiles: ev.tiles, called: ev.called, from: ev.from });
    }
    return {
        kind: 'agari', winner, from: Number(a.fromWho ?? winner),
        fu: ten[0], points: ten[1], limit: ten[2] || undefined,
        yaku, deltas,
        after: sc.length >= 8 ? [0, 1, 2, 3].map((i) => ((sc[i * 2] ?? 0) + (sc[i * 2 + 1] ?? 0)) * 100) : undefined,
        handTiles: handIds.map(idToTile),
        winTile: a.machi ? idToTile(Number(a.machi)) : undefined,
        melds,
    };
}

function parseMjlog(xml: string): MjFile | null {
    if (!/<mjloggm|<mjlog/i.test(xml.slice(0, 2000)) && !/<INIT\b/.test(xml)) return null;
    const info: InfoRows = [];
    let names: string[] = [];
    const rounds: MjRound[] = [];
    let cur: { start: RoundStart; events: MjEvent[]; results: MjResult[]; pendingRiichi: boolean[]; last: { p: number; id: number }; initTen: number[] } | null = null;
    const finish = () => {
        if (cur) rounds.push(replayRound(cur.start, cur.events, cur.results));
        cur = null;
    };
    const re = /<([A-Za-z_][\w]*)((?:\s+[\w:-]+\s*=\s*"[^"]*")*)\s*\/?>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(xml)) !== null) {
        const name = m[1];
        if (name === 'UN') {
            const a = attrsOf(m[2]);
            if (a.n0 !== undefined && names.length === 0) {
                names = [a.n0, a.n1, a.n2, a.n3].map((s) => safeDecode(s ?? ''));
                const dan = ints(a.dan), rate = a.rate?.split(',') ?? [];
                names.forEach((n, i) => { if (n) info.push([`seat${i}`, `${n}${dan[i] !== undefined ? `  (dan ${dan[i]}${rate[i] ? `, R${Math.round(Number(rate[i]))}` : ''})` : ''}`]); });
            }
            continue;
        }
        if (name === 'GO') { const a = attrsOf(m[2]); if (a.type) info.push(['type', a.type]); continue; }
        if (name === 'INIT') {
            finish();
            const a = attrsOf(m[2]);
            const seed = ints(a.seed);
            const ten = ints(a.ten).map((x) => x * 100);
            const kyokuNo = seed[0] ?? 0;
            cur = {
                start: {
                    wind: Math.floor(kyokuNo / 4), kyoku: (kyokuNo % 4) + 1, honba: seed[1] ?? 0, kyotaku: seed[2] ?? 0,
                    dealer: Number(a.oya ?? kyokuNo % 4),
                    scores: ten.length === 4 ? ten : [25000, 25000, 25000, 25000],
                    dora: seed[5] !== undefined ? [idToTile(seed[5])] : [],
                    hands: [0, 1, 2, 3].map((i) => ints(a[`hai${i}`]).map(idToTile)),
                },
                events: [], results: [], pendingRiichi: [false, false, false, false], last: { p: -1, id: -1 }, initTen: ten,
            };
            continue;
        }
        if (!cur) continue;
        const tag = /^([TUVWDEFG])(\d+)$/.exec(name);
        if (tag) {
            const id = Number(tag[2]);
            const c = tag[1];
            if ('TUVW'.includes(c)) cur.events.push({ t: 'draw', p: 'TUVW'.indexOf(c), tile: idToTile(id) });
            else {
                const p = 'DEFG'.indexOf(c);
                const prev = cur.events[cur.events.length - 1];
                const tsumogiri = prev?.t === 'draw' && prev.p === p && prev.tile === idToTile(id);
                cur.events.push({ t: 'discard', p, tile: idToTile(id), riichi: cur.pendingRiichi[p], tsumogiri });
                cur.pendingRiichi[p] = false;
                cur.last = { p, id };
            }
            continue;
        }
        const a = attrsOf(m[2]);
        if (name === 'N') {
            const ev = decodeMeld(Number(a.m), Number(a.who), cur.last.id);
            if (ev) cur.events.push(ev);
        } else if (name === 'REACH') {
            if (a.step === '1') cur.pendingRiichi[Number(a.who)] = true;
        } else if (name === 'DORA') {
            cur.events.push({ t: 'dora', tile: idToTile(Number(a.hai)) });
        } else if (name === 'AGARI') {
            cur.results.push(resultFromAgari(a));
            const owari = ints(a.owari);
            if (owari.length >= 8) info.push(['final', [0, 1, 2, 3].map((i) => `${(owari[i * 2] ?? 0) * 100} (${owari[i * 2 + 1] ?? 0})`).join(' / ')]);
        } else if (name === 'RYUUKYOKU') {
            const sc = ints(a.sc);
            cur.results.push({
                kind: 'ryukyoku', yaku: [],
                ryukyoku: a.type ? RYUUKYOKU[a.type] ?? a.type : '荒牌平局',
                deltas: [0, 1, 2, 3].map((i) => (sc[i * 2 + 1] ?? 0) * 100),
                after: sc.length >= 8 ? [0, 1, 2, 3].map((i) => ((sc[i * 2] ?? 0) + (sc[i * 2 + 1] ?? 0)) * 100) : undefined,
            });
            const owari = ints(a.owari);
            if (owari.length >= 8) info.push(['final', [0, 1, 2, 3].map((i) => `${(owari[i * 2] ?? 0) * 100} (${owari[i * 2 + 1] ?? 0})`).join(' / ')]);
        }
        if (rounds.length >= MAX_GAMES) break;
    }
    finish();
    if (!rounds.length) return null;
    return { info, names, rounds };
}

// ───────────────────────── Tenhou JSON ─────────────────────────

/** 11..19 man, 21..29 pin, 31..39 sou, 41..47 honors, 51..53 red fives. */
function jsonTile(n: number): Tile {
    if (n >= 51 && n <= 53) return 34 + (n - 51);
    const suit = Math.floor(n / 10);
    const v = (n % 10) - 1;
    if (suit >= 1 && suit <= 3) return (suit - 1) * 9 + v;
    if (suit === 4) return 27 + v;
    return 0;
}

interface MeldStr { kind: MeldKind; tiles: Tile[]; called: number; fromRel: number }

/** "p212121", "21p2121", "c121314", "m21212121", "k...", "a..." : the letter stands before the called tile. */
function parseMeldString(s: string): MeldStr | null {
    const m = /^(.*?)([cpmka])(.*)$/.exec(s);
    if (!m) return null;
    const before = m[1].match(/\d{2}/g) ?? [];
    const after = m[3].match(/\d{2}/g) ?? [];
    const tiles = [...before, ...after].map((x) => jsonTile(Number(x)));
    const letter = m[2];
    const kind: MeldKind = letter === 'c' ? 'chi' : letter === 'p' ? 'pon' : letter === 'm' ? 'daiminkan' : letter === 'k' ? 'kakan' : 'ankan';
    const calledPos = before.length;
    // Relative seat of the discarder: letter at the front = from the previous seat (kamicha), middle = across, end = next seat.
    const n = tiles.length;
    const fromRel = kind === 'ankan' ? 0 : calledPos === 0 ? 3 : calledPos === n - 1 ? 1 : 2;
    return { kind, tiles, called: kind === 'ankan' ? -1 : kind === 'kakan' ? tiles.length - 1 : calledPos, fromRel };
}

function parseTenhouJson(text: string): MjFile | null {
    let j: { title?: string[] | string; name?: string[]; rule?: { disp?: string }; log?: unknown[][] };
    try { j = JSON.parse(text); } catch { return null; }
    if (!j || !Array.isArray(j.log)) return null;
    const info: InfoRows = [];
    const title = Array.isArray(j.title) ? j.title.filter(Boolean).join(' / ') : j.title;
    if (title) info.push(['title', String(title)]);
    if (j.rule?.disp) info.push(['rule', String(j.rule.disp)]);
    const names = Array.isArray(j.name) ? j.name.map(String) : [];
    names.forEach((n, i) => { if (n) info.push([`seat${i}`, n]); });
    const rounds: MjRound[] = [];
    for (const entry of j.log.slice(0, MAX_GAMES)) {
        if (!Array.isArray(entry) || entry.length < 17) continue;
        const kyokuInfo = entry[0] as number[];
        const kyokuNo = kyokuInfo[0] ?? 0;
        const hands = [4, 7, 10, 13].map((i) => (entry[i] as number[]).map(jsonTile));
        const draws = [5, 8, 11, 14].map((i) => entry[i] as Array<number | string>);
        const discards = [6, 9, 12, 15].map((i) => entry[i] as Array<number | string>);
        const dealer = kyokuNo % 4;
        const start: RoundStart = {
            wind: Math.floor(kyokuNo / 4), kyoku: (kyokuNo % 4) + 1, honba: kyokuInfo[1] ?? 0, kyotaku: kyokuInfo[2] ?? 0, dealer,
            scores: (entry[1] as number[]).slice(0, 4), dora: ((entry[2] as number[]) ?? []).map(jsonTile), hands,
        };
        const events: MjEvent[] = [];
        const idx = [0, 0, 0, 0];
        let p = dealer;
        let pending: { p: number; tile: Tile } | null = null;
        let guard = 0;
        const meldOf = (q: number, ms: MeldStr): MjEvent => ({ t: 'meld', p: q, kind: ms.kind, tiles: ms.tiles, called: ms.called, from: ms.kind === 'ankan' ? -1 : (q + ms.fromRel) % 4 });
        let ended = false;
        while (!ended && guard++ < 2000) {
            const d = draws[p][idx[p]];
            if (d === undefined) break;
            if (typeof d === 'number') events.push({ t: 'draw', p, tile: jsonTile(d) });
            else {
                const ms = parseMeldString(d);
                if (!ms) break;
                events.push(meldOf(p, ms));
            }
            pending = null;
            const x = discards[p][idx[p]];
            idx[p]++;
            if (x === undefined) break;
            const lastEv = events[events.length - 1];
            if (typeof x === 'string' && /[ak]/.test(x) && !/^r/.test(x)) {
                const ms = parseMeldString(x);
                if (!ms) break;
                events.push(meldOf(p, ms));
                continue; // the same seat draws again (rinshan)
            }
            if (x === 0) continue; // daiminkan: no discard, the same seat draws again
            let tile: Tile;
            let riichi = false;
            let tsumogiri = false;
            if (typeof x === 'string') {
                riichi = x.startsWith('r');
                const n = Number(x.slice(1));
                tsumogiri = n === 60;
                tile = n === 60 ? (lastEv.t === 'draw' ? lastEv.tile : 0) : jsonTile(n);
            } else {
                tsumogiri = x === 60;
                tile = x === 60 ? (lastEv.t === 'draw' ? lastEv.tile : 0) : jsonTile(x);
            }
            events.push({ t: 'discard', p, tile, riichi, tsumogiri });
            pending = { p, tile };
            // Who takes the discard? A pon or kan first, then a chi from the next seat.
            let taker = -1;
            for (let k = 1; k <= 3; k++) {
                const q = (p + k) % 4;
                const nd = draws[q][idx[q]];
                if (typeof nd !== 'string') continue;
                const ms = parseMeldString(nd);
                if (!ms || ms.kind === 'ankan' || ms.kind === 'kakan') continue;
                if (ms.kind === 'chi' && k !== 1) continue;
                if (!ms.tiles.some((tt) => tileType(tt) === tileType(pending!.tile))) continue;
                if (ms.kind !== 'chi') { taker = q; break; }
                if (taker < 0) taker = q;
            }
            p = taker >= 0 ? taker : (p + 1) % 4;
            if (taker < 0 && draws[p][idx[p]] === undefined) ended = true;
        }
        const results = jsonResult(entry[16] as unknown[]);
        rounds.push(replayRound(start, events, results));
    }
    if (!rounds.length) return null;
    return { info, names, rounds };
}

function jsonResult(r: unknown[] | undefined): MjResult[] {
    if (!Array.isArray(r) || typeof r[0] !== 'string') return [];
    const kind = r[0] as string;
    if (kind !== '和了') {
        return [{ kind: 'ryukyoku', yaku: [], ryukyoku: kind, deltas: ((r[1] as number[]) ?? [0, 0, 0, 0]).slice(0, 4) }];
    }
    const out: MjResult[] = [];
    for (let i = 1; i + 1 < r.length; i += 2) {
        const deltas = (r[i] as number[]).slice(0, 4);
        const det = r[i + 1] as unknown[];
        const winner = Number(det[0]);
        const from = Number(det[1]);
        const scoreText = String(det[3] ?? '');
        const fuM = /(\d+)符/.exec(scoreText);
        const ptM = /(\d+)点/.exec(scoreText) ?? /(\d+)-(\d+)点/.exec(scoreText);
        const yaku = det.slice(4).map((y) => {
            const mm = /^(.*?)\((\d+)飜\)$/.exec(String(y));
            return mm ? { name: mm[1], han: Number(mm[2]) } : { name: String(y).replace(/\(役満\)$/, '') };
        });
        out.push({
            kind: 'agari', winner, from, fu: fuM ? Number(fuM[1]) : undefined,
            points: ptM ? Number(ptM[1]) : undefined, yaku, deltas,
            ryukyoku: /満貫|役満/.test(scoreText) ? scoreText.replace(/\d+点.*$/, '') : undefined,
        });
    }
    return out;
}

// ───────────────────────── mjai ─────────────────────────

const MJAI_HONORS: Record<string, number> = { E: 27, S: 28, W: 29, N: 30, P: 31, F: 32, C: 33 };
function mjaiTile(s: string): Tile | null {
    if (MJAI_HONORS[s] !== undefined) return MJAI_HONORS[s];
    const m = /^([0-9])([mps])(r?)$/.exec(s);
    if (!m) return null;
    const suit = 'mps'.indexOf(m[2]);
    if (m[3] === 'r' || m[1] === '0') return 34 + suit;
    return suit * 9 + Number(m[1]) - 1;
}

interface MjaiEvent { type: string; actor?: number; target?: number; pai?: string; consumed?: string[]; tsumogiri?: boolean; dora_marker?: string; bakaze?: string; kyoku?: number; honba?: number; kyotaku?: number; oya?: number; scores?: number[]; tehais?: string[][]; deltas?: number[]; yaku?: Array<[string, number]>; fu?: number; fan?: number; hora_points?: number; hora_tehais?: string[]; }

function parseMjai(text: string): MjFile | null {
    let evs: MjaiEvent[] = [];
    const trimmed = text.trim();
    try {
        if (trimmed.startsWith('[')) evs = JSON.parse(trimmed);
        else evs = trimmed.split(/\r?\n/).filter((l) => l.trim().startsWith('{')).map((l) => JSON.parse(l));
    } catch { return null; }
    if (!evs.length || !evs.every((e) => e && typeof e.type === 'string')) return null;
    const info: InfoRows = [];
    const rounds: MjRound[] = [];
    let start: RoundStart | null = null;
    let events: MjEvent[] = [];
    let results: MjResult[] = [];
    let riichiPending = [false, false, false, false];
    const names: string[] = [];
    const finish = () => { if (start) rounds.push(replayRound(start, events, results)); start = null; events = []; results = []; };
    const tiles = (a?: string[]) => (a ?? []).map(mjaiTile).filter((t): t is Tile => t !== null);
    for (const e of evs) {
        switch (e.type) {
            case 'start_game': {
                const n = (e as unknown as { names?: string[] }).names;
                if (n) { n.forEach((s, i) => { names.push(s); info.push([`seat${i}`, s]); }); }
                break;
            }
            case 'start_kyoku':
                finish();
                riichiPending = [false, false, false, false];
                start = {
                    wind: e.bakaze === 'S' ? 1 : e.bakaze === 'W' ? 2 : 0, kyoku: e.kyoku ?? 1, honba: e.honba ?? 0, kyotaku: e.kyotaku ?? 0,
                    dealer: e.oya ?? 0, scores: e.scores ?? [25000, 25000, 25000, 25000],
                    dora: tiles(e.dora_marker ? [e.dora_marker] : []), hands: (e.tehais ?? []).map((h) => tiles(h)),
                };
                break;
            case 'tsumo': { const t = e.pai ? mjaiTile(e.pai) : null; if (t !== null && e.actor !== undefined) events.push({ t: 'draw', p: e.actor, tile: t }); break; }
            case 'reach': if (e.actor !== undefined) riichiPending[e.actor] = true; break;
            case 'dahai': {
                const t = e.pai ? mjaiTile(e.pai) : null;
                if (t !== null && e.actor !== undefined) {
                    events.push({ t: 'discard', p: e.actor, tile: t, riichi: riichiPending[e.actor], tsumogiri: !!e.tsumogiri });
                    riichiPending[e.actor] = false;
                }
                break;
            }
            case 'chi': case 'pon': case 'daiminkan': {
                const t = e.pai ? mjaiTile(e.pai) : null;
                if (t !== null && e.actor !== undefined) {
                    const all = [t, ...tiles(e.consumed)];
                    events.push({ t: 'meld', p: e.actor, kind: e.type, tiles: e.type === 'chi' ? all.sort((a, b) => a - b) : all, called: e.type === 'chi' ? all.sort((a, b) => a - b).indexOf(t) : 0, from: e.target ?? -1 });
                }
                break;
            }
            case 'ankan': if (e.actor !== undefined) events.push({ t: 'meld', p: e.actor, kind: 'ankan', tiles: tiles(e.consumed), called: -1, from: -1 }); break;
            case 'kakan': { const t = e.pai ? mjaiTile(e.pai) : null; if (t !== null && e.actor !== undefined) events.push({ t: 'meld', p: e.actor, kind: 'kakan', tiles: [t, ...tiles(e.consumed)], called: 0, from: -1 }); break; }
            case 'dora': { const t = e.dora_marker ? mjaiTile(e.dora_marker) : null; if (t !== null) events.push({ t: 'dora', tile: t }); break; }
            case 'hora':
                results.push({
                    kind: 'agari', winner: e.actor, from: e.target, fu: e.fu, points: e.hora_points,
                    yaku: (e.yaku ?? []).map(([n, h]) => ({ name: n, han: h })), deltas: (e.deltas ?? [0, 0, 0, 0]).slice(0, 4),
                    handTiles: e.hora_tehais ? tiles(e.hora_tehais) : undefined,
                });
                break;
            case 'ryukyoku': results.push({ kind: 'ryukyoku', yaku: [], ryukyoku: '流局', deltas: (e.deltas ?? [0, 0, 0, 0]).slice(0, 4) }); break;
            default: break;
        }
        if (rounds.length >= MAX_GAMES) break;
    }
    finish();
    return rounds.length ? { info, names, rounds } : null;
}

/** `.mjson` / `.tenhou`: Tenhou JSON, or mjai events; `.mjlog`: XML. */
export function parseMahjong(text: string): MjFile | null {
    const t = text.trimStart();
    if (t.startsWith('<')) return parseMjlog(text);
    return parseTenhouJson(text) ?? parseMjai(text);
}
