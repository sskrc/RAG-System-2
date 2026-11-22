import React, { useContext, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Code2, Download, Eye, FolderInput, Monitor, MessageSquarePlus, Play, Send, Smartphone, Square, Tablet, Trash2, X } from 'lucide-react';
import type { ChatWorkspaceProps } from '../../chat/chatWorkspace';
import { useSimulationHtml } from '../../chat/useSimulationHtml';
import { useChatHost } from '../../chat/chatHost';
import { chatErrorMessage, useChatTransport } from '../../chat/chatTransport';
import { ChatSessionIdContext } from '../../chat/attachmentUrls';
import SandboxFrame from '../../chat/ui/SandboxFrame';
import SelectMenu from '../../chat/ui/SelectMenu';
import { CodeBlock } from '../../chat/CodeBlock';
import { HostPart } from '../../chat/partScope';
import { markRun } from '../../chat/simulationReviewed';
import { controls } from '../../chat/chatControls';
import DesignCanvas, { VIEWPORT_WIDTHS, type Viewport } from './DesignCanvas';
import DesignSystemPicker from './DesignSystemPicker';
import { collectDesigns, type DesignVersion } from './designVersions';
import { commentMessage, type DesignComment } from './designComments';
import type { DesignTarget } from './designTarget';
import styles from './DesignWorkspace.module.css';

type View = 'canvas' | 'run' | 'code';

const VIEWPORT_ICONS = { desktop: Monitor, tablet: Tablet, mobile: Smartphone } as const;

/** What a new design conversation offers to start from: a click sends it. */
const STARTERS = ['landing', 'dashboard', 'slides', 'poster', 'app'] as const;

/** The file name a design is saved under on the device. */
const fileNameOf = (title: string): string => {
    const cleaned = Array.from(title, (ch) => (ch.charCodeAt(0) < 0x20 ? '-' : ch)).join('')
        .replace(/[\\/:*?"<>|\s]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
    return `${cleaned || 'design'}.html`;
};

const download = (title: string, html: string) => {
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = fileNameOf(title);
    link.rel = 'noopener';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
};

/**
 * The design page's canvas beside its conversation
 * (design-workspace-2026-11-23.md D4, D5): the designs the conversation made
 * and their versions, drawn without their scripts at the width of a desktop,
 * a tablet or a phone; a run of the page's scripts in the chat's frames when
 * the user asks; the source; saving; comments on the elements; and the
 * design system the conversation is made with.
 */
const DesignWorkspace: React.FC<ChatWorkspaceProps> = ({ sessionId, session, messages, loading, send, notify, onSessionChanged, compact, focus }) => {
    const { t } = useTranslation();
    const designs = useMemo(() => collectDesigns(messages), [messages]);
    const [chosenDesign, setChosenDesign] = useState<string | null>(null);
    const design = designs.find((item) => item.id === chosenDesign) ?? designs[0] ?? null;
    // A version the user chose stays on show; otherwise the newest one is, as it comes.
    const [chosenVersion, setChosenVersion] = useState<string | null>(null);
    const latest = design?.versions[design.versions.length - 1] ?? null;
    const version: DesignVersion | null = design?.versions.find((item) => item.id === chosenVersion) ?? latest;
    const [viewport, setViewport] = useState<Viewport>(compact ? 'mobile' : 'desktop');
    const [view, setView] = useState<View>('canvas');
    const [commenting, setCommenting] = useState(false);
    const [comments, setComments] = useState<DesignComment[]>([]);
    const [draft, setDraft] = useState<{ target: DesignTarget; text: string } | null>(null);
    const page = useSimulationHtml(version?.id ?? '', Boolean(version));
    const { simulationPage, PlacePicker } = useChatHost();
    const transport = useChatTransport();
    const chatSession = useContext(ChatSessionIdContext);
    const [picking, setPicking] = useState(false);

    // Another conversation is another set of designs: what was chosen in this one goes.
    const [shownSession, setShownSession] = useState(sessionId);
    if (shownSession !== sessionId) {
        setShownSession(sessionId);
        setChosenDesign(null);
        setChosenVersion(null);
        setComments([]);
        setDraft(null);
        setView('canvas');
        setCommenting(false);
    }

    // A page the thread's line asked for: its design and that version go on show, on the canvas.
    const [followedFocus, setFollowedFocus] = useState(focus);
    if (followedFocus !== focus) {
        setFollowedFocus(focus);
        const holder = focus ? designs.find((item) => item.versions.some((v) => v.id === focus.id)) : undefined;
        if (focus && holder) {
            setChosenDesign(holder.id);
            setChosenVersion(holder.versions[holder.versions.length - 1].id === focus.id ? null : focus.id);
            setView('canvas');
            setComments([]);
            setDraft(null);
        }
    }

    const chooseDesign = (id: string) => {
        setChosenDesign(id);
        setChosenVersion(null);
        setComments([]);
        setDraft(null);
    };

    const chooseVersion = (id: string) => {
        setChosenVersion(id === latest?.id ? null : id);
        setComments([]);
        setDraft(null);
    };

    const sendComments = () => {
        if (!version || comments.length === 0) return;
        send(commentMessage(version.id, comments));
        setComments([]);
        setCommenting(false);
    };

    const saveToFolder = async (place: string) => {
        setPicking(false);
        if (!version) return;
        try {
            const saved = await transport.saveAttachment(version.id, place, chatSession ?? '');
            notify(t('design.saved', { place: saved.place }));
        } catch (error) {
            notify(t('design.saveFailed', { error: chatErrorMessage(error, t('design.saveFailedUnknown')) }));
        }
    };

    const systemPicker = sessionId && (
        <DesignSystemPicker sessionId={sessionId} chosen={session?.design_system ?? null} onChanged={onSessionChanged} notify={notify} />
    );

    if (!design || !version) {
        return (
            <section className={`${controls.glass} ${styles.workspace}`} aria-label={t('design.canvas')}>
                <div className={styles.empty}>
                    <h3 className={styles.emptyTitle}>{t('design.empty.title')}</h3>
                    <p className={styles.emptyNote}>{t('design.empty.note')}</p>
                    <div className={styles.starters}>
                        {STARTERS.map((starter) => (
                            <button
                                key={starter}
                                type="button"
                                className={controls.secondaryAction}
                                disabled={loading || !sessionId}
                                onClick={() => send(t(`design.starters.${starter}.prompt`))}
                            >
                                {t(`design.starters.${starter}.label`)}
                            </button>
                        ))}
                    </div>
                    <div className={styles.emptySystem}>
                        <span className={controls.fieldLabel}>{t('design.system.label')}</span>
                        {systemPicker}
                    </div>
                </div>
            </section>
        );
    }

    const marked = comments.map((comment) => comment.target.selector);
    return (
        <section className={`${controls.glass} ${styles.workspace}`} aria-label={t('design.canvas')}>
            <div className={styles.toolbar}>
                {designs.length > 1 && (
                    <span className={styles.choice}>
                    <SelectMenu
                        compact
                        ariaLabel={t('design.designChoice')}
                        value={design.id}
                        onChange={chooseDesign}
                        options={designs.map((item) => ({ value: item.id, label: item.title || t('design.untitled') }))}
                    />
                    </span>
                )}
                <span className={styles.choice}>
                <SelectMenu
                    compact
                    ariaLabel={t('design.versionChoice')}
                    value={version.id}
                    onChange={chooseVersion}
                    options={[...design.versions].reverse().map((item) => ({
                        value: item.id,
                        label: item.id === latest?.id ? t('design.versionLatest', { number: item.number }) : t('design.version', { number: item.number }),
                    }))}
                />
                </span>
                <span className={styles.group} role="group" aria-label={t('design.viewport.label')}>
                    {(Object.keys(VIEWPORT_WIDTHS) as Viewport[]).map((width) => {
                        const Icon = VIEWPORT_ICONS[width];
                        const label = t(`design.viewport.${width}`);
                        return (
                            <button
                                key={width}
                                type="button"
                                className={`${controls.iconButton}${viewport === width ? ` ${controls.iconButtonOn}` : ''}`}
                                aria-label={label}
                                title={label}
                                aria-pressed={viewport === width}
                                onClick={() => setViewport(width)}
                            >
                                <Icon size={15} />
                            </button>
                        );
                    })}
                </span>
                <span className={styles.group} role="group" aria-label={t('design.view.label')}>
                    <button
                        type="button"
                        className={`${controls.iconButton}${view === 'canvas' && !commenting ? ` ${controls.iconButtonOn}` : ''}`}
                        aria-label={t('design.view.canvas')}
                        title={t('design.view.canvas')}
                        aria-pressed={view === 'canvas' && !commenting}
                        onClick={() => {
                            setView('canvas');
                            setCommenting(false);
                        }}
                    >
                        <Eye size={15} />
                    </button>
                    <button
                        type="button"
                        className={`${controls.iconButton}${commenting ? ` ${controls.iconButtonOn}` : ''}`}
                        aria-label={t('design.view.comment')}
                        title={t('design.view.comment')}
                        aria-pressed={commenting}
                        onClick={() => {
                            setView('canvas');
                            setCommenting((on) => !on);
                        }}
                    >
                        <MessageSquarePlus size={15} />
                    </button>
                    <button
                        type="button"
                        className={`${controls.iconButton}${view === 'code' ? ` ${controls.iconButtonOn}` : ''}`}
                        aria-label={t('design.view.code')}
                        title={t('design.view.code')}
                        aria-pressed={view === 'code'}
                        onClick={() => {
                            setView(view === 'code' ? 'canvas' : 'code');
                            setCommenting(false);
                        }}
                    >
                        <Code2 size={15} />
                    </button>
                    {simulationPage !== undefined && (
                        <button
                            type="button"
                            className={`${controls.iconButton}${view === 'run' ? ` ${controls.iconButtonOn}` : ''}`}
                            aria-label={view === 'run' ? t('design.view.stop') : t('design.view.run')}
                            title={view === 'run' ? t('design.view.stop') : t('design.view.runNote')}
                            aria-pressed={view === 'run'}
                            onClick={() => {
                                if (view !== 'run') markRun(version.id);
                                setView(view === 'run' ? 'canvas' : 'run');
                                setCommenting(false);
                            }}
                        >
                            {view === 'run' ? <Square size={15} /> : <Play size={15} />}
                        </button>
                    )}
                </span>
                <span className={styles.group}>
                    <button
                        type="button"
                        className={controls.iconButton}
                        aria-label={t('design.download')}
                        title={t('design.download')}
                        disabled={page.status !== 'ready'}
                        onClick={() => page.status === 'ready' && download(version.title || design.title, page.html)}
                    >
                        <Download size={15} />
                    </button>
                    {PlacePicker && (
                        <button
                            type="button"
                            className={controls.iconButton}
                            aria-label={t('design.saveToFolder')}
                            title={t('design.saveToFolder')}
                            onClick={() => setPicking(true)}
                        >
                            <FolderInput size={15} />
                        </button>
                    )}
                </span>
                <span className={styles.spacer} />
                {systemPicker}
            </div>

            {commenting && <p className={styles.hint} role="status">{t('design.commentHint')}</p>}

            <div className={styles.body}>
                {page.status === 'error' && <p className={styles.error} role="status">{t('design.unreadable')}</p>}
                {page.status === 'loading' && <p className={styles.hint}>{t('design.loading')}</p>}
                {page.status === 'ready' && view === 'canvas' && (
                    <DesignCanvas
                        html={page.html}
                        title={version.title || design.title}
                        viewport={viewport}
                        mode={commenting ? 'comment' : 'view'}
                        onPick={(target) => setDraft({ target, text: '' })}
                        marked={marked}
                    />
                )}
                {page.status === 'ready' && view === 'run' && simulationPage !== undefined && (
                    <div className={styles.runStage}>
                        <SandboxFrame
                            src={simulationPage}
                            html={page.html}
                            title={version.title || design.title}
                            className={styles.runFrame}
                        />
                    </div>
                )}
                {page.status === 'ready' && view === 'code' && (
                    <div className={styles.code}>
                        <CodeBlock kind="source">{page.html}</CodeBlock>
                    </div>
                )}
            </div>

            {(draft || comments.length > 0) && (
                <div className={styles.comments}>
                    {comments.map((comment, index) => (
                        <div key={comment.id} className={styles.comment}>
                            <span className={styles.commentIndex}>{index + 1}</span>
                            <span className={styles.commentBody}>
                                <span className={`${controls.ellipsis} ${styles.commentTarget}`}>{comment.target.designId ?? comment.target.selector}{comment.target.excerpt ? ` — ${comment.target.excerpt}` : ''}</span>
                                <span className={styles.commentText}>{comment.text}</span>
                            </span>
                            <button
                                type="button"
                                className={`${controls.iconButton} ${controls.iconButtonDanger}`}
                                aria-label={t('design.comment.remove')}
                                title={t('design.comment.remove')}
                                onClick={() => setComments((all) => all.filter((item) => item.id !== comment.id))}
                            >
                                <Trash2 size={14} />
                            </button>
                        </div>
                    ))}
                    {draft && (
                        <form
                            className={styles.draft}
                            onSubmit={(event) => {
                                event.preventDefault();
                                const text = draft.text.trim();
                                if (!text) return;
                                setComments((all) => [...all, { id: `${Date.now()}-${all.length}`, target: draft.target, text }]);
                                setDraft(null);
                            }}
                        >
                            <span className={`${controls.ellipsis} ${styles.commentTarget}`}>
                                {t('design.comment.on', { target: draft.target.designId ?? draft.target.selector })}
                                {draft.target.excerpt ? ` — ${draft.target.excerpt}` : ''}
                            </span>
                            <span className={styles.draftRow}>
                                <input
                                    // The field opens where the user just pointed: they came to type.
                                    autoFocus
                                    className={`${controls.glassInput} ${styles.draftInput}`}
                                    value={draft.text}
                                    aria-label={t('design.comment.field')}
                                    placeholder={t('design.comment.placeholder')}
                                    onChange={(event) => setDraft({ ...draft, text: event.target.value })}
                                />
                                <button type="submit" className={controls.secondaryAction} disabled={!draft.text.trim()}>{t('design.comment.add')}</button>
                                <button
                                    type="button"
                                    className={controls.iconButton}
                                    aria-label={t('design.comment.cancel')}
                                    title={t('design.comment.cancel')}
                                    onClick={() => setDraft(null)}
                                >
                                    <X size={14} />
                                </button>
                            </span>
                        </form>
                    )}
                    {comments.length > 0 && (
                        <div className={styles.commentActions}>
                            <button type="button" className={controls.primaryAction} disabled={loading} onClick={sendComments}>
                                <Send size={14} />
                                {t('design.comment.send', { count: comments.length })}
                            </button>
                        </div>
                    )}
                </div>
            )}

            {picking && PlacePicker && (
                <HostPart>
                    <PlacePicker
                        isOpen
                        onClose={() => setPicking(false)}
                        pick="folder"
                        icon={<FolderInput size={20} />}
                        title={t('design.saveTitle', { name: fileNameOf(version.title || design.title) })}
                        submitLabel={t('design.saveSubmit')}
                        onPick={(picked) => void saveToFolder(picked.place)}
                    />
                </HostPart>
            )}
        </section>
    );
};

export default DesignWorkspace;
