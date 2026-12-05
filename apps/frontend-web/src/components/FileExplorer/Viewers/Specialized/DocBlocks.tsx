import React from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, Image as ImageIcon } from 'lucide-react';
import type { Block, Inline } from './docMarkup/types';
import styles from './DocBlocks.module.css';

// Draws the blocks a docMarkup converter returned. Everything is a React
// element built from the typed tree; no text is ever parsed as HTML.

const MAX_TABLE_ROWS = 1000;
const HEADING_CLASSES = [styles.h1, styles.h2, styles.h3, styles.h4, styles.h5, styles.h6];

function renderInline(c: Inline): React.ReactNode[] {
    return c.map((n, i) => {
        switch (n.k) {
            case 'text':
                return <React.Fragment key={i}>{n.v}</React.Fragment>;
            case 'br':
                return <br key={i} />;
            case 'em':
                return <em key={i}>{renderInline(n.c)}</em>;
            case 'strong':
                return <strong key={i}>{renderInline(n.c)}</strong>;
            case 'code':
                return <code key={i} className={styles.inlineCode}>{renderInline(n.c)}</code>;
            case 'del':
                return <del key={i}>{renderInline(n.c)}</del>;
            case 'sup':
                return <sup key={i}>{renderInline(n.c)}</sup>;
            case 'sub':
                return <sub key={i}>{renderInline(n.c)}</sub>;
            case 'u':
                return <u key={i}>{renderInline(n.c)}</u>;
            case 'link':
                return <a key={i} href={n.href} target="_blank" rel="noopener noreferrer nofollow">{renderInline(n.c)}</a>;
        }
    });
}

interface DocBlocksProps {
    blocks: Block[];
    /** Heading indices (positions in `blocks`) whose section is folded. */
    collapsed?: ReadonlySet<number>;
    onToggle?: (index: number) => void;
    /** Marks each heading with its index, for the table of contents to scroll to. */
    anchors?: boolean;
}

const TodoMark: React.FC<{ mark: 'todo' | 'done' | 'partial' }> = ({ mark }) => (
    <span className={styles.mark} aria-hidden="true">{mark === 'done' ? '☑' : mark === 'partial' ? '◪' : '☐'}</span>
);

const BlockView: React.FC<{ block: Block; index: number; folded?: boolean; onToggle?: (i: number) => void; anchors?: boolean }> = ({ block, index, folded, onToggle, anchors }) => {
    const { t } = useTranslation();
    switch (block.k) {
        case 'title':
            return <h1 className={styles.title}>{renderInline(block.c)}</h1>;
        case 'heading': {
            const level = Math.min(6, Math.max(1, block.level));
            const Tag = `h${level}` as 'h1';
            return (
                <Tag className={`${styles.heading} ${HEADING_CLASSES[level - 1]}`} data-block={anchors ? index : undefined}>
                    {onToggle && (
                        <button
                            type="button"
                            className={`ui-icon-button ${styles.fold}`}
                            onClick={() => onToggle(index)}
                            aria-expanded={!folded}
                            aria-label={t(folded ? 'preview.docMarkup.expand' : 'preview.docMarkup.collapse')}
                            title={t(folded ? 'preview.docMarkup.expand' : 'preview.docMarkup.collapse')}
                        >
                            {folded ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                        </button>
                    )}
                    {block.todo && <span className={`${styles.todo} ${block.todo === 'DONE' ? styles.done : ''}`}>{block.todo}</span>}
                    {renderInline(block.c)}
                    {block.tags?.map((tag) => <span key={tag} className={styles.tag}>{tag}</span>)}
                </Tag>
            );
        }
        case 'para':
            return <p className={styles.para}>{renderInline(block.c)}</p>;
        case 'list': {
            const Tag = block.ordered ? 'ol' : 'ul';
            return (
                <Tag className={styles.list}>
                    {block.items.map((item, i) => (
                        <li key={i} className={styles.item}>
                            {item.mark && <TodoMark mark={item.mark} />}
                            <Blocks blocks={item.blocks} />
                        </li>
                    ))}
                </Tag>
            );
        }
        case 'dl':
            return (
                <dl className={styles.dl}>
                    {block.items.map((item, i) => (
                        <React.Fragment key={i}>
                            {item.term.length > 0 && <dt className={styles.term}>{renderInline(item.term)}</dt>}
                            <dd className={styles.def}><Blocks blocks={item.def} /></dd>
                        </React.Fragment>
                    ))}
                </dl>
            );
        case 'table': {
            const rows = block.rows.slice(0, MAX_TABLE_ROWS);
            return (
                <div className={styles.tableWrap}>
                    <table className="vw-table">
                        {block.head && (
                            <thead>
                                <tr>{block.head.map((c, i) => <th key={i}>{renderInline(c)}</th>)}</tr>
                            </thead>
                        )}
                        <tbody>
                            {rows.map((r, i) => <tr key={i}>{r.map((c, k) => <td key={k}>{renderInline(c)}</td>)}</tr>)}
                        </tbody>
                    </table>
                    {block.rows.length > rows.length && <div className={styles.cut}>{t('preview.docMarkup.rowsCut', { n: block.rows.length - rows.length })}</div>}
                </div>
            );
        }
        case 'code':
            return (
                <div className={styles.codeWrap}>
                    {block.lang && <span className={styles.lang}>{block.lang}</span>}
                    <pre className={`vw-code ${styles.code}`}>{block.text}</pre>
                </div>
            );
        case 'quote':
            return <blockquote className={styles.quote}><Blocks blocks={block.c} /></blockquote>;
        case 'note':
            return (
                <aside className={styles.note}>
                    <div className={styles.noteKind}>{t(`preview.docMarkup.admonition.${block.kind}`, { defaultValue: block.kind })}</div>
                    <Blocks blocks={block.c} />
                </aside>
            );
        case 'figure':
            return (
                <figure className={styles.figure}>
                    {block.src ? <img className={styles.image} src={block.src} alt={block.alt} /> : (
                        <div className={styles.noImage}><ImageIcon size={16} aria-hidden="true" /><span>{block.alt || t('preview.docMarkup.image')}</span></div>
                    )}
                    {block.src && block.alt && <figcaption>{block.alt}</figcaption>}
                </figure>
            );
        case 'hr':
            return <hr className={styles.hr} />;
    }
};

const Blocks: React.FC<{ blocks: Block[] }> = ({ blocks }) => (
    <>
        {blocks.map((b, i) => <BlockView key={i} block={b} index={i} />)}
    </>
);

/** Which top-level blocks are hidden by a folded heading above them. */
function hiddenBy(blocks: Block[], collapsed: ReadonlySet<number>): boolean[] {
    const hidden: boolean[] = [];
    let hideBelow = Infinity;
    blocks.forEach((b, i) => {
        if (b.k === 'heading' && b.level <= hideBelow) {
            hideBelow = collapsed.has(i) ? b.level : Infinity;
            hidden.push(false);
        } else hidden.push(hideBelow !== Infinity);
    });
    return hidden;
}

const DocBlocks: React.FC<DocBlocksProps> = ({ blocks, collapsed, onToggle, anchors }) => {
    const hidden = collapsed ? hiddenBy(blocks, collapsed) : [];
    return (
        <div className={styles.doc}>
            {blocks.map((b, i) => (hidden[i] ? null : (
                <BlockView key={i} block={b} index={i} folded={collapsed?.has(i)} onToggle={b.k === 'heading' ? onToggle : undefined} anchors={anchors} />
            )))}
        </div>
    );
};

export default DocBlocks;
