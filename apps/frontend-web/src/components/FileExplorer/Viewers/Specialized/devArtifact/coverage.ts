import { FormatError, decodeUtf8 } from './model';
import { descendants, kid, kids, parseXml } from './miniXml';

// Coverage reports: lcov (.lcov, and .info with the TN:/SF: head), gcov's
// .gcov text and JaCoCo's XML. Each becomes the same list of files with line,
// function and branch counts; a file opens to its line hits.

export interface CovLine {
    n: number;
    /** Times the line ran; -1 for a line the compiler gave no code (gcov only). */
    count: number;
    /** The source line, when the report carries it (gcov). */
    text?: string;
    /** JaCoCo: missed / covered branches on the line. */
    branches?: [number, number];
}

export interface CovFunction { name: string; line: number; count: number }

export interface CovFile {
    name: string;
    lines: CovLine[];
    functions: CovFunction[];
    linesFound: number;
    linesHit: number;
    functionsFound: number;
    functionsHit: number;
    branchesFound: number;
    branchesHit: number;
}

export interface Coverage {
    format: 'lcov' | 'gcov' | 'jacoco';
    files: CovFile[];
    /** The same file name appeared twice and the counts were added (lcov of several runs). */
    merged: boolean;
}

const MAX_FILES = 20000;
const MAX_LINES_PER_FILE = 200_000;

const emptyFile = (name: string): CovFile => ({
    name, lines: [], functions: [], linesFound: 0, linesHit: 0, functionsFound: 0, functionsHit: 0, branchesFound: 0, branchesHit: 0,
});

/** The head of an lcov file: `TN:` or `SF:` begins its first line. Used for `.info`, an extension many tools share. */
export function sniffLcov(head: Uint8Array): boolean {
    const text = new TextDecoder().decode(head.subarray(0, 4096));
    const first = text.replace(/^\uFEFF/, '').split(/\r?\n/).find(l => l.trim() !== '');
    return first !== undefined && /^(TN|SF):/.test(first);
}

function parseLcov(text: string): Coverage {
    const files: CovFile[] = [];
    const byName = new Map<string, CovFile>();
    let merged = false;
    let cur = null as CovFile | null;
    let curLines = null as Map<number, number> | null;
    let funcLine = new Map<string, number>();
    let funcCount = new Map<string, number>();
    let lf = -1; let lh = -1; let fnf = -1; let fnh = -1; let brf = -1; let brh = -1;
    let brFound = 0; let brHit = 0;
    const close = () => {
        if (!cur || !curLines) return;
        const lines = [...curLines.entries()].sort((a, b) => a[0] - b[0]);
        cur.lines = lines.map(([n, count]) => ({ n, count }));
        cur.linesFound = lf >= 0 ? lf : lines.length;
        cur.linesHit = lh >= 0 ? lh : lines.filter(l => l[1] > 0).length;
        cur.functions = [...funcLine.entries()].map(([name, line]) => ({ name, line, count: funcCount.get(name) ?? 0 }));
        cur.functionsFound = fnf >= 0 ? fnf : cur.functions.length;
        cur.functionsHit = fnh >= 0 ? fnh : cur.functions.filter(f => f.count > 0).length;
        cur.branchesFound = brf >= 0 ? brf : brFound;
        cur.branchesHit = brh >= 0 ? brh : brHit;
        cur = null;
    };
    const open = (name: string) => {
        const existing = byName.get(name);
        if (existing) merged = true;
        cur = emptyFile(name);
        curLines = new Map(); funcLine = new Map(); funcCount = new Map();
        lf = lh = fnf = fnh = brf = brh = -1; brFound = brHit = 0;
    };
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        const colon = line.indexOf(':');
        const key = colon < 0 ? line : line.slice(0, colon);
        const val = colon < 0 ? '' : line.slice(colon + 1);
        if (key === 'SF') {
            close();
            if (files.length >= MAX_FILES) break;
            open(val);
        } else if (!cur || !curLines) {
            continue;
        } else if (key === 'DA') {
            const [n, c] = val.split(',');
            const ln = Number(n); const ct = Number(c);
            if (Number.isFinite(ln) && Number.isFinite(ct) && curLines.size < MAX_LINES_PER_FILE) curLines.set(ln, (curLines.get(ln) ?? 0) + ct);
        } else if (key === 'FN') {
            const i = val.indexOf(',');
            // `FN:start[,end],name`: the name is whatever follows the last comma of the numbers.
            const parts = val.split(',');
            const name = parts.length >= 3 && /^\d+$/.test(parts[1]) ? parts.slice(2).join(',') : val.slice(i + 1);
            funcLine.set(name, Number(parts[0]) || 0);
        } else if (key === 'FNDA') {
            const i = val.indexOf(',');
            const name = val.slice(i + 1);
            funcCount.set(name, (funcCount.get(name) ?? 0) + (Number(val.slice(0, i)) || 0));
        } else if (key === 'BRDA') {
            const taken = val.split(',')[3];
            brFound++;
            if (taken !== undefined && taken !== '-' && Number(taken) > 0) brHit++;
        } else if (key === 'LF') lf = Number(val);
        else if (key === 'LH') lh = Number(val);
        else if (key === 'FNF') fnf = Number(val);
        else if (key === 'FNH') fnh = Number(val);
        else if (key === 'BRF') brf = Number(val);
        else if (key === 'BRH') brh = Number(val);
        else if (key === 'end_of_record') {
            const done = cur;
            close();
            const existing = byName.get(done.name);
            if (existing) {
                // Two records of one file: add the counts, line by line.
                const lines = new Map<number, number>(existing.lines.map(l => [l.n, l.count]));
                for (const l of done.lines) lines.set(l.n, (lines.get(l.n) ?? 0) + l.count);
                existing.lines = [...lines.entries()].sort((a, b) => a[0] - b[0]).map(([n, count]) => ({ n, count }));
                existing.linesFound = existing.lines.length;
                existing.linesHit = existing.lines.filter(l => l.count > 0).length;
                existing.functionsFound = Math.max(existing.functionsFound, done.functionsFound);
                existing.functionsHit = Math.max(existing.functionsHit, done.functionsHit);
                existing.branchesFound = Math.max(existing.branchesFound, done.branchesFound);
                existing.branchesHit = Math.max(existing.branchesHit, done.branchesHit);
            } else {
                byName.set(done.name, done);
                files.push(done);
            }
        }
    }
    close();
    if (files.length === 0) throw new FormatError('notCoverage');
    return { format: 'lcov', files, merged };
}

/**
 * gcov's text output: one source file per `.gcov`, each line `count: lineno:source`.
 * `-` is a line without code, `#####` / `=====` one that never ran.
 */
function parseGcov(text: string): Coverage {
    let name = '';
    const file = emptyFile('');
    const funcs = new Map<string, CovFunction>();
    let lastLine = 0;
    let found = 0;
    for (const raw of text.split(/\r?\n/)) {
        const m = /^\s*([^:]+):\s*(\d+):(.*)$/.exec(raw);
        if (m) {
            const n = Number(m[2]);
            const c = m[1].trim();
            if (n === 0) {
                const meta = /^(\w+):(.*)$/.exec(m[3]);
                if (meta && meta[1] === 'Source') name = meta[2];
                continue;
            }
            lastLine = n;
            let count: number;
            if (c === '-') count = -1;
            else if (c.startsWith('#') || c.startsWith('=')) count = 0;
            else count = Number(c.replace(/\*$/, ''));
            if (!Number.isFinite(count)) continue;
            if (file.lines.length < MAX_LINES_PER_FILE) file.lines.push({ n, count, text: m[3] });
            if (count >= 0) { found++; if (count > 0) file.linesHit++; }
            continue;
        }
        const fm = /^function (\S+) called (\d+) returned (\d+)% blocks executed (\d+)%/.exec(raw);
        if (fm) funcs.set(fm[1], { name: fm[1], line: lastLine + 1, count: Number(fm[2]) });
        const bm = /^branch\s+\d+ (taken (\d+)|never executed)/.exec(raw);
        if (bm) { file.branchesFound++; if (bm[2] && Number(bm[2]) > 0) file.branchesHit++; }
    }
    if (file.lines.length === 0) throw new FormatError('notCoverage');
    file.name = name || 'source';
    file.linesFound = found;
    file.functions = [...funcs.values()];
    file.functionsFound = file.functions.length;
    file.functionsHit = file.functions.filter(f => f.count > 0).length;
    return { format: 'gcov', files: [file], merged: false };
}

function parseJacoco(text: string): Coverage {
    const root = parseXml(text);
    if (root.name !== 'report') throw new FormatError('notCoverage');
    const files: CovFile[] = [];
    for (const pkg of kids(root, 'package')) {
        const pkgName = (pkg.attrs.name ?? '').replace(/\./g, '/');
        for (const sf of kids(pkg, 'sourcefile')) {
            const f = emptyFile(pkgName ? `${pkgName}/${sf.attrs.name ?? ''}` : (sf.attrs.name ?? ''));
            for (const l of kids(sf, 'line')) {
                const nr = Number(l.attrs.nr);
                const ci = Number(l.attrs.ci ?? 0);
                const cb = Number(l.attrs.cb ?? 0);
                const mb = Number(l.attrs.mb ?? 0);
                if (!Number.isFinite(nr)) continue;
                f.lines.push({ n: nr, count: ci > 0 ? ci : 0, branches: cb + mb > 0 ? [mb, cb] : undefined });
                // A line counts as hit when any of its instructions ran, JaCoCo's own rule for partial lines.
                f.linesFound++;
                if (ci > 0) f.linesHit++;
            }
            for (const c of kids(sf, 'counter')) {
                const missed = Number(c.attrs.missed ?? 0); const covered = Number(c.attrs.covered ?? 0);
                if (c.attrs.type === 'LINE') { f.linesFound = missed + covered; f.linesHit = covered; }
                else if (c.attrs.type === 'METHOD') { f.functionsFound = missed + covered; f.functionsHit = covered; }
                else if (c.attrs.type === 'BRANCH') { f.branchesFound = missed + covered; f.branchesHit = covered; }
            }
            files.push(f);
        }
    }
    // Methods by name come from the class elements of the package.
    for (const pkg of kids(root, 'package')) {
        for (const cls of kids(pkg, 'class')) {
            const sfName = cls.attrs.sourcefilename;
            const pkgName = (pkg.attrs.name ?? '').replace(/\./g, '/');
            const target = files.find(f => f.name === (pkgName ? `${pkgName}/${sfName}` : sfName));
            if (!target) continue;
            for (const m of kids(cls, 'method')) {
                const counter = kids(m, 'counter').find(c => c.attrs.type === 'METHOD');
                target.functions.push({
                    name: `${(cls.attrs.name ?? '').split('/').pop()}.${m.attrs.name}`,
                    line: Number(m.attrs.line) || 0,
                    count: counter && Number(counter.attrs.covered) > 0 ? 1 : 0,
                });
            }
        }
    }
    if (files.length === 0) {
        // A report whose packages carry no sourcefile elements: show the packages.
        for (const pkg of descendants(root, 'package')) {
            const f = emptyFile(pkg.attrs.name ?? '');
            const c = kid(pkg, 'counter');
            if (c) { f.linesFound = Number(c.attrs.missed) + Number(c.attrs.covered); f.linesHit = Number(c.attrs.covered); }
            files.push(f);
        }
    }
    if (files.length === 0) throw new FormatError('notCoverage');
    return { format: 'jacoco', files, merged: false };
}

/** Pick the reader by what the file is: JaCoCo starts with `<`, gcov has a `Source:` line, the rest is lcov. */
export function parseCoverage(bytes: Uint8Array): Coverage {
    const text = decodeUtf8(bytes);
    const trimmed = text.trimStart();
    if (trimmed.startsWith('<')) return parseJacoco(text);
    if (/^\s*-:\s*0:Source:/m.test(text.slice(0, 4096))) return parseGcov(text);
    return parseLcov(text);
}

export const rate = (hit: number, found: number): number => (found > 0 ? hit / found : -1);
