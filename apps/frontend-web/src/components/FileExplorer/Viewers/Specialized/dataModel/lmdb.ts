/**
 * LMDB data files (`data.mdb`, or a single `.lmdb` file): the two meta pages
 * give the page size and the root of the main database; its B+tree is walked
 * for keys, values, overflow pages and named sub-databases. Little-endian
 * 64-bit builds only (what every common platform writes). Duplicate-sorted
 * values are counted, not listed.
 */

const MAGIC = 0xbeefc0de;
const P_BRANCH = 1;
const P_LEAF = 2;
const P_OVERFLOW = 4;
const P_LEAF2 = 0x20;
const F_BIGDATA = 1;
const F_SUBDATA = 2;
const F_DUPDATA = 4;
const HEADER = 16;
const MAX_WALK_PAGES = 400_000;

export interface LmdbEntry {
    key: Uint8Array;
    /** The value, cut to `PREVIEW` bytes. */
    value: Uint8Array;
    size: number;
    /** Values stored under this key when the database keeps duplicates. */
    dups?: number;
    /** A named database lives under this key. */
    sub?: LmdbDb;
}

export interface LmdbDb {
    name: string;
    entries: number;
    depth: number;
    root: number;
}

export interface LmdbFile {
    pageSize: number;
    version: number;
    mapSize: number;
    lastPage: number;
    txn: number;
    main: LmdbDb;
    /** Named databases found as keys of the main one. */
    databases: LmdbDb[];
    /** Read the entries of a database (up to `limit`), in key order. */
    entries: (db: LmdbDb, limit: number) => { rows: LmdbEntry[]; truncated: boolean };
}

const PREVIEW = 160;

/** A data file's head: a meta page with the LMDB magic (for `sniff`). */
export function looksLikeLmdb(head: Uint8Array): boolean {
    if (head.length < 24 + HEADER) return false;
    const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
    return v.getUint32(HEADER, true) === MAGIC && (v.getUint16(10, true) & 8) !== 0;
}

export function readLmdb(bytes: Uint8Array): LmdbFile {
    if (!looksLikeLmdb(bytes)) throw new Error('format');
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u64 = (p: number) => v.getUint32(p, true) + v.getUint32(p + 4, true) * 4294967296;
    // MDB_meta, after the 16-byte page header: magic(4) version(4) address(8) mapsize(8),
    // then the free and main MDB_db (48 bytes each), last_pg(8) and txnid(8). The page
    // size is the free database's `md_pad`.
    const psize = v.getUint32(HEADER + 24, true);
    if (psize < 512 || psize > 65536 || (psize & (psize - 1)) !== 0) throw new Error('format');
    const txnAt = HEADER + 24 + 96 + 8;
    const second = psize + txnAt + 8 <= bytes.length && v.getUint32(psize + HEADER, true) === MAGIC;
    const useSecond = second && u64(psize + txnAt) > u64(txnAt);
    const metaAt = useSecond ? psize : 0;
    const txn = u64(metaAt + txnAt);

    const base = metaAt + HEADER;
    const dbAt = (p: number, name: string): LmdbDb => ({
        name,
        depth: v.getUint16(p + 6, true),
        entries: u64(p + 32),
        root: u64(p + 40),
    });
    const NONE = 0xffffffffffff;
    const main = dbAt(base + 24 + 48, '');

    const pageAt = (pg: number): number => {
        const at = pg * psize;
        if (at < 0 || at + HEADER > bytes.length) throw new Error('format');
        return at;
    };

    const nodeAt = (page: number, i: number): number => page + v.getUint16(page + HEADER + i * 2, true);

    const entries = (db: LmdbDb, limit: number): { rows: LmdbEntry[]; truncated: boolean } => {
        const rows: LmdbEntry[] = [];
        let truncated = false;
        let visited = 0;
        if (db.root === NONE || db.root > 0xfffffffffff || db.entries === 0) return { rows, truncated };
        const walk = (pg: number): boolean => {
            if (++visited > MAX_WALK_PAGES) { truncated = true; return false; }
            const page = pageAt(pg);
            const flags = v.getUint16(page + 10, true);
            const lower = v.getUint16(page + 12, true);
            const n = (lower - HEADER) >> 1;
            if (flags & P_BRANCH) {
                for (let i = 0; i < n; i++) {
                    const nd = nodeAt(page, i);
                    const child = v.getUint16(nd, true) + v.getUint16(nd + 2, true) * 65536 + v.getUint16(nd + 4, true) * 4294967296;
                    if (!walk(child)) return false;
                }
                return true;
            }
            if (!(flags & P_LEAF) || flags & P_LEAF2) return true;
            for (let i = 0; i < n; i++) {
                if (rows.length >= limit) { truncated = true; return false; }
                const nd = nodeAt(page, i);
                const size = v.getUint16(nd, true) + v.getUint16(nd + 2, true) * 65536;
                const nflags = v.getUint16(nd + 4, true);
                const ksize = v.getUint16(nd + 6, true);
                const key = bytes.subarray(nd + 8, nd + 8 + ksize);
                const dp = nd + 8 + ksize;
                const entry: LmdbEntry = { key, value: new Uint8Array(0), size };
                if (nflags & F_SUBDATA && !(nflags & F_DUPDATA)) {
                    entry.sub = dbAt(dp, new TextDecoder('utf-8').decode(key));
                    entry.size = 0;
                } else if (nflags & F_SUBDATA) {
                    entry.dups = u64(dp + 32);
                } else if (nflags & F_DUPDATA) {
                    const sp = dp;
                    entry.dups = (v.getUint16(sp + 12, true) - HEADER) >> 1;
                } else if (nflags & F_BIGDATA) {
                    const op = pageAt(u64(dp));
                    if (v.getUint16(op + 10, true) & P_OVERFLOW) {
                        entry.value = bytes.subarray(op + HEADER, op + HEADER + Math.min(size, PREVIEW));
                    }
                } else {
                    entry.value = bytes.subarray(dp, dp + Math.min(size, PREVIEW));
                }
                rows.push(entry);
            }
            return true;
        };
        try {
            walk(db.root);
        } catch {
            truncated = true;
        }
        return { rows, truncated };
    };

    const mainRows = entries(main, 5000).rows;
    const databases = mainRows.filter(r => r.sub).map(r => r.sub as LmdbDb);
    return {
        pageSize: psize,
        version: v.getUint32(base + 4, true),
        mapSize: u64(base + 16),
        lastPage: u64(base + 24 + 96),
        txn,
        main,
        databases,
        entries,
    };
}
