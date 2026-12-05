// The shape every text-markup converter returns. The viewer draws it as React
// elements, so a document never becomes an HTML string and nothing it says can
// become a tag, a handler or a script.

export type Inline = InlineNode[];

export type InlineNode =
    | { k: 'text'; v: string }
    | { k: 'em' | 'strong' | 'code' | 'del' | 'sup' | 'sub' | 'u'; c: Inline }
    | { k: 'link'; href: string; c: Inline }
    | { k: 'br' };

export interface ListItem {
    blocks: Block[];
    /** An Org TODO state or a task-list box: 'todo', 'done' or 'partial'. */
    mark?: 'todo' | 'done' | 'partial';
}

export type Block =
    | { k: 'title'; c: Inline }
    | { k: 'heading'; level: number; c: Inline; todo?: string; tags?: string[] }
    | { k: 'para'; c: Inline }
    | { k: 'list'; ordered: boolean; items: ListItem[] }
    | { k: 'dl'; items: { term: Inline; def: Block[] }[] }
    | { k: 'table'; head?: Inline[]; rows: Inline[][] }
    | { k: 'code'; text: string; lang?: string }
    | { k: 'quote'; c: Block[] }
    | { k: 'note'; kind: string; c: Block[] }
    | { k: 'figure'; src?: string; alt: string }
    | { k: 'hr' };

export interface Doc {
    blocks: Block[];
    /** True when the blocks are sections a reader may fold (Org). */
    foldable?: boolean;
}

export const text = (v: string): InlineNode => ({ k: 'text', v });

/** Plain text of an inline run, for ids and the table of contents. */
export function inlineText(c: Inline): string {
    let out = '';
    for (const n of c) {
        if (n.k === 'text') out += n.v;
        else if (n.k === 'br') out += ' ';
        else out += inlineText(n.c);
    }
    return out;
}
