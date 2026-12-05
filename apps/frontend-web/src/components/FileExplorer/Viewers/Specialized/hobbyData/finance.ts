import { gunzipSync } from 'fflate';
import { at, descendants, kid, kids, parseXml, txt, type XNode } from './xml';
import { decodeText, splitLines } from './text';

// Accounting and bank files: OFX / QFX (SGML or XML), QIF, MT940, camt.053 (XML),
// Beancount, and GnuCash (gzip XML). All become accounts with transactions
// (date, amount, counterparty, memo) and an optional known balance.

export interface Txn {
    /** ISO date, `YYYY-MM-DD`. */
    date: string;
    amount: number;
    payee: string;
    memo: string;
    ref: string;
    category: string;
}

export interface FinAccount {
    id: string;
    name: string;
    currency: string;
    kind: string;
    txns: Txn[];
    /** The balance before the first transaction, when the file says (or implies) it. */
    base: number | null;
}

export interface FinanceData {
    format: string;
    accounts: FinAccount[];
}

const pad2 = (n: number | string) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number) => `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}`;
const year2 = (yy: number) => (yy < 70 ? 2000 + yy : 1900 + yy);

const newAccount = (id: string, name = id, currency = '', kind = ''): FinAccount => ({ id, name, currency, kind, txns: [], base: null });

const amountOf = (s: string): number => {
    const t = s.trim().replace(/\s/g, '');
    // `1.234,56` and `12,50` write the decimals with a comma; `1,234.56` and `1,234` do not.
    if (/,\d{1,2}$/.test(t) && !/\.\d{1,2}$/.test(t)) return Number(t.replace(/\./g, '').replace(',', '.'));
    return Number(t.replace(/,/g, ''));
};

export function sumOf(a: FinAccount): number {
    return a.txns.reduce((s, t) => s + t.amount, 0);
}

export interface BalancePoint {
    date: string;
    balance: number;
}

/** End-of-day balance after each transaction date, in date order. */
export function balanceSeries(a: FinAccount): BalancePoint[] {
    const sorted = [...a.txns].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
    let bal = a.base ?? 0;
    const out: BalancePoint[] = [];
    for (const t of sorted) {
        bal += t.amount;
        const last = out[out.length - 1];
        if (last && last.date === t.date) last.balance = bal;
        else out.push({ date: t.date, balance: bal });
    }
    return out;
}

export interface MonthTotal {
    month: string;
    income: number;
    expense: number;
}

export function monthlyTotals(a: FinAccount): MonthTotal[] {
    const map = new Map<string, MonthTotal>();
    for (const t of a.txns) {
        const month = t.date.slice(0, 7);
        let m = map.get(month);
        if (!m) { m = { month, income: 0, expense: 0 }; map.set(month, m); }
        if (t.amount >= 0) m.income += t.amount;
        else m.expense += -t.amount;
    }
    return [...map.values()].sort((x, y) => (x.month < y.month ? -1 : 1));
}

// ---- OFX / QFX -----------------------------------------------------------------

interface OfxNode {
    name: string;
    value: string;
    children: OfxNode[];
}

const OFX_CONTAINER = /^(OFX|SONRS|STATUS|[A-Z]*MSGSRS?V\d|[A-Z]*TRNRS|[A-Z]*STMTRS|[A-Z]*ACCTFROM|[A-Z]*ACCTTO|[A-Z]*TRANLIST|STMTTRN|LEDGERBAL|AVAILBAL|INVBANKTRAN|PAYEE|CURRENCY|ORIGCURRENCY|INVPOSLIST|INVTRAN|BANKTRANLIST|SECLIST|[A-Z]*INFO)$/;

function parseOfxTree(text: string): OfxNode {
    const start = text.search(/<OFX[\s>]/i);
    const body = start >= 0 ? text.slice(start) : text;
    const root: OfxNode = { name: '', value: '', children: [] };
    const stack: OfxNode[] = [root];
    const re = /<(\/?)([A-Za-z0-9_.]+)\s*>([^<]*)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(body))) {
        const name = m[2].toUpperCase();
        if (m[1] === '/') {
            for (let i = stack.length - 1; i > 0; i--) {
                if (stack[i].name === name) { stack.length = i; break; }
            }
            continue;
        }
        const value = m[3].trim();
        const node: OfxNode = { name, value, children: [] };
        const top = stack[stack.length - 1];
        if (value !== '') top.children.push(node);
        else if (OFX_CONTAINER.test(name)) { top.children.push(node); stack.push(node); }
    }
    return root;
}

const ofxFind = (n: OfxNode, name: string): OfxNode | undefined => {
    for (const c of n.children) {
        if (c.name === name) return c;
        const deep = ofxFind(c, name);
        if (deep) return deep;
    }
    return undefined;
};
const ofxAll = (n: OfxNode, name: string, out: OfxNode[] = []): OfxNode[] => {
    for (const c of n.children) {
        if (c.name === name) out.push(c);
        else ofxAll(c, name, out);
    }
    return out;
};
const ofxVal = (n: OfxNode, name: string): string => ofxFind(n, name)?.value ?? '';

const ofxDate = (s: string): string => {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(s.trim());
    return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
};

function parseOfx(text: string): FinanceData {
    const root = parseOfxTree(text);
    const accounts: FinAccount[] = [];
    for (const st of ofxAll(root, 'STMTRS').concat(ofxAll(root, 'CCSTMTRS'), ofxAll(root, 'INVSTMTRS'))) {
        const from = st.children.find(c => /ACCTFROM$/.test(c.name));
        const acct = newAccount(
            from ? ofxVal(from, 'ACCTID') || `acct${accounts.length + 1}` : `acct${accounts.length + 1}`,
            '', ofxVal(st, 'CURDEF') || ofxVal(st, 'DEFAULTCURRENCY'), from ? ofxVal(from, 'ACCTTYPE') || from.name.replace('ACCTFROM', '') : '',
        );
        const bank = from ? ofxVal(from, 'BANKID') : '';
        acct.name = [bank, acct.id].filter(Boolean).join(' / ');
        for (const t of ofxAll(st, 'STMTTRN')) {
            const date = ofxDate(ofxVal(t, 'DTPOSTED'));
            const amount = amountOf(ofxVal(t, 'TRNAMT'));
            if (!date || !Number.isFinite(amount)) continue;
            const payeeNode = ofxFind(t, 'PAYEE');
            acct.txns.push({
                date, amount,
                payee: ofxVal(t, 'NAME') || (payeeNode ? ofxVal(payeeNode, 'NAME') : ''),
                memo: ofxVal(t, 'MEMO'),
                ref: ofxVal(t, 'CHECKNUM') || ofxVal(t, 'FITID'),
                category: ofxVal(t, 'TRNTYPE'),
            });
        }
        const led = ofxFind(st, 'LEDGERBAL');
        if (led) {
            const closing = amountOf(ofxVal(led, 'BALAMT'));
            if (Number.isFinite(closing)) acct.base = closing - sumOf(acct);
        }
        accounts.push(acct);
    }
    if (accounts.length === 0) throw new Error('empty');
    return { format: 'OFX', accounts };
}

// ---- QIF -------------------------------------------------------------------------

function qifDate(raw: string): string {
    const s = raw.replace(/\s/g, '');
    let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(s);
    if (m) return iso(Number(m[1]), Number(m[2]), Number(m[3]));
    m = /^(\d{1,2})([/.])(\d{1,2})(['/.-])(\d{2,4})/.exec(s);
    if (!m) return '';
    let a = Number(m[1]);
    let b = Number(m[3]);
    const yr = Number(m[5]);
    const y = m[5].length === 4 ? yr : m[4] === "'" ? 2000 + yr : year2(yr);
    if (m[2] === '.' || a > 12) [a, b] = [b, a];
    return iso(y, a, b);
}

function parseQif(text: string): FinanceData {
    const accounts: FinAccount[] = [];
    let current: FinAccount | null = null;
    let mode: 'account' | 'type' = 'type';
    let rec: Record<string, string[]> = {};
    let label = 'QIF';
    const endRecord = () => {
        if (mode === 'account') {
            const name = rec.N?.[0];
            if (name) {
                current = accounts.find(a => a.name === name) ?? null;
                if (!current) { current = newAccount(name, name, '', rec.T?.[0] ?? ''); accounts.push(current); }
            }
        } else if (rec.T?.[0] !== undefined) {
            if (!current) { current = newAccount(label, label, '', label); accounts.push(current); }
            const amount = amountOf(rec.T[0]);
            const date = qifDate(rec.D?.[0] ?? '');
            if (Number.isFinite(amount) && date) {
                current.txns.push({
                    date, amount, payee: rec.P?.[0] ?? '', memo: rec.M?.[0] ?? '', ref: rec.N?.[0] ?? '', category: rec.L?.[0] ?? '',
                });
            }
        }
        rec = {};
    };
    for (const raw of splitLines(text)) {
        const line = raw.trimEnd();
        if (line === '') continue;
        if (line[0] === '!') {
            if (Object.keys(rec).length) endRecord();
            const kind = line.slice(1).toLowerCase();
            if (kind.startsWith('account')) mode = 'account';
            else if (kind.startsWith('type')) { mode = 'type'; label = line.slice(6).trim() || 'QIF'; }
            continue;
        }
        if (line === '^') { endRecord(); continue; }
        (rec[line[0]] ??= []).push(line.slice(1));
    }
    if (Object.keys(rec).length) endRecord();
    const withTxns = accounts.filter(a => a.txns.length);
    if (withTxns.length === 0) throw new Error('empty');
    return { format: 'QIF', accounts: withTxns };
}

// ---- MT940 -------------------------------------------------------------------------

function mtDate(yymmdd: string): string {
    const m = /^(\d{2})(\d{2})(\d{2})$/.exec(yymmdd);
    return m ? iso(year2(Number(m[1])), Number(m[2]), Number(m[3])) : '';
}

function mtInfo(info: string): { payee: string; memo: string } {
    const flat = info.replace(/\r?\n/g, '');
    if (/\?\d\d/.test(flat)) {
        const parts = new Map<string, string>();
        for (const m of flat.matchAll(/\?(\d\d)([^?]*)/g)) parts.set(m[1], (parts.get(m[1]) ?? '') + m[2]);
        const memo = ['20', '21', '22', '23', '24', '25', '26', '27', '28', '29'].map(k => parts.get(k) ?? '').join('').trim();
        const payee = `${parts.get('32') ?? ''}${parts.get('33') ?? ''}`.trim();
        return { payee, memo };
    }
    return { payee: '', memo: info.replace(/\r?\n/g, ' ').trim() };
}

function parseMt940(text: string): FinanceData {
    const tags: Array<[string, string]> = [];
    for (const line of splitLines(text)) {
        const m = /^:(\d{2}[A-Z]?):(.*)$/.exec(line);
        if (m) tags.push([m[1], m[2]]);
        else if (tags.length && line !== '-' && !line.startsWith('{') && !line.startsWith('}') && line.trim() !== '') tags[tags.length - 1][1] += `\n${line}`;
    }
    const accounts = new Map<string, FinAccount>();
    let acct: FinAccount | null = null;
    let cur: Txn | null = null;
    let newStatement = false;
    for (const [tag, value] of tags) {
        if (tag === '20') { newStatement = true; continue; }
        if (tag === '25') {
            const id = value.trim();
            acct = accounts.get(id) ?? newAccount(id);
            accounts.set(id, acct);
            continue;
        }
        if (!acct) { acct = newAccount('MT940'); accounts.set('MT940', acct); }
        if (tag === '60F' || tag === '60M') {
            const m = /^([CD])(\d{6})([A-Z]{3})([\d,]+)/.exec(value.trim());
            if (m) {
                acct.currency = acct.currency || m[3];
                if (newStatement && acct.base === null && acct.txns.length === 0) {
                    const v = amountOf(m[4]);
                    acct.base = m[1] === 'D' ? -v : v;
                }
            }
            newStatement = false;
        } else if (tag === '61') {
            const m = /^(\d{6})(\d{4})?(R?[CD])([A-Z])?(\d+(?:,\d*)?)(?:[A-Z][A-Z0-9]{3})?([\s\S]*)$/.exec(value);
            if (!m) continue;
            const mark = m[3];
            const sign = mark === 'C' || mark === 'RD' ? 1 : -1;
            const valueDate = mtDate(m[1]);
            const date = m[2] ? `${valueDate.slice(0, 4)}-${m[2].slice(0, 2)}-${m[2].slice(2)}` : valueDate;
            const refs = m[6].split('//')[0].split('\n')[0].trim();
            cur = { date, amount: sign * amountOf(m[5]), payee: '', memo: '', ref: refs, category: '' };
            acct.txns.push(cur);
        } else if (tag === '86' && cur) {
            const { payee, memo } = mtInfo(value);
            cur.payee = payee;
            cur.memo = memo;
        }
    }
    const list = [...accounts.values()].filter(a => a.txns.length);
    if (list.length === 0) throw new Error('empty');
    return { format: 'MT940', accounts: list };
}

// ---- camt.053 -------------------------------------------------------------------------

function parseCamt(text: string): FinanceData {
    const root = parseXml(text);
    const accounts: FinAccount[] = [];
    for (const stmt of descendants(root, 'Stmt')) {
        const id = txt(stmt, 'Acct/Id/IBAN') || txt(stmt, 'Acct/Id/Othr/Id') || `acct${accounts.length + 1}`;
        const acct = newAccount(id, [id, txt(stmt, 'Acct/Nm')].filter(Boolean).join(' '), at(stmt, 'Acct/Ccy')?.text.trim() ?? '');
        const signed = (n: XNode | undefined) => {
            if (!n) return NaN;
            const v = amountOf(txt(n, 'Amt'));
            return txt(n, 'CdtDbtInd') === 'DBIT' ? -v : v;
        };
        for (const e of kids(stmt, 'Ntry')) {
            const date = (txt(e, 'BookgDt/Dt') || txt(e, 'BookgDt/DtTm') || txt(e, 'ValDt/Dt')).slice(0, 10);
            const amount = signed(e);
            if (!date || !Number.isFinite(amount)) continue;
            const debit = txt(e, 'CdtDbtInd') === 'DBIT';
            const details = descendants(e, 'TxDtls')[0];
            const party = details ? txt(details, `RltdPties/${debit ? 'Cdtr' : 'Dbtr'}/Nm`) || txt(details, `RltdPties/${debit ? 'Cdtr' : 'Dbtr'}/Pty/Nm`) : '';
            const memo = (details ? descendants(details, 'Ustrd').map(n => n.text.trim()).join(' ') : '') || txt(e, 'AddtlNtryInf');
            acct.txns.push({
                date, amount, payee: party, memo,
                ref: (details ? txt(details, 'Refs/EndToEndId') : '') || txt(e, 'AcctSvcrRef'),
                category: txt(e, 'BkTxCd/Prtry/Cd') || txt(e, 'BkTxCd/Domn/Cd'),
            });
        }
        const bals = kids(stmt, 'Bal');
        const opening = bals.find(b => txt(b, 'Tp/CdOrPrtry/Cd') === 'OPBD');
        const closing = bals.find(b => txt(b, 'Tp/CdOrPrtry/Cd') === 'CLBD');
        if (opening && Number.isFinite(signed(opening))) acct.base = signed(opening);
        else if (closing && Number.isFinite(signed(closing))) acct.base = signed(closing) - sumOf(acct);
        accounts.push(acct);
    }
    if (accounts.length === 0) throw new Error('empty');
    return { format: 'camt.053', accounts };
}

// ---- Beancount -------------------------------------------------------------------------

interface BcPosting {
    account: string;
    amount: number | null;
    currency: string;
}

const BC_ACCOUNT = '[A-Z][A-Za-z0-9-]*(?::[A-Z0-9][A-Za-z0-9-]*)+';
const BC_TXN = /^(\d{4}-\d{2}-\d{2})\s+(?:[*!]|txn)\s*(?:"((?:[^"\\]|\\.)*)")?\s*(?:"((?:[^"\\]|\\.)*)")?/;
const BC_POSTING = new RegExp(`^\\s+(?:[*!]\\s+)?(${BC_ACCOUNT})(?:\\s+(-?[\\d,]*\\.?\\d+)\\s+([A-Z][A-Z0-9'._-]{0,23}))?`);
const BC_BALANCE = new RegExp(`^(\\d{4}-\\d{2}-\\d{2})\\s+balance\\s+(${BC_ACCOUNT})\\s+(-?[\\d,]*\\.?\\d+)\\s+([A-Z][A-Z0-9'._-]{0,23})`);

function parseBeancount(text: string): FinanceData {
    const map = new Map<string, FinAccount>();
    const asserts = new Map<string, Array<{ date: string; amount: number }>>();
    const get = (name: string, cur: string) => {
        const key = `${name}|${cur}`;
        let a = map.get(key);
        if (!a) { a = newAccount(key, name, cur, name.split(':')[0]); map.set(key, a); }
        return a;
    };
    let date = '';
    let payee = '';
    let narration = '';
    let postings: BcPosting[] = [];
    const flush = () => {
        if (!date) return;
        const known = postings.filter(p => p.amount !== null);
        const missing = postings.filter(p => p.amount === null);
        if (missing.length === 1 && known.length > 0 && known.every(p => p.currency === known[0].currency)) {
            missing[0].amount = -known.reduce((s, p) => s + (p.amount ?? 0), 0);
            missing[0].currency = known[0].currency;
        }
        for (const p of postings) {
            if (p.amount === null) continue;
            const others = postings.filter(q => q !== p).map(q => q.account);
            get(p.account, p.currency).txns.push({ date, amount: p.amount, payee, memo: narration, ref: '', category: others.join(', ') });
        }
        date = ''; postings = [];
    };
    const unquote = (s: string | undefined) => (s ?? '').replace(/\\(.)/g, '$1');
    for (const line of splitLines(text)) {
        if (/^(?:\s*;|[#*])/.test(line) || line.trim() === '') continue;
        const t = BC_TXN.exec(line);
        if (t) {
            flush();
            date = t[1];
            if (t[3] !== undefined) { payee = unquote(t[2]); narration = unquote(t[3]); }
            else { payee = ''; narration = unquote(t[2]); }
            postings = [];
            continue;
        }
        if (date && /^\s+\S/.test(line)) {
            const p = BC_POSTING.exec(line);
            if (p) postings.push({ account: p[1], amount: p[2] === undefined ? null : Number(p[2].replace(/,/g, '')), currency: p[3] ?? '' });
            continue;
        }
        flush();
        const b = BC_BALANCE.exec(line);
        if (b) {
            const key = `${b[2]}|${b[4]}`;
            const arr = asserts.get(key) ?? [];
            arr.push({ date: b[1], amount: Number(b[3].replace(/,/g, '')) });
            asserts.set(key, arr);
        }
    }
    flush();
    for (const [key, list] of asserts) {
        const a = map.get(key);
        const first = list[0];
        if (a && first) {
            const before = a.txns.filter(t => t.date < first.date).reduce((s, t) => s + t.amount, 0);
            a.base = first.amount - before;
        }
    }
    const order = (n: string) => ['Assets', 'Liabilities', 'Income', 'Expenses', 'Equity'].indexOf(n.split(':')[0]);
    const list = [...map.values()].filter(a => a.txns.length).sort((x, y) => (order(x.name) - order(y.name)) || x.name.localeCompare(y.name));
    if (list.length === 0) throw new Error('empty');
    return { format: 'Beancount', accounts: list };
}

// ---- GnuCash (gzip XML) -------------------------------------------------------------------

const MAX_GNUCASH = 256 * 1024 * 1024;

function parseGnuCash(bytes: Uint8Array): FinanceData {
    const raw = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes;
    if (raw.length > MAX_GNUCASH) throw new Error('large');
    const root = parseXml(decodeText(raw));
    const book = descendants(root, 'book')[0];
    if (!book) throw new Error('format');
    const nodes = kids(book, 'account');
    const byGuid = new Map<string, { name: string; parent: string; type: string; currency: string }>();
    for (const a of nodes) {
        const guid = txt(a, 'id');
        byGuid.set(guid, { name: txt(a, 'name'), parent: txt(a, 'parent'), type: txt(a, 'type'), currency: txt(a, 'commodity/id') });
    }
    const fullName = (guid: string, depth = 0): string => {
        const a = byGuid.get(guid);
        if (!a || depth > 20) return '';
        const parent = a.parent && byGuid.get(a.parent)?.type !== 'ROOT' ? fullName(a.parent, depth + 1) : '';
        return parent ? `${parent}:${a.name}` : a.name;
    };
    const accounts = new Map<string, FinAccount>();
    const acct = (guid: string): FinAccount | null => {
        const info = byGuid.get(guid);
        if (!info || info.type === 'ROOT') return null;
        let a = accounts.get(guid);
        if (!a) { a = newAccount(guid, fullName(guid), info.currency, info.type); a.base = 0; accounts.set(guid, a); }
        return a;
    };
    for (const tr of kids(book, 'transaction')) {
        const date = (txt(tr, 'date-posted/date') || txt(tr, 'date-posted')).slice(0, 10);
        if (!date) continue;
        const description = txt(tr, 'description');
        const splits = kids(kid(tr, 'splits'), 'split');
        for (const s of splits) {
            const a = acct(txt(s, 'account'));
            if (!a) continue;
            const frac = /^(-?\d+)\/(\d+)$/.exec(txt(s, 'value'));
            const amount = frac && Number(frac[2]) !== 0 ? Number(frac[1]) / Number(frac[2]) : NaN;
            if (!Number.isFinite(amount) || amount === 0) continue;
            const others = splits.filter(o => o !== s).map(o => fullName(txt(o, 'account'))).filter(Boolean);
            a.txns.push({ date, amount, payee: description, memo: txt(s, 'memo'), ref: '', category: [...new Set(others)].join(', ') });
        }
    }
    const list = [...accounts.values()].filter(a => a.txns.length).sort((x, y) => x.name.localeCompare(y.name));
    if (list.length === 0) throw new Error('empty');
    return { format: 'GnuCash', accounts: list };
}

export function parseFinance(bytes: Uint8Array, filename: string): FinanceData {
    const lower = filename.toLowerCase();
    if (lower.endsWith('.gnucash') || lower.endsWith('.gnca')) return parseGnuCash(bytes);
    const text = decodeText(bytes, 'windows-1252');
    if (lower.endsWith('.ofx') || lower.endsWith('.qfx')) return parseOfx(text);
    if (lower.endsWith('.qif')) return parseQif(text);
    if (lower.endsWith('.mt940')) return parseMt940(text);
    if (lower.endsWith('.camt')) return parseCamt(text);
    if (lower.endsWith('.beancount')) return parseBeancount(text);
    if (/<OFX[\s>]/i.test(text.slice(0, 4000))) return parseOfx(text);
    if (/<Stmt>|BkToCstmrStmt/.test(text.slice(0, 4000))) return parseCamt(text);
    throw new Error('format');
}
