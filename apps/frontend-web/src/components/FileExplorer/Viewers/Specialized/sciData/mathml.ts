/** Content MathML (SBML, CellML, SED-ML) as one line of infix text. */

const INFIX: Record<string, [string, number]> = Object.assign(Object.create(null) as Record<string, [string, number]>, {
    plus: ['+', 1], minus: ['-', 1], times: ['*', 2], divide: ['/', 2], power: ['^', 3],
    eq: ['==', 0], neq: ['!=', 0], gt: ['>', 0], lt: ['<', 0], geq: ['>=', 0], leq: ['<=', 0], and: ['&&', -1], or: ['||', -2],
});

const CONSTANTS: Record<string, string> = Object.assign(Object.create(null) as Record<string, string>, {
    true: 'true', false: 'false', pi: 'pi', exponentiale: 'e', infinity: 'inf', notanumber: 'NaN',
});

const kids = (e: Element) => Array.from(e.children);

function prec(e: Element): number {
    if (e.localName !== 'apply') return 9;
    const op = kids(e)[0]?.localName ?? '';
    return INFIX[op]?.[1] ?? 9;
}

function text(e: Element): string {
    switch (e.localName) {
        case 'cn': {
            const parts = (e.textContent ?? '').split(/\s+/).filter(Boolean);
            return e.getAttribute('type') === 'e-notation' && kids(e).some(c => c.localName === 'sep')
                ? `${parts[0] ?? ''}e${parts[1] ?? ''}` : parts.join(' ');
        }
        case 'ci': case 'csymbol': return (e.textContent ?? '').trim();
        case 'apply': return apply(e);
        case 'piecewise': {
            const parts: string[] = [];
            for (const c of kids(e)) {
                if (c.localName === 'piece') parts.push(`${text(kids(c)[0])} if ${text(kids(c)[1])}`);
                else if (c.localName === 'otherwise') parts.push(`${text(kids(c)[0])} otherwise`);
            }
            return `{ ${parts.join('; ')} }`;
        }
        case 'lambda': {
            const params = kids(e).filter(c => c.localName === 'bvar').map(c => text(kids(c)[0]));
            const body = kids(e).filter(c => c.localName !== 'bvar')[0];
            return `lambda(${params.join(', ')}) = ${body ? text(body) : ''}`;
        }
        case 'math': return kids(e).map(text).join(' ');
        default: return CONSTANTS[e.localName] ?? (e.textContent ?? '').trim();
    }
}

function apply(e: Element): string {
    const [head, ...args] = kids(e);
    if (!head) return '';
    const op = head.localName;
    const infix = INFIX[op];
    if (infix) {
        const [sym, p] = infix;
        if (op === 'minus' && args.length === 1) return `-${paren(args[0], 3)}`;
        return args.map((a, i) => {
            const bump = i > 0 && (op === 'minus' || op === 'divide' || op === 'power') ? 1 : 0;
            return paren(a, p + bump);
        }).join(` ${sym} `);
    }
    if (op === 'root') {
        const degree = args.find(a => a.localName === 'degree');
        const base = args.find(a => a.localName !== 'degree');
        return degree ? `root(${text(kids(degree)[0])}, ${base ? text(base) : ''})` : `sqrt(${base ? text(base) : ''})`;
    }
    if (op === 'log') {
        const base = args.find(a => a.localName === 'logbase');
        const x = args.find(a => a.localName !== 'logbase');
        return base ? `log(${text(kids(base)[0])}, ${x ? text(x) : ''})` : `log10(${x ? text(x) : ''})`;
    }
    const name = op === 'ci' || op === 'csymbol' ? text(head) : op;
    return `${name}(${args.map(text).join(', ')})`;
}

/** Parenthesise an operand whose operator binds looser than the parent's. */
function paren(e: Element, parentPrec: number): string {
    const s = text(e);
    return prec(e) < parentPrec ? `(${s})` : s;
}

export const mathText = (math: Element | null | undefined): string => (math ? text(math).replace(/\s+/g, ' ').trim() : '');
