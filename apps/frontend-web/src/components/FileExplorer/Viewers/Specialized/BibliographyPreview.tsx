import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookMarked, ExternalLink, Search } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { errorMessage, useParsedFile } from './hobbyData/useParsedFile';
import { parseBibliography, type BibEntry } from './docMarkup/bib';
import styles from './BibliographyPreview.module.css';

// Reference lists (BibTeX, RIS, EndNote, PubMed, CSL): a searchable list that
// can be narrowed by type and year, and the chosen entry in full.

interface BibliographyPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

type Tab = 'entries' | 'source';
type Sort = 'file' | 'yearDesc' | 'yearAsc' | 'author' | 'title';

const MAX_LIST = 300;
const MAX_RAW = 400_000;

const lastName = (name: string): string => name.trim().split(/\s+/).slice(-1)[0] ?? '';

/** "Smith", "Smith and Doe" or "Smith et al." for the list row. */
function shortAuthors(e: BibEntry): string {
    const names = e.authors.map(lastName);
    return names.length <= 2 ? names.join(' & ') : `${names[0]} et al.`;
}

const isDoi = (s: string): boolean => /^10\.\d{4,9}\/\S+$/.test(s);
const webUrl = (s: string): string | null => (/^https?:\/\//i.test(s) ? s : null);

const BibliographyPreview: React.FC<BibliographyPreviewProps> = (props) => {
    const { t } = useTranslation();
    const state = useParsedFile(props, parseBibliography);
    const [tab, setTab] = useState<Tab>('entries');
    const [query, setQuery] = useState('');
    const [type, setType] = useState('');
    const [year, setYear] = useState('');
    const [sort, setSort] = useState<Sort>('file');
    const [selected, setSelected] = useState(0);

    const data = state.status === 'ready' ? state.data.data : null;
    const entries = useMemo(() => data?.entries ?? [], [data]);
    const types = useMemo(() => [...new Set(entries.map((e) => e.type))].sort(), [entries]);
    const years = useMemo(() => [...new Set(entries.map((e) => e.year).filter(Boolean))].sort().reverse(), [entries]);

    const shown = useMemo(() => {
        const q = query.trim().toLowerCase();
        const list = entries
            .map((e, index) => ({ e, index }))
            .filter(({ e }) => (!type || e.type === type) && (!year || e.year === year))
            .filter(({ e }) => !q || [e.id, e.title, e.venue, e.doi, e.abstract, e.authors.join(' '), e.fields.map(([, v]) => v).join(' ')].join('\n').toLowerCase().includes(q));
        const cmp: Record<Sort, ((a: { e: BibEntry }, b: { e: BibEntry }) => number) | null> = {
            file: null,
            yearDesc: (a, b) => b.e.year.localeCompare(a.e.year),
            yearAsc: (a, b) => a.e.year.localeCompare(b.e.year),
            author: (a, b) => lastName(a.e.authors[0] ?? '').localeCompare(lastName(b.e.authors[0] ?? '')),
            title: (a, b) => a.e.title.localeCompare(b.e.title),
        };
        const by = cmp[sort];
        return by ? [...list].sort(by) : list;
    }, [entries, query, type, year, sort]);

    if (state.status === 'error') return <StatusPane tone="error">{errorMessage(t, state.code, state.message)}</StatusPane>;
    if (!data) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;

    const raw = state.status === 'ready' ? state.data.text : '';
    const current = entries[selected] ?? shown[0]?.e;

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <BookMarked size={16} />
                <span className="vw-bar-title">{props.filename}</span>
                <span className="vw-bar-note">
                    {data.style ? t('preview.docMarkup.bib.style') : t('preview.docMarkup.bib.count', { shown: shown.length.toLocaleString(), total: entries.length.toLocaleString() })}
                </span>
                <div className="vw-bar-actions">
                    <ViewModeTabs
                        active={tab}
                        onChange={setTab}
                        items={[
                            { key: 'entries', label: t(data.style ? 'preview.docMarkup.bib.info' : 'preview.docMarkup.bib.entries') },
                            { key: 'source', label: t('preview.docMarkup.source') },
                        ]}
                    />
                </div>
            </div>
            {tab === 'source' && (
                <div className={`vw-scroll ${styles.raw}`}>
                    {raw.length > MAX_RAW && <div className={styles.note}>{t('preview.docMarkup.sourceCut', { n: MAX_RAW.toLocaleString() })}</div>}
                    <pre className={`vw-code ${styles.pre}`}>{raw.slice(0, MAX_RAW)}</pre>
                </div>
            )}
            {tab === 'entries' && data.style && (
                <div className={`vw-scroll ${styles.detailOnly}`}>
                    <div className="vw-kv">
                        {data.style.map(([k, v], i) => (
                            <React.Fragment key={i}>
                                <span className="vw-kv-key">{k}</span>
                                <span className="vw-kv-value">{webUrl(v) ? <a href={v} target="_blank" rel="noopener noreferrer nofollow">{v}</a> : v}</span>
                            </React.Fragment>
                        ))}
                    </div>
                </div>
            )}
            {tab === 'entries' && !data.style && (
                <>
                    <div className={styles.filters}>
                        <label className={styles.search}>
                            <Search size={14} />
                            <input
                                className={`vw-field ${styles.searchInput}`}
                                value={query}
                                onChange={(e) => setQuery(e.target.value)}
                                placeholder={t('preview.docMarkup.bib.search')}
                                aria-label={t('preview.docMarkup.bib.search')}
                            />
                        </label>
                        <select className="vw-field" value={type} onChange={(e) => setType(e.target.value)} aria-label={t('preview.docMarkup.bib.typeFilter')}>
                            <option value="">{t('preview.docMarkup.bib.allTypes')}</option>
                            {types.map((x) => <option key={x} value={x}>{t(`preview.docMarkup.bib.type.${x}`, { defaultValue: x })}</option>)}
                        </select>
                        <select className="vw-field" value={year} onChange={(e) => setYear(e.target.value)} aria-label={t('preview.docMarkup.bib.yearFilter')}>
                            <option value="">{t('preview.docMarkup.bib.allYears')}</option>
                            {years.map((x) => <option key={x} value={x}>{x}</option>)}
                        </select>
                        <select className="vw-field" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label={t('preview.docMarkup.bib.sort')}>
                            {(['file', 'yearDesc', 'yearAsc', 'author', 'title'] as const).map((x) => <option key={x} value={x}>{t(`preview.docMarkup.bib.sortBy.${x}`)}</option>)}
                        </select>
                    </div>
                    <div className={styles.body}>
                        <div className={`vw-scroll ${styles.list}`}>
                            {shown.slice(0, MAX_LIST).map(({ e, index }) => (
                                <button type="button" key={index} className={`vw-row ${styles.entryRow}${index === selected ? ' is-active' : ''}`} onClick={() => setSelected(index)}>
                                    <span className="vw-row-name">{e.title || e.id}</span>
                                    <span className={styles.rowMeta}>{[shortAuthors(e), e.year].filter(Boolean).join(' · ')}</span>
                                </button>
                            ))}
                            {shown.length > MAX_LIST && <div className={styles.note}>{t('preview.docMarkup.bib.more', { n: shown.length - MAX_LIST })}</div>}
                            {shown.length === 0 && <div className={styles.note}>{t('preview.docMarkup.bib.noMatch')}</div>}
                        </div>
                        <div className={`vw-scroll ${styles.detail}`}>{current && <EntryDetail entry={current} />}</div>
                    </div>
                </>
            )}
        </div>
    );
};

const EntryDetail: React.FC<{ entry: BibEntry }> = ({ entry }) => {
    const { t } = useTranslation();
    const url = webUrl(entry.url);
    return (
        <article className={styles.entry}>
            <h3 className={styles.entryTitle}>{entry.title || entry.id}</h3>
            {entry.authors.length > 0 && <div className={styles.authors}>{entry.authors.join(', ')}</div>}
            <div className={styles.note}>{[t(`preview.docMarkup.bib.type.${entry.type}`, { defaultValue: entry.type }), entry.venue, entry.year].filter(Boolean).join(' · ')}</div>
            <div className={styles.links}>
                {isDoi(entry.doi) && (
                    <a className={styles.link} href={`https://doi.org/${entry.doi}`} target="_blank" rel="noopener noreferrer nofollow"><ExternalLink size={12} aria-hidden="true" /> DOI {entry.doi}</a>
                )}
                {url && <a className={styles.link} href={url} target="_blank" rel="noopener noreferrer nofollow"><ExternalLink size={12} aria-hidden="true" /> {url}</a>}
            </div>
            {entry.abstract && <p className={styles.abstract}>{entry.abstract}</p>}
            <div className="vw-kv">
                <span className="vw-kv-key">{t('preview.docMarkup.bib.key')}</span>
                <span className="vw-kv-value">{entry.id}</span>
                {entry.doi && !isDoi(entry.doi) && (
                    <>
                        <span className="vw-kv-key">DOI</span>
                        <span className="vw-kv-value">{entry.doi}</span>
                    </>
                )}
                {entry.fields.map(([k, v], i) => (
                    <React.Fragment key={i}>
                        <span className="vw-kv-key">{t(`preview.docMarkup.bib.field.${k}`, { defaultValue: k })}</span>
                        <span className="vw-kv-value">{v}</span>
                    </React.Fragment>
                ))}
            </div>
        </article>
    );
};

export default BibliographyPreview;
