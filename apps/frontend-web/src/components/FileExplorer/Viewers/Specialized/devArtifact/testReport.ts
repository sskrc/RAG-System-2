import { FormatError, decodeText } from './model';
import { descendants, kid, kids, parseXml, type XNode } from './miniXml';

// Test results: JUnit XML, Visual Studio TRX and TAP, as one tree of suites and
// cases. A case has a status and, when it did not pass, the message and the
// stack the runner wrote.

export type CaseStatus = 'pass' | 'fail' | 'error' | 'skip';

export interface TestCase {
    name: string;
    className: string;
    /** Seconds; -1 when the file has none. */
    time: number;
    status: CaseStatus;
    message: string;
    detail: string;
}

export interface TestSuite {
    name: string;
    suites: TestSuite[];
    cases: TestCase[];
    /** Counts over this suite and everything under it. */
    counts: Counts;
    time: number;
}

export interface Counts { total: number; pass: number; fail: number; error: number; skip: number }

export interface TestReport {
    format: 'junit' | 'trx' | 'tap';
    root: TestSuite;
    counts: Counts;
    time: number;
    /** Facts from the file's own header: [key under `preview.devArtifact.sum`, value]. */
    summary: Array<[string, string]>;
}

const MAX_CASES = 200_000;

const zero = (): Counts => ({ total: 0, pass: 0, fail: 0, error: 0, skip: 0 });

const seconds = (s: string | undefined): number => {
    if (!s) return -1;
    // TRX durations are `hh:mm:ss.fffffff`, JUnit's are plain seconds.
    const m = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(s.trim());
    if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    const v = Number(s);
    return Number.isFinite(v) ? v : -1;
};

const makeSuite = (name: string): TestSuite => ({ name, suites: [], cases: [], counts: zero(), time: 0 });

/** Fill `counts` and `time` bottom-up, without recursion. */
function tally(root: TestSuite): void {
    const order: TestSuite[] = [];
    const stack = [root];
    while (stack.length) {
        const s = stack.pop()!;
        order.push(s);
        for (const k of s.suites) stack.push(k);
    }
    for (let i = order.length - 1; i >= 0; i--) {
        const s = order[i];
        const c = zero();
        let time = 0;
        for (const tc of s.cases) {
            c.total++;
            c[tc.status]++;
            if (tc.time > 0) time += tc.time;
        }
        for (const k of s.suites) {
            c.total += k.counts.total; c.pass += k.counts.pass; c.fail += k.counts.fail; c.error += k.counts.error; c.skip += k.counts.skip;
            time += k.time;
        }
        s.counts = c;
        s.time = time;
    }
}

function finishReport(format: TestReport['format'], root: TestSuite, summary: Array<[string, string]>): TestReport {
    tally(root);
    if (root.counts.total === 0) throw new FormatError('noTests');
    return { format, root, counts: root.counts, time: root.time, summary };
}

// ───────────────────────── JUnit ─────────────────────────

function junitCase(node: XNode): TestCase {
    let status: CaseStatus = 'pass';
    let message = '';
    let detail = '';
    const failure = kid(node, 'failure');
    const error = kid(node, 'error');
    const skipped = kid(node, 'skipped');
    const problem = failure ?? error;
    if (problem) {
        status = failure ? 'fail' : 'error';
        message = problem.attrs.message ?? '';
        detail = problem.text.trim();
        if (!message && detail) message = detail.split('\n')[0];
    } else if (skipped) {
        status = 'skip';
        message = skipped.attrs.message ?? skipped.text.trim();
    }
    // The standard output of a failing case is what explains it most often.
    const out = kid(node, 'system-out')?.text.trim();
    const err = kid(node, 'system-err')?.text.trim();
    if (status !== 'pass' && (out || err)) detail = [detail, out && `--- stdout ---\n${out}`, err && `--- stderr ---\n${err}`].filter(Boolean).join('\n\n');
    return { name: node.attrs.name ?? '', className: node.attrs.classname ?? '', time: seconds(node.attrs.time), status, message, detail };
}

function junitSuite(node: XNode, budget: { left: number }): TestSuite {
    const suite = makeSuite(node.attrs.name ?? '');
    const stack: Array<[XNode, TestSuite]> = [[node, suite]];
    while (stack.length) {
        const [n, s] = stack.pop()!;
        for (const c of n.children) {
            if (c.name === 'testcase') {
                if (--budget.left < 0) throw new FormatError('tooBig');
                s.cases.push(junitCase(c));
            } else if (c.name === 'testsuite') {
                const child = makeSuite(c.attrs.name ?? '');
                s.suites.push(child);
                stack.push([c, child]);
            }
        }
    }
    return suite;
}

function parseJunit(text: string): TestReport {
    const doc = parseXml(text);
    if (doc.name !== 'testsuites' && doc.name !== 'testsuite') throw new FormatError('notTests');
    const budget = { left: MAX_CASES };
    const root = makeSuite(doc.attrs.name ?? '');
    if (doc.name === 'testsuite') root.suites.push(junitSuite(doc, budget));
    else for (const s of kids(doc, 'testsuite')) root.suites.push(junitSuite(s, budget));
    const summary: Array<[string, string]> = [];
    const stamp = doc.name === 'testsuite' ? doc.attrs.timestamp : kid(doc, 'testsuite')?.attrs.timestamp;
    if (stamp) summary.push(['timestamp', stamp]);
    const host = doc.name === 'testsuite' ? doc.attrs.hostname : kid(doc, 'testsuite')?.attrs.hostname;
    if (host) summary.push(['host', host]);
    return finishReport('junit', root, summary);
}

// ───────────────────────── TRX ─────────────────────────

function parseTrx(text: string): TestReport {
    const doc = parseXml(text);
    if (doc.name !== 'TestRun') throw new FormatError('notTests');
    // testId → class name from the definitions, so results group by class.
    const classOf = new Map<string, string>();
    for (const def of descendants(doc, 'UnitTest')) {
        const method = kid(def, 'TestMethod');
        const id = def.attrs.id;
        if (id && method?.attrs.className) classOf.set(id, method.attrs.className.split(',')[0]);
    }
    const root = makeSuite(doc.attrs.name ?? '');
    const byClass = new Map<string, TestSuite>();
    const results = kid(doc, 'Results');
    let count = 0;
    for (const r of kids(results, 'UnitTestResult')) {
        if (++count > MAX_CASES) throw new FormatError('tooBig');
        const outcome = (r.attrs.outcome ?? '').toLowerCase();
        const status: CaseStatus = outcome === 'passed' ? 'pass'
            : outcome === 'failed' ? 'fail'
            : outcome === 'error' || outcome === 'timeout' || outcome === 'aborted' ? 'error'
            : outcome === 'passedbutrunaborted' ? 'pass'
            : 'skip';
        const info = kid(kid(r, 'Output'), 'ErrorInfo');
        const message = kidText(info, 'Message');
        const stack = kidText(info, 'StackTrace');
        const std = kid(kid(r, 'Output'), 'StdOut')?.text.trim();
        const className = classOf.get(r.attrs.testId ?? '') ?? '';
        let suite = byClass.get(className);
        if (!suite) { suite = makeSuite(className || '(no class)'); byClass.set(className, suite); root.suites.push(suite); }
        suite.cases.push({
            name: r.attrs.testName ?? '',
            className,
            time: seconds(r.attrs.duration),
            status,
            message,
            detail: [message, stack, status !== 'pass' && std ? `--- stdout ---\n${std}` : ''].filter(Boolean).join('\n\n'),
        });
    }
    const summary: Array<[string, string]> = [];
    const times = kid(doc, 'Times');
    if (times?.attrs.start) summary.push(['timestamp', times.attrs.start]);
    const run = kid(doc, 'TestSettings')?.attrs.name;
    if (run) summary.push(['settings', run]);
    return finishReport('trx', root, summary);
}

const kidText = (node: XNode | undefined, name: string): string => kid(node, name)?.text.trim() ?? '';

// ───────────────────────── TAP ─────────────────────────

/** TAP's mark: a version line, a plan (`1..N`), or a first test line. `.tap` is shared with other data, so the head decides. */
export function sniffTap(head: Uint8Array): boolean {
    const text = new TextDecoder().decode(head.subarray(0, 4096));
    for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        return /^TAP version \d+/i.test(line) || /^1\.\.\d+/.test(line) || /^(not )?ok\b/.test(line);
    }
    return false;
}

function parseTap(text: string): TestReport {
    const root = makeSuite('');
    const suite = makeSuite('');
    root.suites.push(suite);
    let last: TestCase | null = null;
    let yaml = false;
    let version = '';
    let plan = '';
    let bailOut = '';
    let nextNumber = 1;
    for (const raw of text.split(/\r?\n/)) {
        if (yaml) {
            if (/^\s*\.\.\.\s*$/.test(raw)) { yaml = false; continue; }
            if (last) {
                last.detail += `${last.detail ? '\n' : ''}${raw.replace(/^ {2}/, '')}`;
                const m = /^\s*message:\s*['"]?(.*?)['"]?\s*$/.exec(raw);
                if (m && !last.message) last.message = m[1];
            }
            continue;
        }
        const v = /^TAP version (\d+)/i.exec(raw);
        if (v) { version = v[1]; continue; }
        const p = /^1\.\.(\d+)(?:\s*#\s*(.*))?$/.exec(raw);
        if (p) { plan = p[1]; if (p[2] && /skip/i.test(p[2])) bailOut = p[2]; continue; }
        const b = /^Bail out!\s*(.*)$/i.exec(raw);
        if (b) { bailOut = b[1] || 'Bail out!'; continue; }
        const t = /^(not )?ok\b\s*(\d+)?\s*(?:-\s*)?(.*)$/.exec(raw);
        if (t) {
            if (++nextNumber > MAX_CASES) throw new FormatError('tooBig');
            let desc = t[3];
            let directive = '';
            const d = /\s+#\s*(TODO|SKIP)\b\s*(.*)$/i.exec(desc);
            if (d) { directive = d[1].toUpperCase(); desc = desc.slice(0, d.index); }
            const failed = !!t[1];
            const status: CaseStatus = directive === 'SKIP' ? 'skip' : failed && directive !== 'TODO' ? 'fail' : 'pass';
            last = {
                name: desc.trim() || `test ${t[2] ?? ''}`.trim(),
                className: '',
                time: -1,
                status,
                message: directive && d ? `${directive} ${d[2]}`.trim() : '',
                detail: '',
            };
            suite.cases.push(last);
            continue;
        }
        if (/^\s*---\s*$/.test(raw)) { yaml = true; continue; }
        const diag = /^\s*#\s?(.*)$/.exec(raw);
        if (diag && last) { last.detail += `${last.detail ? '\n' : ''}${diag[1]}`; continue; }
        // An indented line belongs to the subtest of the case before it.
        if (/^\s+\S/.test(raw) && last) last.detail += `${last.detail ? '\n' : ''}${raw.trim()}`;
    }
    const summary: Array<[string, string]> = [];
    if (version) summary.push(['tapVersion', version]);
    if (plan) summary.push(['plan', `1..${plan}`]);
    if (bailOut) summary.push(['bailOut', bailOut]);
    return finishReport('tap', root, summary);
}

export function parseTestReport(bytes: Uint8Array, filename: string): TestReport {
    const text = decodeText(bytes);
    const name = filename.toLowerCase();
    if (name.endsWith('.tap')) return parseTap(text);
    const trimmed = text.trimStart();
    if (trimmed.startsWith('<')) {
        // The root decides between JUnit and TRX: read only far enough to see it.
        const head = trimmed.slice(0, 2000);
        return /<TestRun[\s>]/.test(head) ? parseTrx(text) : parseJunit(text);
    }
    if (sniffTap(bytes)) return parseTap(text);
    throw new FormatError('notTests');
}
