import { descendants, kid, kids, parseXml, txt } from './xml';
import { decodeText, parseNumber, splitLines } from './text';

// Recipe files: Cooklang (.cook), Meal-Master (.mmf), MasterCook MX2 (.mx2) and
// a schema.org Recipe in JSON (.recipe). All become one Recipe whose
// ingredient quantities can be scaled to a number of servings.

export interface RecipeIngredient {
    group: string;
    qty: number | null;
    /** The quantity as written, when it is not a number ("a pinch", "1-2"). */
    qtyText: string;
    unit: string;
    name: string;
    note: string;
}

export type RecipeToken =
    | { t: 'text'; v: string }
    | { t: 'ing'; ing: RecipeIngredient }
    | { t: 'cook'; name: string }
    | { t: 'timer'; name: string; qty: number | null; qtyText: string; unit: string };

export interface RecipeStep {
    section: string;
    tokens: RecipeToken[];
}

export interface Recipe {
    title: string;
    meta: Array<[string, string]>;
    servings: number | null;
    ingredients: RecipeIngredient[];
    cookware: string[];
    steps: RecipeStep[];
    notes: string[];
}

const emptyRecipe = (title: string): Recipe => ({ title, meta: [], servings: null, ingredients: [], cookware: [], steps: [], notes: [] });

const servingsOf = (text: string): number | null => {
    const m = /\d+/.exec(text);
    return m ? Number(m[0]) : null;
};

/** "1/2", "3", "1.5" as a number, anything else kept as text. */
function quantityOf(text: string): { qty: number | null; qtyText: string } {
    const s = text.trim().replace(/^=/, '');
    if (s === '') return { qty: null, qtyText: '' };
    const mixed = /^(\d+)\s+(\d+)\/(\d+)$/.exec(s);
    if (mixed) return { qty: Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]), qtyText: '' };
    const n = parseNumber(s);
    return Number.isFinite(n) ? { qty: n, qtyText: '' } : { qty: null, qtyText: s };
}

// ---- Cooklang -----------------------------------------------------------------

function cookQuantity(inner: string): { qty: number | null; qtyText: string; unit: string } {
    const pct = inner.indexOf('%');
    const q = quantityOf(pct < 0 ? inner : inner.slice(0, pct));
    return { ...q, unit: pct < 0 ? '' : inner.slice(pct + 1).trim() };
}

const WORD_END = /[\s,.;:!?"'(){}@#~]/;

function cookTokens(text: string, group: string, recipe: Recipe): RecipeToken[] {
    const out: RecipeToken[] = [];
    let buf = '';
    const flush = () => { if (buf) { out.push({ t: 'text', v: buf }); buf = ''; } };
    let i = 0;
    while (i < text.length) {
        const c = text[i];
        if (c !== '@' && c !== '#' && c !== '~') { buf += c; i++; continue; }
        let name = '';
        let inner: string | null = null;
        let end = i + 1;
        const brace = text.indexOf('{', i + 1);
        const candidate = brace < 0 ? '' : text.slice(i + 1, brace);
        if (brace >= 0 && !/[@#~{}()\n,.;!?]/.test(candidate)) {
            const close = text.indexOf('}', brace);
            if (close >= 0) {
                name = candidate.trim();
                inner = text.slice(brace + 1, close);
                end = close + 1;
            }
        }
        if (inner === null) {
            while (end < text.length && !WORD_END.test(text[end])) end++;
            name = text.slice(i + 1, end);
        }
        let note = '';
        if (text[end] === '(' && c === '@') {
            const close = text.indexOf(')', end);
            if (close > 0) { note = text.slice(end + 1, close); end = close + 1; }
        }
        if (name === '' && c !== '~') { buf += c; i++; continue; }
        flush();
        if (c === '@') {
            const q = cookQuantity(inner ?? '');
            const ing: RecipeIngredient = { group, qty: q.qty, qtyText: q.qtyText, unit: q.unit, name, note };
            recipe.ingredients.push(ing);
            out.push({ t: 'ing', ing });
        } else if (c === '#') {
            if (!recipe.cookware.includes(name)) recipe.cookware.push(name);
            out.push({ t: 'cook', name });
        } else {
            const q = cookQuantity(inner ?? '');
            out.push({ t: 'timer', name, qty: q.qty, qtyText: q.qtyText, unit: q.unit });
        }
        i = end;
    }
    flush();
    return out;
}

function parseCooklang(text: string, filename: string): Recipe {
    const title = filename.replace(/\.[^.]+$/, '');
    const recipe = emptyRecipe(title);
    let lines = splitLines(text.replace(/^\uFEFF/, '').replace(/\[-[\s\S]*?-\]/g, ''));
    if (lines[0]?.trim() === '---') {
        const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
        if (end > 0) {
            for (const l of lines.slice(1, end)) {
                const m = /^([A-Za-z0-9_ -]+):\s*(.*)$/.exec(l);
                if (m && m[2] !== '') recipe.meta.push([m[1].trim(), m[2].trim()]);
            }
            lines = lines.slice(end + 1);
        }
    }
    let section = '';
    let para: string[] = [];
    const flushPara = () => {
        if (para.length) {
            recipe.steps.push({ section, tokens: cookTokens(para.join(' '), section, recipe) });
            para = [];
        }
    };
    for (const raw of lines) {
        const line = raw.replace(/(^|\s)--.*$/, '').trimEnd();
        if (line.trim() === '') { flushPara(); continue; }
        const meta = /^>>\s*([^:]+):\s*(.*)$/.exec(line);
        if (meta) { flushPara(); recipe.meta.push([meta[1].trim(), meta[2].trim()]); continue; }
        if (line.startsWith('>')) { flushPara(); recipe.notes.push(line.replace(/^>\s*/, '')); continue; }
        const sec = /^=+\s*(.*?)\s*=*$/.exec(line);
        if (sec) { flushPara(); section = sec[1]; continue; }
        para.push(line.trim());
    }
    flushPara();
    const titleMeta = recipe.meta.find(([k]) => k.toLowerCase() === 'title');
    if (titleMeta) recipe.title = titleMeta[1];
    const serv = recipe.meta.find(([k]) => ['servings', 'serves', 'yield'].includes(k.toLowerCase()));
    recipe.servings = serv ? servingsOf(serv[1]) : null;
    if (recipe.steps.length === 0 && recipe.ingredients.length === 0) throw new Error('empty');
    return recipe;
}

// ---- Meal-Master ---------------------------------------------------------------

function parseMealMaster(text: string): Recipe[] {
    const lines = splitLines(text);
    const recipes: Recipe[] = [];
    let cur: Recipe | null = null;
    let stage: 'head' | 'ingredients' | 'directions' = 'head';
    let group = '';
    let seenIngredient = false;
    let blankBefore = true;
    const finish = () => { if (cur && (cur.ingredients.length || cur.steps.length)) recipes.push(cur); cur = null; };
    for (const line of lines) {
        const start = /^(?:MMMMM|-----)(-*)\s*(.*?)\s*$/.exec(line);
        if (start && /Meal-?Master/i.test(line)) { finish(); cur = emptyRecipe(''); stage = 'head'; group = ''; seenIngredient = false; continue; }
        if (start && /^MMMMM-*$/.test(line.trim()) && stage !== 'head') { finish(); continue; }
        if (!cur) {
            if (/^\s*Title:/i.test(line)) { cur = emptyRecipe(''); stage = 'head'; seenIngredient = false; } else continue;
        }
        const recipe: Recipe = cur;
        if (stage === 'head') {
            const m = /^\s*(Title|Categories|Yield|Servings):\s*(.*)$/i.exec(line);
            if (m) {
                const key = m[1].toLowerCase();
                if (key === 'title') recipe.title = m[2].trim();
                else {
                    if (key === 'categories' && m[2].trim()) recipe.meta.push(['Categories', m[2].trim()]);
                    if (key === 'yield' || key === 'servings') { recipe.servings = servingsOf(m[2]); recipe.meta.push(['Yield', m[2].trim()]); }
                }
            } else if (line.trim() === '' && recipe.title) {
                stage = 'ingredients';
                blankBefore = true;
            }
            continue;
        }
        if (stage === 'ingredients') {
            if (line.trim() === '') {
                if (seenIngredient) stage = 'directions';
                continue;
            }
            const sec = /^(?:MMMMM)?-{3,}\s*(.*?)\s*-{3,}$/.exec(line.trim());
            if (sec) { group = sec[1]; continue; }
            const qtyCol = line.slice(0, 7);
            const unitCol = line.slice(8, 10);
            const nameCol = line.slice(11).trim();
            const tabular = line.length > 11 && /^[\d./ ]*$/.test(qtyCol) && /^[A-Za-z ]{0,2}$/.test(unitCol) && line[7] === ' ' && line[10] === ' ';
            if (tabular) {
                if (qtyCol.trim() === '' && unitCol.trim() === '' && nameCol.startsWith('-') && recipe.ingredients.length) {
                    recipe.ingredients[recipe.ingredients.length - 1].name += ` ${nameCol.replace(/^-\s*/, '')}`;
                } else {
                    const q = quantityOf(qtyCol.trim());
                    recipe.ingredients.push({ group, ...q, unit: unitCol.trim(), name: nameCol, note: '' });
                    seenIngredient = true;
                }
            } else {
                recipe.ingredients.push({ group, qty: null, qtyText: '', unit: '', name: line.trim(), note: '' });
                seenIngredient = true;
            }
            continue;
        }
        // directions: paragraphs
        if (line.trim() === '') { blankBefore = true; continue; }
        const last = recipe.steps[recipe.steps.length - 1];
        if (last && !blankBefore) last.tokens = [{ t: 'text', v: `${(last.tokens[0] as { v: string }).v} ${line.trim()}` }];
        else recipe.steps.push({ section: '', tokens: [{ t: 'text', v: line.trim() }] });
        blankBefore = false;
    }
    finish();
    if (recipes.length === 0) throw new Error('empty');
    return recipes;
}

// ---- MasterCook MX2 -------------------------------------------------------------

function parseMasterCook(text: string): Recipe[] {
    const root = parseXml(text);
    const recipes: Recipe[] = [];
    for (const rn of descendants(root, 'RcpE')) {
        const recipe = emptyRecipe(rn.attrs.name ?? '');
        const author = rn.attrs.author;
        if (author) recipe.meta.push(['Author', author]);
        const yieldNode = kid(rn, 'Yield') ?? kid(rn, 'Serv');
        if (yieldNode) {
            recipe.servings = servingsOf(yieldNode.attrs.qty ?? '');
            recipe.meta.push(['Yield', [yieldNode.attrs.qty, yieldNode.attrs.unit].filter(Boolean).join(' ')]);
        }
        const cats = descendants(rn, 'CatT').map(c => c.text.trim()).filter(Boolean);
        if (cats.length) recipe.meta.push(['Categories', cats.join(', ')]);
        const srce = txt(kid(rn, 'Srce'));
        if (srce) recipe.meta.push(['Source', srce]);
        const prep = kid(rn, 'PrpT')?.attrs.elapsed;
        if (prep) recipe.meta.push(['Prep', prep]);
        for (const ing of [...descendants(rn, 'IngR'), ...descendants(rn, 'Ingr')]) {
            const q = quantityOf(ing.attrs.qty ?? '');
            const prp = kids(ing, 'IPrp').map(n => n.text.trim()).filter(Boolean).join(', ');
            recipe.ingredients.push({ group: '', ...q, unit: ing.attrs.unit ?? '', name: ing.attrs.name ?? '', note: prp });
        }
        for (const d of descendants(rn, 'DirT')) {
            for (const para of d.text.split(/\n\s*\n/)) {
                const t = para.replace(/\s+/g, ' ').trim();
                if (t) recipe.steps.push({ section: '', tokens: [{ t: 'text', v: t }] });
            }
        }
        for (const n of descendants(rn, 'Note')) {
            const t = n.text.replace(/\s+/g, ' ').trim();
            if (t) recipe.notes.push(t);
        }
        recipes.push(recipe);
    }
    if (recipes.length === 0) throw new Error('empty');
    return recipes;
}

// ---- schema.org Recipe (JSON) -----------------------------------------------------

const asText = (v: unknown): string => {
    if (typeof v === 'string') return v.trim();
    if (typeof v === 'number') return String(v);
    if (Array.isArray(v)) return v.map(asText).filter(Boolean).join(', ');
    if (v && typeof v === 'object') return asText((v as Record<string, unknown>).name ?? (v as Record<string, unknown>).text);
    return '';
};

const duration = (iso: string): string => {
    const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso);
    if (!m) return iso;
    return [m[1] && `${m[1]}d`, m[2] && `${m[2]}h`, m[3] && `${m[3]}m`, m[4] && `${m[4]}s`].filter(Boolean).join(' ') || iso;
};

function findRecipes(v: unknown, out: Array<Record<string, unknown>>, depth = 0) {
    if (depth > 6 || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) { for (const x of v) findRecipes(x, out, depth + 1); return; }
    const o = v as Record<string, unknown>;
    const type = o['@type'];
    if (type === 'Recipe' || (Array.isArray(type) && type.includes('Recipe'))) { out.push(o); return; }
    for (const val of Object.values(o)) findRecipes(val, out, depth + 1);
}

const LEADING_QTY = /^(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:[.,]\d+)?)\s*(.*)$/;

function instructionTexts(v: unknown, section: string, out: RecipeStep[]) {
    if (typeof v === 'string') {
        for (const part of v.split(/\n+/)) {
            const t = part.trim();
            if (t) out.push({ section, tokens: [{ t: 'text', v: t }] });
        }
    } else if (Array.isArray(v)) {
        for (const x of v) instructionTexts(x, section, out);
    } else if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if (Array.isArray(o.itemListElement)) instructionTexts(o.itemListElement, asText(o.name) || section, out);
        else instructionTexts(asText(o.text) || asText(o.name), section, out);
    }
}

function parseSchemaRecipe(text: string): Recipe[] {
    let data: unknown;
    try {
        data = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {
        throw new Error('format');
    }
    const found: Array<Record<string, unknown>> = [];
    findRecipes(data, found);
    if (found.length === 0) throw new Error('empty');
    return found.map(o => {
        const recipe = emptyRecipe(asText(o.name));
        const desc = asText(o.description);
        if (desc) recipe.meta.push(['Description', desc]);
        for (const [key, label] of [['author', 'Author'], ['recipeCategory', 'Category'], ['recipeCuisine', 'Cuisine'], ['keywords', 'Keywords']] as const) {
            const t = asText(o[key]);
            if (t) recipe.meta.push([label, t]);
        }
        for (const [key, label] of [['prepTime', 'Prep'], ['cookTime', 'Cook'], ['totalTime', 'Total']] as const) {
            const t = asText(o[key]);
            if (t) recipe.meta.push([label, duration(t)]);
        }
        const yieldText = asText(o.recipeYield);
        if (yieldText) { recipe.servings = servingsOf(yieldText); recipe.meta.push(['Yield', yieldText]); }
        const list = o.recipeIngredient ?? o.ingredients;
        for (const s of Array.isArray(list) ? list : []) {
            const line = asText(s);
            if (!line) continue;
            const m = LEADING_QTY.exec(line);
            const q = m ? quantityOf(m[1].replace(',', '.')) : { qty: null, qtyText: '' };
            recipe.ingredients.push({ group: '', ...q, unit: '', name: m ? m[2] : line, note: '' });
        }
        instructionTexts(o.recipeInstructions, '', recipe.steps);
        return recipe;
    });
}

export function parseRecipes(bytes: Uint8Array, filename: string): Recipe[] {
    const lower = filename.toLowerCase();
    const text = decodeText(bytes, lower.endsWith('.mmf') ? 'windows-1252' : 'shift_jis');
    if (lower.endsWith('.cook')) return [parseCooklang(text, filename)];
    if (lower.endsWith('.mmf')) return parseMealMaster(text);
    if (lower.endsWith('.mx2')) return parseMasterCook(text);
    const head = text.trimStart()[0];
    if (head === '{' || head === '[') return parseSchemaRecipe(text);
    if (/<mx2\b|<RcpE\b/.test(text.slice(0, 2000))) return parseMasterCook(text);
    if (/Meal-?Master/i.test(text.slice(0, 500))) return parseMealMaster(text);
    return [parseCooklang(text, filename)];
}

/** "1 1/2", "0.33" -> a readable amount. */
export function formatAmount(n: number): string {
    if (!Number.isFinite(n)) return '';
    const whole = Math.floor(n + 1e-9);
    const frac = n - whole;
    const nice: Array<[number, string]> = [[0, ''], [1 / 8, '1/8'], [1 / 4, '1/4'], [1 / 3, '1/3'], [3 / 8, '3/8'], [1 / 2, '1/2'], [5 / 8, '5/8'], [2 / 3, '2/3'], [3 / 4, '3/4'], [7 / 8, '7/8'], [1, '']];
    for (const [v, s] of nice) {
        if (Math.abs(frac - v) < 0.012) {
            const w = v === 1 ? whole + 1 : whole;
            if (s === '') return String(w);
            return w === 0 ? s : `${w} ${s}`;
        }
    }
    return String(Math.round(n * 100) / 100);
}
