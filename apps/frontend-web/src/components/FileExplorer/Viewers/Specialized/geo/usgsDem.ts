import { type DemGrid, degreeCells, finish, looksLikeAsciiGrid } from './dem';
import { latin1 } from './types';

// USGS DEM (`.dem`, the ASCII "Standard" format): a type A record that describes the quadrangle, then one type B
// record per profile (a column of elevations, south to north, the columns running west to east). Records are 1024
// characters; files come padded to 1024, or one record per line (LF or CRLF), so the lines decide when there are any.

const A_SIZE = 1024;
/** A profile record's header: row and column id, rows and columns it holds (4 x I6), then x, y, datum and the profile's min and max (5 x D24.15). */
const B_HEADER = 144;
/** Void samples are -32767 or -32768 in most files and -32000 in some; no real elevation is below that. */
const VOID_BELOW = -31999;
const MAX_CELLS = 40_000_000;
const FEET = 0.3048;

const field = (a: string, from: number, to: number): string => a.slice(from - 1, to);
const int = (s: string): number => Number.parseInt(s, 10);
const real = (s: string): number => Number(s.trim().replace(/[dD]/, 'e'));

/** The type A record's fixed fields, which sit in the same place in every USGS DEM. */
function looksLikeTypeA(a: string): boolean {
    if (a.length < 864) return false;
    const code = (from: number, to: number, max: number, min = 0) => {
        const s = field(a, from, to);
        return /^\s*\d+\s*$/.test(s) && int(s) >= min && int(s) <= max;
    };
    return code(145, 150, 3) && code(151, 156, 2) && code(157, 162, 3) && code(529, 534, 3) && code(535, 540, 2, 1) && int(field(a, 541, 546)) === 4
        && /^(\s*[-+]?\d*\.?\d+[DdEe][+-]\d+){8}\s*$/.test(field(a, 547, 738));
}

const looksLikeUsgsDem = (head: Uint8Array): boolean => looksLikeTypeA(latin1(head.subarray(0, 900)));

/** `.asc` is an ESRI ASCII grid or a PGP armor, `.dem` a USGS DEM or a game's demo recording: the head decides (the registry asks for `.asc` and `.dem` only). */
export const sniffDemGrid = (head: Uint8Array, filename: string): boolean => (/\.dem$/i.test(filename) ? looksLikeUsgsDem(head) : looksLikeAsciiGrid(head));

const UNITS = ['radians', 'feet', 'metres', 'arc-seconds'];
const SYSTEMS = ['Geographic', 'UTM', 'State plane', 'Other'];

export function readUsgsDem(bytes: Uint8Array): DemGrid {
    const text = latin1(bytes);
    const a = text.slice(0, 900);
    if (!looksLikeTypeA(a)) throw new Error('DEM: not a USGS DEM');
    const system = int(field(a, 157, 162));
    const groundUnit = int(field(a, 529, 534));
    const elevUnit = int(field(a, 535, 540));
    const resolution = [field(a, 817, 828), field(a, 829, 840), field(a, 841, 852)].map(real);
    const [dx, dy, dz] = resolution;
    if (!(dy > 0) || !(dx > 0) || !(dz > 0)) throw new Error('DEM: bad resolution');
    const elevationScale = elevUnit === 1 ? FEET : 1;

    // records: the lines when the file has them, else blocks of 1024
    const firstNewline = text.indexOf('\n');
    let records: string[];
    if (firstNewline >= 0 && firstNewline <= A_SIZE + 2) {
        records = text.split(/\r?\n/);
        records.shift();
    } else {
        records = [];
        for (let at = A_SIZE; at < text.length; at += A_SIZE) records.push(text.slice(at, at + A_SIZE));
    }

    interface Profile { column: number; x: number; y: number; datum: number; values: number[] }
    const profiles: Profile[] = [];
    for (let r = 0; r < records.length;) {
        const head = records[r];
        if (head.trim() === '') { r += 1; continue; }
        if (head.length < B_HEADER) break;
        const count = int(head.slice(12, 18));
        const columns = int(head.slice(18, 24));
        if (!(count > 0) || columns !== 1 || count > 100_000) break;
        const profile: Profile = { column: int(head.slice(6, 12)), x: real(head.slice(24, 48)), y: real(head.slice(48, 72)), datum: real(head.slice(72, 96)), values: [] };
        let chunk = head.slice(B_HEADER);
        for (;;) {
            for (let at = 0; at + 6 <= chunk.length && profile.values.length < count; at += 6) {
                const word = chunk.slice(at, at + 6);
                if (word.trim() === '') continue;
                profile.values.push(int(word));
            }
            r += 1;
            if (profile.values.length >= count || r >= records.length) break;
            chunk = records[r];
        }
        profiles.push(profile);
        if (profiles.length > 100_000) break;
    }
    if (profiles.length === 0) throw new Error('DEM: no profiles');

    // The grid: the columns side by side, every row of the lowest profile start to the highest profile end.
    let low = Infinity;
    let high = -Infinity;
    for (const p of profiles) {
        low = Math.min(low, p.y);
        high = Math.max(high, p.y + (p.values.length - 1) * dy);
    }
    const width = profiles.length;
    const height = Math.round((high - low) / dy) + 1;
    if (width * height > MAX_CELLS) throw new Error('DEM: too large');
    const values = new Float32Array(width * height).fill(NaN);
    profiles.forEach((p, col) => {
        const start = Math.round((p.y - low) / dy);
        p.values.forEach((v, i) => {
            if (v < VOID_BELOW) return;
            values[(height - 1 - (start + i)) * width + col] = (p.datum + v * dz) * elevationScale;
        });
    });

    // the corners (SW, NW, NE, SE) give the extent; geographic DEMs state them in arc-seconds
    const corners = Array.from({ length: 8 }, (_, i) => real(field(a, 547 + i * 24, 570 + i * 24)));
    const xs = [corners[0], corners[2], corners[4], corners[6]];
    const ys = [corners[1], corners[3], corners[5], corners[7]];
    const geographic = system === 0;
    const scale = geographic ? 1 / 3600 : 1;
    const extent = { west: Math.min(...xs) * scale, south: Math.min(...ys) * scale, east: Math.max(...xs) * scale, north: Math.max(...ys) * scale };
    const cells = geographic ? degreeCells(extent, width, height) : { cellX: groundUnit === 1 ? dx * FEET : dx, cellY: groundUnit === 1 ? dy * FEET : dy };
    const title = field(a, 1, 40).trim();
    return finish({
        width, height, values, extent, geographic, ...cells, format: 'USGS DEM',
        facts: [
            ...(title ? [['name', title] as [string, string]] : []),
            ['referenceSystem', SYSTEMS[system] ?? String(system)],
            ...(system === 1 ? [['zone', String(int(field(a, 163, 168)))] as [string, string]] : []),
            ['groundUnit', UNITS[groundUnit] ?? String(groundUnit)],
            ['elevationUnit', UNITS[elevUnit] ?? String(elevUnit)],
            ['profiles', String(profiles.length)],
        ],
    });
}
