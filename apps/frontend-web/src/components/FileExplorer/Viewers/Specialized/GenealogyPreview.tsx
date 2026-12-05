import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Network, Search } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import RawText from './hobbyData/RawText';
import { decodeGedcom, parseGedcom, parseGedcomX, type GedcomData, type GedEvent, type GedPerson } from './hobbyData/gedcom';
import { CARD_H, CARD_W, layoutFamilyTree, spousesOf } from './hobbyData/gedcomTree';
import { errorMessage, useParsedFile } from './hobbyData/useParsedFile';
import styles from './GenealogyPreview.module.css';

// GEDCOM family files: a searchable list of people with their events, sources
// and families, and a tree around the chosen person (ancestors above, spouses
// beside, descendants below) drawn as SVG. A .gedx (zip of GEDCOM X) is read
// too, when it holds XML.

interface GenealogyPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

type Tab = 'people' | 'tree' | 'raw';

const MAX_LIST = 300;

async function unzipFirstXml(bytes: Uint8Array): Promise<string> {
    const { unzipSync, strFromU8 } = await import('fflate');
    const files = unzipSync(bytes);
    const name = Object.keys(files).find(n => n.toLowerCase().endsWith('.xml') && /person|gedcom|\bdata\b/i.test(strFromU8(files[n].subarray(0, 4000)))) ?? Object.keys(files).find(n => n.toLowerCase().endsWith('.xml'));
    if (!name) throw new Error('empty');
    return strFromU8(files[name]);
}

interface Loaded {
    data: GedcomData;
    text: string;
}

const isZip = (b: Uint8Array) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b;

function parseFile(bytes: Uint8Array): Loaded | { zip: true } {
    if (isZip(bytes)) return { zip: true };
    return { data: parseGedcom(bytes), text: decodeGedcom(bytes).text };
}

const yearsOf = (p: GedPerson): string => {
    const year = (s: string) => /\b(\d{3,4})\b/.exec(s)?.[1] ?? '';
    const b = year(p.birth);
    const d = year(p.death);
    return b || d ? `${b}–${d}` : '';
};

const widthOf = (s: string) => [...s].reduce((w, c) => w + (/[⺀-鿿＀-￯]/.test(c) ? 12 : 6.6), 0);

function fit(s: string, max: number): string {
    if (widthOf(s) <= max) return s;
    let out = '';
    for (const c of s) {
        if (widthOf(out + c + '…') > max) break;
        out += c;
    }
    return `${out}…`;
}

const sexClass = (p: GedPerson) => (p.sex === 'M' ? styles.male : p.sex === 'F' ? styles.female : styles.unknownSex);

const GenealogyPreview: React.FC<GenealogyPreviewProps> = (props) => {
    const { t } = useTranslation();
    const state = useParsedFile<Loaded | { zip: true }>(props, parseFile);

    // A .gedx needs an async unzip; the result is kept with the bytes it came from.
    const zipBytes = state.status === 'ready' && 'zip' in state.data ? state.bytes : null;
    const [zipState, setZipState] = useState<{ key: Uint8Array; data: Loaded | null; error: string } | null>(null);
    useEffect(() => {
        if (!zipBytes) return undefined;
        let cancelled = false;
        unzipFirstXml(zipBytes).then((text) => {
            if (cancelled) return;
            try {
                setZipState({ key: zipBytes, data: { data: parseGedcomX(text), text }, error: '' });
            } catch (e) {
                setZipState({ key: zipBytes, data: null, error: e instanceof Error ? e.message : String(e) });
            }
        }, (e: unknown) => {
            if (!cancelled) setZipState({ key: zipBytes, data: null, error: e instanceof Error ? e.message : String(e) });
        });
        return () => { cancelled = true; };
    }, [zipBytes]);

    const [tab, setTab] = useState<Tab>('people');
    const [query, setQuery] = useState('');
    const [selected, setSelected] = useState('');
    const [ancGens, setAncGens] = useState(3);
    const [descGens, setDescGens] = useState(2);

    let loaded: Loaded | null = null;
    let failure: { code: string; message: string } | null = null;
    if (state.status === 'ready') {
        if (!('zip' in state.data)) loaded = state.data;
        else if (zipState?.key === state.bytes) {
            if (zipState.data) loaded = zipState.data;
            else failure = { code: zipState.error, message: zipState.error };
        }
    } else if (state.status === 'error') {
        failure = state;
    }

    const people = useMemo(() => (loaded ? [...loaded.data.people].sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id)) : []), [loaded]);
    const q = query.trim().toLowerCase();
    const shown = useMemo(() => {
        const list = q ? people.filter(p => `${p.names.join(' ')} ${p.birthPlace} ${p.birth}`.toLowerCase().includes(q)) : people;
        return list;
    }, [people, q]);

    const decode = useCallback(() => loaded?.text ?? '', [loaded]);

    if (failure) return <StatusPane tone="error">{errorMessage(t, failure.code, failure.message)}</StatusPane>;
    if (!loaded) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;

    const data = loaded.data;
    const focus: GedPerson | undefined = data.byId.get(selected) ?? people[0];
    const pick = (id: string) => setSelected(id);

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Network size={16} />
                <span className="vw-bar-title">{props.filename}</span>
                <span className="vw-bar-note">
                    {t('preview.hobbyData.ged.stats', { people: data.people.length.toLocaleString(), families: data.families.size.toLocaleString() })}
                    {data.encoding ? ` · ${data.encoding}` : ''}
                </span>
                <div className="vw-bar-actions">
                    <ViewModeTabs
                        active={tab}
                        onChange={setTab}
                        items={[
                            { key: 'people', label: t('preview.hobbyData.ged.people') },
                            { key: 'tree', label: t('preview.hobbyData.ged.tree') },
                            { key: 'raw', label: t('preview.hobbyData.raw') },
                        ]}
                    />
                </div>
            </div>
            {tab === 'raw' && <RawText decode={decode} />}
            {tab !== 'raw' && (
                <div className={styles.body}>
                    {tab === 'people' && (
                        <div className={styles.listColumn}>
                            <label className={styles.search}>
                                <Search size={14} />
                                <input
                                    className={`vw-field ${styles.searchInput}`}
                                    value={query}
                                    onChange={e => setQuery(e.target.value)}
                                    placeholder={t('preview.hobbyData.ged.search')}
                                    aria-label={t('preview.hobbyData.ged.search')}
                                />
                            </label>
                            <div className={`vw-scroll ${styles.list}`}>
                                {shown.slice(0, MAX_LIST).map(p => (
                                    <button
                                        type="button"
                                        key={p.id}
                                        className={`vw-row${focus?.id === p.id ? ' is-active' : ''}`}
                                        onClick={() => pick(p.id)}
                                    >
                                        <span className="vw-row-name">{p.name || p.id}</span>
                                        <span className="vw-row-count">{yearsOf(p)}</span>
                                    </button>
                                ))}
                                {shown.length > MAX_LIST && (
                                    <div className={styles.note}>{t('preview.hobbyData.ged.moreResults', { n: shown.length - MAX_LIST })}</div>
                                )}
                                {shown.length === 0 && <div className={styles.note}>{t('preview.hobbyData.ged.noMatch')}</div>}
                            </div>
                        </div>
                    )}
                    <div className={`vw-scroll ${styles.main}`}>
                        {tab === 'tree' && focus && (
                            <TreeView data={data} focus={focus} ancGens={ancGens} descGens={descGens} setAnc={setAncGens} setDesc={setDescGens} onPick={pick} />
                        )}
                        {focus && <PersonDetail data={data} person={focus} onPick={pick} />}
                        {tab === 'people' && data.header.length > 0 && (
                            <div className={`vw-kv ${styles.header}`}>
                                {data.header.map(([k, v]) => (
                                    <React.Fragment key={k}>
                                        <span className="vw-kv-key">{t(`preview.hobbyData.ged.header.${k}`, { defaultValue: k })}</span>
                                        <span className="vw-kv-value">{v}</span>
                                    </React.Fragment>
                                ))}
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
};

const TreeView: React.FC<{
    data: GedcomData;
    focus: GedPerson;
    ancGens: number;
    descGens: number;
    setAnc: (n: number) => void;
    setDesc: (n: number) => void;
    onPick: (id: string) => void;
}> = ({ data, focus, ancGens, descGens, setAnc, setDesc, onPick }) => {
    const { t } = useTranslation();
    const layout = useMemo(() => layoutFamilyTree(data, focus, ancGens, descGens), [data, focus, ancGens, descGens]);
    const gens = [1, 2, 3, 4, 5, 6];
    return (
        <section className={styles.treeSection}>
            <div className={styles.treeControls}>
                <label className={styles.treeLabel}>
                    {t('preview.hobbyData.ged.ancestors')}
                    <select className="vw-field" value={ancGens} onChange={e => setAnc(Number(e.target.value))}>
                        {gens.map(n => <option key={n} value={n}>{n}</option>)}
                    </select>
                </label>
                <label className={styles.treeLabel}>
                    {t('preview.hobbyData.ged.descendants')}
                    <select className="vw-field" value={descGens} onChange={e => setDesc(Number(e.target.value))}>
                        {[0, ...gens].map(n => <option key={n} value={n}>{n}</option>)}
                    </select>
                </label>
                {layout.truncated && <span className={styles.note}>{t('preview.hobbyData.ged.truncated')}</span>}
            </div>
            <div className={`vw-scroll ${styles.treeScroll}`}>
                <svg
                    className={styles.treeSvg}
                    width={layout.width}
                    height={layout.height}
                    viewBox={`0 -12 ${layout.width} ${layout.height}`}
                    role="group"
                    aria-label={t('preview.hobbyData.ged.tree')}
                >
                    {layout.links.map((d, i) => <path key={i} d={d} className={styles.link} />)}
                    {layout.cards.map(c => (
                        <g
                            key={`${c.role}-${c.person.id}-${c.x}-${c.y}`}
                            className={`${styles.card} ${c.role === 'focus' ? styles.cardFocus : ''} ${sexClass(c.person)}`}
                            transform={`translate(${c.x} ${c.y})`}
                            role="button"
                            tabIndex={0}
                            aria-label={c.person.name || c.person.id}
                            onClick={() => onPick(c.person.id)}
                            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(c.person.id); } }}
                        >
                            <title>{[c.person.name, c.person.birth, c.person.birthPlace].filter(Boolean).join(' · ')}</title>
                            <rect className={styles.cardBox} width={CARD_W} height={CARD_H} rx={5} />
                            <rect className={styles.cardMark} width={4} height={CARD_H} />
                            <text className={styles.cardName} x={12} y={19}>{fit(c.person.name || c.person.id, CARD_W - 18)}</text>
                            <text className={styles.cardDates} x={12} y={35}>{fit(yearsOf(c.person), CARD_W - 18)}</text>
                        </g>
                    ))}
                </svg>
            </div>
        </section>
    );
};

const EventRow: React.FC<{ event: GedEvent }> = ({ event }) => {
    const { t } = useTranslation();
    const label = t(`preview.hobbyData.ged.event.${event.tag}`, { defaultValue: event.tag });
    return (
        <tr>
            <td className={styles.eventLabel}>{label}{event.type ? ` (${event.type})` : ''}</td>
            <td>{event.date}</td>
            <td>
                {[event.place, event.value].filter(Boolean).join(' · ')}
                {event.note && <div className={styles.note}>{event.note}</div>}
                {event.sources.map((s, i) => <div key={i} className={styles.source}>{s}</div>)}
            </td>
        </tr>
    );
};

const PersonDetail: React.FC<{ data: GedcomData; person: GedPerson; onPick: (id: string) => void }> = ({ data, person, onPick }) => {
    const { t } = useTranslation();
    const link = (p: GedPerson | undefined, id: string) => (
        <button type="button" key={id} className={styles.relButton} onClick={() => onPick(id)} disabled={!p}>{p?.name || id}</button>
    );
    const parentFam = person.famc.map(id => data.families.get(id)).find(Boolean);
    const spouses = spousesOf(data, person);
    return (
        <section className={styles.detail}>
            <h3 className={styles.detailName}>{person.name || person.id}</h3>
            {person.names.length > 1 && <div className={styles.note}>{person.names.slice(1).join(' / ')}</div>}
            <div className={styles.note}>
                {[person.sex && t(`preview.hobbyData.ged.sex.${person.sex}`, { defaultValue: person.sex }), person.id].filter(Boolean).join(' · ')}
            </div>
            {person.events.length > 0 && (
                <table className="vw-table">
                    <thead>
                        <tr>
                            <th>{t('preview.hobbyData.ged.eventCol')}</th>
                            <th>{t('preview.hobbyData.ged.dateCol')}</th>
                            <th>{t('preview.hobbyData.ged.placeCol')}</th>
                        </tr>
                    </thead>
                    <tbody>{person.events.map((e, i) => <EventRow key={i} event={e} />)}</tbody>
                </table>
            )}
            {person.notes.map((n, i) => <p key={i} className={styles.noteText}>{n}</p>)}
            {parentFam && (
                <div className={styles.relations}>
                    <span className={styles.relLabel}>{t('preview.hobbyData.ged.parents')}</span>
                    {[parentFam.husb, parentFam.wife].filter(Boolean).map(id => link(data.byId.get(id), id))}
                </div>
            )}
            {spouses.length > 0 && (
                <div className={styles.relations}>
                    <span className={styles.relLabel}>{t('preview.hobbyData.ged.spouses')}</span>
                    {spouses.map(s => link(s, s.id))}
                </div>
            )}
            {person.fams.map(fid => data.families.get(fid)).filter((f): f is NonNullable<typeof f> => Boolean(f) && (f?.chil.length ?? 0) > 0).map(f => (
                <div key={f.id} className={styles.relations}>
                    <span className={styles.relLabel}>{t('preview.hobbyData.ged.children')}</span>
                    {f.chil.map(id => link(data.byId.get(id), id))}
                </div>
            ))}
        </section>
    );
};

export default GenealogyPreview;
