// Plain-text double-entry books in the Ledger / hledger journal format (.ledger .hledger): transactions
// (a date line, then indented postings), the directives around them, and what follows from them: the
// balance of every account and the income and expenses of each month. A posting without an amount takes
// whatever balances the transaction; `@` and `@@` prices count as the cost of the posting.

import { FormatError } from '../devArtifact/model';

export interface Amount { q: number; c: string }

export interface Posting {
    account: string;
    amount: Amount | null;
    /** The amount was left out and worked out from the rest of the transaction. */
    inferred: boolean;
    /** What the amount cost (`@` / `@@`), in another commodity. */
    cost: Amount | null;
}

export interface Transaction {
    line: number;
    date: string;
    status: '' | '*' | '!';
    code: string;
    description: string;
    postings: Posting[];
    /** The commodities do not balance. */
    unbalanced: boolean;
}

export interface Journal {
    transactions: Transaction[];
    accounts: Map<string, Map<string, number>>;
    declared: string[];
    commodities: string[];
    months: Array<{ month: string; income: number; expense: number }>;
    /** The commodity the monthly bars are in (the one the income and expense postings use most). */
    barCommodity: string;
    prices: number;
    raw: string;
}

const MAX_TRANSACTIONS = 200_000;
const DATE = /^(\d{4}|\d{1,2})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?(?:=\S+)?\s*([*!])?\s*(?:\(([^)]*)\))?\s*(.*)$/;
const INCOME = /^(income|revenues?|収入|収益)(:|$)/i;
const EXPENSE = /^(expenses?|費用|支出)(:|$)/i;

function toNumber(raw: string): number {
    let s = raw.replace(/[\s']/g, '');
    const comma = s.lastIndexOf(','), dot = s.lastIndexOf('.');
    if (comma >= 0 && dot >= 0) {
        s = comma > dot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    } else if (comma >= 0) {
        const parts = s.split(',');
        s = parts.length > 2 || (parts[1].length === 3 && parts[0].length <= 3 && parts[0] !== '0') ? s.replace(/,/g, '') : s.replace(',', '.');
    } else if ((s.match(/\./g) ?? []).length > 1) s = s.replace(/\./g, '');
    return Number(s);
}

function parseAmount(text: string): Amount | null {
    const s = text.trim();
    if (!s || s.startsWith('(')) return null;
    const m = /[-+]?\s*\d[\d.,' ]*\d|[-+]?\s*\d/.exec(s);
    if (!m) return null;
    const rest = (s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length)).trim();
    let negative = /^-/.test(m[0].trim()) || /^-/.test(rest) || /-\s*$/.test(rest);
    const commodity = rest.replace(/^[-+]\s*/, '').replace(/\s*[-+]$/, '').trim().replace(/^"(.*)"$/, '$1');
    if (/^[-+]/.test(rest) && /^-/.test(rest)) negative = true;
    const q = toNumber(m[0].replace(/^[-+]\s*/, ''));
    if (!Number.isFinite(q)) return null;
    return { q: negative ? -q : q, c: commodity };
}

/** Postings: the account, then (after two spaces or a tab) the amount, an optional price and assertion. */
function parsePosting(line: string): Posting | null {
    let t = line.trim();
    if (t === '' || t.startsWith(';') || t.startsWith('#')) return null;
    t = t.replace(/^[*!]\s+/, '');
    const sep = /\s{2,}|\t/.exec(t);
    const account = (sep ? t.slice(0, sep.index) : t).replace(/^[([](.*)[)\]]$/, '$1').trim();
    if (!account) return null;
    let expr = sep ? t.slice(sep.index + sep[0].length) : '';
    expr = expr.replace(/\s;.*$/, '').replace(/^;.*$/, '').split(/\s=/)[0];
    let amount: Amount | null = null;
    let cost: Amount | null = null;
    if (expr.trim()) {
        const total = /^(.*?)\s*@@\s*(.+)$/.exec(expr);
        const unit = /^(.*?)\s*@\s*(.+)$/.exec(expr);
        if (total) { amount = parseAmount(total[1]); const c = parseAmount(total[2]); if (c) cost = { q: Math.abs(c.q) * Math.sign(amount?.q ?? 1), c: c.c }; }
        else if (unit) { amount = parseAmount(unit[1]); const c = parseAmount(unit[2]); if (c && amount) cost = { q: c.q * amount.q, c: c.c }; }
        else amount = parseAmount(expr);
    }
    return { account, amount, inferred: false, cost };
}

const add = (map: Map<string, number>, c: string, q: number): void => { map.set(c, (map.get(c) ?? 0) + q); };

export function parseJournal(raw: string): Journal {
    const src = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const lines = src.split('\n');
    const transactions: Transaction[] = [];
    const declared: string[] = [];
    const commodities = new Set<string>();
    let year = '';
    let prices = 0;
    let cur: Transaction | null = null;
    const close = () => {
        if (!cur) return;
        const sums = new Map<string, number>();
        let blank: Posting | null = null;
        let blanks = 0;
        for (const p of cur.postings) {
            if (!p.amount) { blank = p; blanks++; continue; }
            const eff = p.cost ?? p.amount;
            add(sums, eff.c, eff.q);
        }
        const open = [...sums].filter(([, q]) => Math.abs(q) > 1e-9);
        if (blanks === 1 && blank && open.length >= 1) {
            // Each commodity balances on its own, so a posting left blank stands for one posting per commodity.
            blank.amount = { q: -open[0][1], c: open[0][0] };
            blank.inferred = true;
            const at = cur.postings.indexOf(blank);
            cur.postings.splice(at + 1, 0, ...open.slice(1).map(([c, q]): Posting => ({ account: blank!.account, amount: { q: -q, c }, inferred: true, cost: null })));
        } else if (blanks === 0 && open.length > 0 && !(open.length === 2 && cur.postings.some(p => p.cost))) cur.unbalanced = open.length > 0;
        transactions.push(cur);
        cur = null;
    };
    for (let i = 0; i < lines.length && transactions.length < MAX_TRANSACTIONS; i++) {
        const line = lines[i];
        if (/^\s/.test(line) && line.trim() !== '') {
            if (cur) { const p = parsePosting(line); if (p) cur.postings.push(p); }
            continue;
        }
        close();
        if (line.trim() === '' || /^[;#*%|]/.test(line)) continue;
        const dir = /^(account|commodity|P|Y|year|D|alias|include|apply|end|decimal-mark|payee|tag|~|=)\b\s*(.*)$/.exec(line);
        if (dir && !/^\d/.test(line)) {
            if (dir[1] === 'account') declared.push(dir[2].split(/\s{2,}|\t|;/)[0].trim());
            else if (dir[1] === 'commodity') { const c = parseAmount(dir[2]); if (c?.c) commodities.add(c.c); else if (dir[2].trim()) commodities.add(dir[2].trim().split(/\s/)[0]); }
            else if (dir[1] === 'Y' || dir[1] === 'year') year = dir[2].trim().slice(0, 4);
            else if (dir[1] === 'P') prices++;
            continue;
        }
        const m = DATE.exec(line);
        if (!m) continue;
        const long = m[3] !== undefined;
        const y = long ? m[1] : year || '????';
        const mo = long ? m[2] : m[1];
        const d = long ? m[3] : m[2];
        cur = {
            line: i + 1, date: `${y.padStart(4, '0')}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`,
            status: (m[4] as '*' | '!' | undefined) ?? '', code: m[5] ?? '', description: m[6].replace(/\s;.*$/, '').trim(), postings: [], unbalanced: false,
        };
    }
    close();
    if (transactions.length === 0 && declared.length === 0) throw new FormatError('noTransactions');

    const accounts = new Map<string, Map<string, number>>();
    const bar = new Map<string, number>();
    for (const t of transactions) {
        for (const p of t.postings) {
            if (!p.amount) continue;
            let a = accounts.get(p.account);
            if (!a) accounts.set(p.account, a = new Map());
            add(a, p.amount.c, p.amount.q);
            commodities.add(p.amount.c);
            if (INCOME.test(p.account) || EXPENSE.test(p.account)) bar.set(p.amount.c, (bar.get(p.amount.c) ?? 0) + 1);
        }
    }
    const barCommodity = [...bar].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
    const monthly = new Map<string, { income: number; expense: number }>();
    for (const t of transactions) {
        const month = t.date.slice(0, 7);
        for (const p of t.postings) {
            if (!p.amount || p.amount.c !== barCommodity) continue;
            const isIncome = INCOME.test(p.account), isExpense = EXPENSE.test(p.account);
            if (!isIncome && !isExpense) continue;
            let e = monthly.get(month);
            if (!e) monthly.set(month, e = { income: 0, expense: 0 });
            if (isIncome) e.income -= p.amount.q; else e.expense += p.amount.q;
        }
    }
    return {
        transactions, accounts, declared, commodities: [...commodities].filter(Boolean), prices, raw: src, barCommodity,
        months: [...monthly].sort((a, b) => a[0].localeCompare(b[0])).map(([month, v]) => ({ month, ...v })),
    };
}

export interface AccountNode { name: string; full: string; balance: Map<string, number>; children: AccountNode[] }

/** Accounts as a tree (`Assets:Bank:Checking` under `Assets:Bank` under `Assets`) with each branch holding the sum of its leaves. */
export function accountTree(j: Journal): AccountNode[] {
    const root: AccountNode = { name: '', full: '', balance: new Map(), children: [] };
    const names = new Set([...j.accounts.keys(), ...j.declared]);
    for (const full of [...names].sort()) {
        let node = root;
        let path = '';
        for (const part of full.split(':')) {
            path = path ? `${path}:${part}` : part;
            let child = node.children.find(c => c.name === part);
            if (!child) { child = { name: part, full: path, balance: new Map(), children: [] }; node.children.push(child); }
            node = child;
        }
        for (const [c, q] of j.accounts.get(full) ?? []) {
            let n = root;
            for (const part of full.split(':')) {
                n = n.children.find(x => x.name === part)!;
                add(n.balance, c, q);
            }
        }
    }
    return root.children;
}

export function formatAmount(a: Amount): string {
    const n = a.q.toLocaleString(undefined, { maximumFractionDigits: 4 });
    if (!a.c) return n;
    return /^[A-Za-z]{2,}/.test(a.c) || /^"/.test(a.c) ? `${n} ${a.c}` : `${a.c}${n}`;
}
