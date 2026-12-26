import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Gamepad2, PanelLeft } from 'lucide-react';
import { gunzipSync } from 'fflate';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementWidth } from '../Common/useElementWidth';
import { useContentUrl } from '../Common/ShareContext';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { decodeRecordText } from './boardGame/text';
import { buildChessGame, parsePositionFile, pgnHeadline, splitPgn, type ChessGame } from './boardGame/chess';
import { parseGib, parseNgf, parseSgfCollection, parseUgf, sgfToRecord, type GoRecord } from './boardGame/go';
import { parseCsaFile, parseJkf, parseKi2, parseKif, parseSfenFile, type ShogiRecord } from './boardGame/shogi';
import { parseMahjong, type MjFile, type MjRound } from './boardGame/mahjong';
import { parseIpuz, parseJpz, parsePuz, type Crossword } from './boardGame/crossword';
import type { GameHeadline } from './boardGame/types';
import styles from './BoardGamePreview.module.css';

const ChessView = React.lazy(() => import('./boardGame/ChessView'));
const GoView = React.lazy(() => import('./boardGame/GoView'));
const ShogiView = React.lazy(() => import('./boardGame/ShogiView'));
const MahjongView = React.lazy(() => import('./boardGame/MahjongView'));
const CrosswordView = React.lazy(() => import('./boardGame/CrosswordView'));

// Chess (PGN / FEN / EPD), go (SGF / NGF / GIB / UGF), shogi (KIF / KI2 /
// CSA / JKF / SFEN / USI), mahjong (Tenhou mjlog / JSON / mjai) and
// crosswords (PUZ / IPUZ / JPZ): the format is picked from the extension, the
// record is parsed in the browser, and each game has its own board in
// boardGame/. A file with several games (a PGN collection, an SGF collection,
// the rounds of a mahjong match) lists them on the left.

interface BoardGamePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 32 * 1024 * 1024;

type Base = { items: GameHeadline[]; text: string | null; truncated: boolean };
type Loaded = Base & (
    | { family: 'chess'; get: (i: number) => ChessGame }
    | { family: 'go'; get: (i: number) => GoRecord }
    | { family: 'shogi'; get: (i: number) => ShogiRecord }
    | { family: 'mahjong'; file: MjFile }
    | { family: 'crossword'; cw: Crossword }
);

class FormatError extends Error {}

const extOf = (name: string) => name.slice(name.lastIndexOf('.') + 1).toLowerCase();

const gunzipIfNeeded = (bytes: Uint8Array): Uint8Array => {
    if (bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
        try { return gunzipSync(bytes); } catch { throw new FormatError('gunzip'); }
    }
    return bytes;
};

function parseFile(filename: string, input: Uint8Array, truncated: boolean): Loaded {
    const ext = extOf(filename);
    const base = { truncated };
    switch (ext) {
        case 'pgn': {
            const text = decodeRecordText(input, 'latin');
            const games = splitPgn(text);
            if (!games.length) throw new FormatError('empty');
            const cache = new Map<number, ChessGame>();
            return {
                ...base, family: 'chess', text, items: games.map(pgnHeadline),
                get: (i) => { let g = cache.get(i); if (!g) { g = buildChessGame(games[i]); cache.set(i, g); } return g; },
            };
        }
        case 'fen': case 'epd': {
            const text = decodeRecordText(input, 'latin');
            const list = parsePositionFile(text);
            if (!list.length) throw new FormatError('empty');
            return { ...base, family: 'chess', text, items: list.map((x) => ({ title: x.title })), get: (i) => list[i].game };
        }
        case 'sgf': {
            const text = decodeRecordText(input, 'korean');
            const roots = parseSgfCollection(text);
            if (!roots.length) throw new FormatError('empty');
            const cache = new Map<number, GoRecord>();
            const get = (i: number) => { let r = cache.get(i); if (!r) { r = sgfToRecord(roots[i]); cache.set(i, r); } return r; };
            const items = roots.map((r, i) => {
                const pb = r.props.get('PB')?.[0], pw = r.props.get('PW')?.[0];
                const title = pb || pw ? `${pb ?? '?'} – ${pw ?? '?'}` : r.props.get('GN')?.[0] || `#${i + 1}`;
                return { title, sub: [r.props.get('RE')?.[0], r.props.get('DT')?.[0]].filter(Boolean).join(' · ') };
            });
            return { ...base, family: 'go', text, items, get };
        }
        case 'ngf': case 'gib': case 'ugf': {
            const text = decodeRecordText(input, 'korean');
            const rec = ext === 'ngf' ? parseNgf(text) : ext === 'gib' ? parseGib(text) : parseUgf(text);
            if (!rec) throw new FormatError('empty');
            return { ...base, family: 'go', text, items: [{ title: rec.info.find((r) => r[0] === 'title')?.[1] ?? filename }], get: () => rec };
        }
        case 'kif': case 'ki2': case 'jkf': case 'csa': case 'sfen': case 'usi': {
            const text = decodeRecordText(input, 'japanese');
            if (ext === 'csa') {
                const recs = parseCsaFile(text);
                if (!recs.length) throw new FormatError('empty');
                const items = recs.map((r, i) => {
                    const a = r.info.find((x) => x[0] === '先手')?.[1], b = r.info.find((x) => x[0] === '後手')?.[1];
                    return { title: a || b ? `${a ?? '?'} – ${b ?? '?'}` : `#${i + 1}` };
                });
                return { ...base, family: 'shogi', text, items, get: (i) => recs[i] };
            }
            if (ext === 'sfen' || ext === 'usi') {
                const list = parseSfenFile(text);
                if (!list.length) throw new FormatError('empty');
                return { ...base, family: 'shogi', text, items: list.map((x) => ({ title: x.title })), get: (i) => list[i].rec };
            }
            let rec: ShogiRecord | null;
            if (ext === 'jkf') rec = parseJkf(text);
            else if (ext === 'ki2' || (!/手数[-－ー]+指手/.test(text) && /[▲△]/.test(text) && !/^\s*1\s+/m.test(text))) rec = parseKi2(text);
            else rec = parseKif(text);
            if (!rec || (!rec.moves.length && !rec.start.board.some(Boolean))) throw new FormatError('empty');
            const title = rec.info.find((x) => x[0] === '先手' || x[0] === '下手')?.[1];
            const title2 = rec.info.find((x) => x[0] === '後手' || x[0] === '上手')?.[1];
            return { ...base, family: 'shogi', text, items: [{ title: title || title2 ? `${title ?? '?'} – ${title2 ?? '?'}` : filename }], get: () => rec! };
        }
        case 'mjlog': case 'tenhou': case 'mjson': {
            const text = decodeRecordText(gunzipIfNeeded(input), 'japanese');
            const file = parseMahjong(text);
            if (!file) throw new FormatError('empty');
            return { ...base, family: 'mahjong', text, file, items: file.rounds.map((r) => ({ title: `${r.title} ${r.sub}` })) };
        }
        case 'puz': case 'ipuz': case 'jpz': {
            const cw = ext === 'puz' ? parsePuz(input) : ext === 'ipuz' ? parseIpuz(decodeRecordText(input, 'latin')) : parseJpz(input);
            if (!cw) throw new FormatError('empty');
            return { ...base, family: 'crossword', cw, text: ext === 'puz' || ext === 'jpz' ? null : decodeRecordText(input, 'latin'), items: [{ title: cw.info[0]?.[1] ?? filename }] };
        }
        default:
            throw new FormatError('unsupported');
    }
}

type Tab = 'view' | 'raw';
const RAW_LIMIT = 1_000_000;

const BoardGamePreview: React.FC<BoardGamePreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const loadKey = `${fileUuid}|${shareToken ?? ''}`;
    const [result, setResult] = useState<{ key: string; loaded?: Loaded; error?: string } | null>(null);
    const [selected, setSelected] = useState(0);
    const [tab, setTab] = useState<Tab>('view');
    const [listPref, setListPref] = useState<{ narrow: boolean; open: boolean } | null>(null);
    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                const head = await fetchHead(contentUrl, MAX_BYTES, { signal });
                if (signal.aborted) return;
                const loaded = parseFile(filename, head.bytes, head.truncated);
                setSelected(0);
                setTab('view');
                setResult({ key: loadKey, loaded });
            } catch (e) {
                if (signal.aborted) return;
                const code = e instanceof FormatError ? e.message : 'other';
                setResult({ key: loadKey, error: code === 'other' && e instanceof Error ? `other:${e.message}` : code });
            }
        })();
        return () => controller.abort();
    }, [loadKey, contentUrl, filename]);

    const current = result?.key === loadKey ? result : null;
    const loaded = current?.loaded;
    const labelOf = useMemo(() => (key: string) => t(`preview.boardGame.info.${key}`, { defaultValue: key }), [t]);
    const multi = (loaded?.items.length ?? 0) > 1;
    const listOpen = multi && (listPref && listPref.narrow === narrow ? listPref.open : !narrow);

    const item = loaded ? Math.min(selected, loaded.items.length - 1) : 0;
    // The record of the chosen game: built when it is chosen, not for the whole collection.
    const record = useMemo((): { ok: false } | { ok: true; family: Loaded['family']; data: unknown } | null => {
        if (!loaded) return null;
        try {
            switch (loaded.family) {
                case 'chess': case 'go': case 'shogi': return { ok: true, family: loaded.family, data: loaded.get(item) };
                case 'mahjong': return { ok: true, family: 'mahjong', data: loaded.file.rounds[item] };
                case 'crossword': return { ok: true, family: 'crossword', data: loaded.cw };
            }
        } catch {
            return { ok: false };
        }
    }, [loaded, item]);

    const view = (() => {
        if (!loaded || !record) return null;
        if (!record.ok) return <StatusPane tone="error">{t('preview.boardGame.errBroken')}</StatusPane>;
        switch (record.family) {
            case 'chess': return <ChessView key={item} game={record.data as ChessGame} labelOf={labelOf} />;
            case 'go': return <GoView key={item} rec={record.data as GoRecord} labelOf={labelOf} />;
            case 'shogi': return <ShogiView key={item} rec={record.data as ShogiRecord} labelOf={labelOf} />;
            case 'mahjong': return loaded.family === 'mahjong' ? <MahjongView key={item} file={loaded.file} round={record.data as MjRound} labelOf={labelOf} /> : null;
            case 'crossword': return <CrosswordView key={item} cw={record.data as Crossword} labelOf={labelOf} />;
        }
    })();

    const errorText = (() => {
        const e = current?.error;
        if (!e) return '';
        if (e === 'unsupported') return t('preview.boardGame.errUnsupported');
        if (e === 'empty') return t('preview.boardGame.errEmpty');
        if (e === 'gunzip') return t('preview.boardGame.errGzip');
        return t('preview.boardGame.errOther', { detail: e.replace(/^other:/, '') });
    })();

    const tabItems = [
        { key: 'view' as Tab, label: t('preview.boardGame.tabView') },
        { key: 'raw' as Tab, label: t('preview.boardGame.tabRaw') },
    ];
    const hasRaw = !!loaded && loaded.text !== null;

    return (
        <div ref={rootRef} className="vw-shell">
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <Gamepad2 size={15} />
                <span className="vw-bar-title">{filename}</span>
                {loaded && !narrow && (
                    <span className="vw-bar-note ui-text-ellipsis">
                        {multi ? t('preview.boardGame.gameCount', { count: loaded.items.length }) : ''}
                        {loaded.truncated ? ` ${t('preview.boardGame.truncated', { mb: MAX_BYTES / 1048576 })}` : ''}
                    </span>
                )}
                {multi && tab === 'view' && (
                    <div className="vw-bar-actions">
                        <button
                            type="button" className={`ui-tab-btn${listOpen ? ' is-active' : ''}`} aria-pressed={!!listOpen}
                            aria-label={t('preview.boardGame.toggleList')} title={t('preview.boardGame.toggleList')}
                            onClick={() => setListPref({ narrow, open: !listOpen })}
                        >
                            <PanelLeft size={13} />
                        </button>
                    </div>
                )}
                {hasRaw && (
                    <div className="vw-bar-tabs">
                        <ViewModeTabs active={tab} items={tabItems} onChange={setTab} stretch={narrow} />
                    </div>
                )}
            </div>
            {!current && <StatusPane tone="loading">{t('preview.boardGame.parsing')}</StatusPane>}
            {current?.error && <StatusPane tone="error">{errorText}</StatusPane>}
            {loaded && tab === 'raw' && (
                <pre className={styles.rawText}>
                    {loaded.text!.length > RAW_LIMIT ? `${loaded.text!.slice(0, RAW_LIMIT)}\n…` : loaded.text}
                </pre>
            )}
            {loaded && tab === 'view' && (
                <div className={`${styles.body}${narrow ? ` ${styles.bodyNarrow}` : ''}`}>
                    {listOpen && (
                        <div className={`${styles.gameList}${narrow ? ` ${styles.gameListNarrow}` : ''}`} role="listbox" aria-label={t('preview.boardGame.gameList')}>
                            {loaded.items.slice(0, 2000).map((g, i) => (
                                <button
                                    key={i} type="button" role="option" aria-selected={i === item}
                                    className={`vw-row${i === item ? ' is-active' : ''} ${styles.gameRow}`}
                                    onClick={() => setSelected(i)}
                                >
                                    <span className={`vw-row-name ${styles.gameName}`}>{g.title}</span>
                                    {g.sub && <span className={`ui-text-ellipsis ${styles.gameSub}`}>{g.sub}</span>}
                                </button>
                            ))}
                            {loaded.items.length > 2000 && <div className={`ui-text-ellipsis ${styles.gameSub}`}>{t('preview.boardGame.listCut', { n: 2000 })}</div>}
                        </div>
                    )}
                    <div className={styles.viewPane}>
                        <Suspense fallback={<StatusPane tone="loading">{t('preview.boardGame.parsing')}</StatusPane>}>{view}</Suspense>
                    </div>
                </div>
            )}
        </div>
    );
};

export default BoardGamePreview;
