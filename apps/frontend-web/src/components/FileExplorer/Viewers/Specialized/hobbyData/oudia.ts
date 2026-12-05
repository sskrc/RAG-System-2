import { decodeText, splitLines } from './text';

// OuDia (.oud, Shift_JIS) and OuDiaSecond (.oud2, UTF-8): a tree of
// `Name.` ... `.` blocks holding `Key=Value` lines. Stations, train types,
// and per diagram a list of trains for each direction whose `EkiJikoku` is
// one entry per station: `<kind>;<arrival>/<departure>`.

export interface OudStation {
    name: string;
    /** Whether the timetable shows departures, arrivals or both for this station. */
    format: string;
    main: boolean;
}

export interface OudType {
    name: string;
    short: string;
    /** The line colour exactly as the file gives it, as `#rrggbb`. */
    lineColor: string;
    textColor: string;
    style: string;
    bold: boolean;
}

/** kind: 0 none, 1 stops, 2 passes, 3 off the route. Times are seconds from midnight. */
export interface OudStop {
    kind: number;
    arr: number | null;
    dep: number | null;
}

export interface OudTrain {
    number: string;
    name: string;
    type: number;
    note: string;
    stops: OudStop[];
}

export interface OudDia {
    name: string;
    down: OudTrain[];
    up: OudTrain[];
}

export interface OudiaData {
    title: string;
    version: string;
    stations: OudStation[];
    types: OudType[];
    dias: OudDia[];
    second: boolean;
}

interface Block {
    name: string;
    props: Map<string, string>;
    blocks: Block[];
}

function parseBlocks(text: string): { root: Block; fileType: string } {
    const root: Block = { name: '', props: new Map(), blocks: [] };
    const stack: Block[] = [root];
    let fileType = '';
    for (const raw of splitLines(text)) {
        const line = raw.replace(/^\uFEFF/, '');
        if (line === '') continue;
        const top = stack[stack.length - 1];
        if (line === '.') {
            if (stack.length > 1) stack.pop();
            continue;
        }
        const eq = line.indexOf('=');
        if (eq < 0) {
            if (/^[A-Za-z0-9_]+\.$/.test(line)) {
                const b: Block = { name: line.slice(0, -1), props: new Map(), blocks: [] };
                top.blocks.push(b);
                stack.push(b);
            }
            continue;
        }
        const key = line.slice(0, eq);
        if (key === 'FileType' && stack.length === 1) fileType = line.slice(eq + 1);
        if (!top.props.has(key)) top.props.set(key, line.slice(eq + 1));
    }
    return { root, fileType };
}

/** Delphi's TColor text: `00BBGGRR`. */
function oudColor(value: string | undefined): string {
    const m = /^([0-9a-f]{2})?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec((value ?? '').trim());
    if (!m) return '';
    return `#${m[4]}${m[3]}${m[2]}`.toLowerCase();
}

/** `930`, `0930`, `93015`, `093015` (H:MM, HH:MM, H:MM:SS, HH:MM:SS) to seconds. */
function oudTime(text: string): number | null {
    const d = text.replace(/\D/g, '');
    if (d.length < 3 || d.length > 6) return null;
    const hasSec = d.length >= 5;
    const secPart = hasSec ? d.slice(-2) : '00';
    const rest = hasSec ? d.slice(0, -2) : d;
    const h = Number(rest.slice(0, -2));
    const m = Number(rest.slice(-2));
    if (!Number.isFinite(h) || m > 59) return null;
    return h * 3600 + m * 60 + Number(secPart);
}

function parseStop(entry: string): OudStop {
    const semi = entry.indexOf(';');
    const kindText = semi < 0 ? entry : entry.slice(0, semi);
    const kind = Number(kindText.replace(/\D/g, ''));
    const none: OudStop = { kind: Number.isFinite(kind) && kindText !== '' ? kind : 0, arr: null, dep: null };
    if (semi < 0) return none;
    // OuDiaSecond appends `$<track>` to a time.
    const body = entry.slice(semi + 1).replace(/\$[^/,]*/g, '');
    const slash = body.indexOf('/');
    if (slash < 0) {
        const t = oudTime(body);
        return { kind: none.kind, arr: t, dep: t };
    }
    return { kind: none.kind, arr: oudTime(body.slice(0, slash)), dep: oudTime(body.slice(slash + 1)) };
}

const trainOf = (b: Block): OudTrain => ({
    number: b.props.get('Ressyabangou') ?? '',
    name: [b.props.get('Ressyamei'), b.props.get('Gousuu')].filter(Boolean).join(' '),
    type: Number(b.props.get('Syubetsu') ?? 0) || 0,
    note: b.props.get('Bikou') ?? '',
    stops: (b.props.get('EkiJikoku') ?? '').split(',').map(parseStop),
});

export function parseOudia(bytes: Uint8Array): OudiaData {
    // The UTF-8 BOM or valid UTF-8 means OuDiaSecond; otherwise it is Shift_JIS.
    const text = decodeText(bytes, 'shift_jis');
    const { root, fileType } = parseBlocks(text);
    const rosen = root.blocks.find(b => b.name === 'Rosen');
    if (!rosen || !fileType.startsWith('OuDia')) throw new Error('format');
    const stations: OudStation[] = rosen.blocks.filter(b => b.name === 'Eki').map(b => ({
        name: b.props.get('Ekimei') ?? '',
        format: b.props.get('Ekijikokukeisiki') ?? '',
        main: (b.props.get('Ekikibo') ?? '').endsWith('Syuyou'),
    }));
    const types: OudType[] = rosen.blocks.filter(b => b.name === 'Ressyasyubetsu').map(b => ({
        name: b.props.get('Syubetsumei') ?? '',
        short: b.props.get('Ryakusyou') ?? '',
        lineColor: oudColor(b.props.get('DiagramSenColor')),
        textColor: oudColor(b.props.get('JikokuhyouMojiColor')),
        style: b.props.get('DiagramSenStyle') ?? '',
        bold: b.props.get('DiagramSenIsBold') === '1',
    }));
    const dias: OudDia[] = rosen.blocks.filter(b => b.name === 'Dia').map(b => ({
        name: b.props.get('DiaName') ?? '',
        down: (b.blocks.find(x => x.name === 'Kudari')?.blocks ?? []).filter(x => x.name === 'Ressya').map(trainOf),
        up: (b.blocks.find(x => x.name === 'Nobori')?.blocks ?? []).filter(x => x.name === 'Ressya').map(trainOf),
    }));
    return {
        title: rosen.props.get('Rosenmei') ?? '',
        version: fileType,
        stations,
        types,
        dias,
        second: fileType.startsWith('OuDiaSecond'),
    };
}

export const formatClock = (sec: number, withSeconds = false): string => {
    const total = Math.round(sec);
    const h = Math.floor(total / 3600) % 24;
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const hm = `${h}:${String(m).padStart(2, '0')}`;
    return withSeconds && s ? `${hm}:${String(s).padStart(2, '0')}` : hm;
};
