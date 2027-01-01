import React, { useContext, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Check, ChevronLeft, ChevronRight, Code2, Download, Eye, FileDown, FolderInput, Monitor, MessageSquarePlus, Pencil, Play, Printer, Send, SlidersHorizontal, Smartphone, Square, Tablet, Trash2, Undo2, X } from 'lucide-react';
import type { ChatWorkspaceProps } from '../../chat/chatWorkspace';
import { useSimulationHtml } from '../../chat/useSimulationHtml';
import { useChatHost } from '../../chat/chatHost';
import { chatErrorMessage, useChatTransport } from '../../chat/chatTransport';
import { ChatSessionIdContext } from '../../chat/attachmentUrls';
import SandboxFrame from '../../chat/ui/SandboxFrame';
import { documentKey, type PageError } from '../../chat/ui/sandboxMessage';
import SelectMenu from '../../chat/ui/SelectMenu';
import { HostPart } from '../../chat/partScope';
import ConfirmDialog from '../../chat/ui/ConfirmDialog';
import useEventCallback from '../../chat/ui/useEventCallback';
import { markRun } from '../../chat/simulationReviewed';
import { controls } from '../../chat/chatControls';
import DesignCanvas, { VIEWPORT_WIDTHS, type Viewport } from './DesignCanvas';
import { collectDesigns, openingView, type Design, type DesignVersion } from './designVersions';
import { commentMessage, scriptErrorMessage, type DesignComment } from './designComments';
import type { DesignTarget } from './designTarget';
import { tweakControlsOf, withChanges, type TextEdit, type TweakValues } from './designEdits';
import DesignTweaks from './DesignTweaks';
import { exportDesign, saveDesignVersion, type DesignExportFormat } from './designApi';
import { staticDesignDocument } from './designSanitize';
import { useDesignPictures } from './useDesignPictures';
import { pageSizeOf, sheetWidthOf } from './designPaper';
import DesignRun from './DesignRun';
import styles from './DesignWorkspace.module.css';
import { loadTextEditor } from '../FileExplorer/Preview/textEditorModule';

// The explorer's text editor, loaded when the code is first shown (Monaco is large).
const TextEditor = React.lazy(loadTextEditor);
const ignoreEdits = () => undefined;

type View = 'canvas' | 'run' | 'code';

const VIEWPORT_ICONS = { desktop: Monitor, tablet: Tablet, mobile: Smartphone } as const;

/** What a new design conversation offers to start from: a click sends it. */

/** A second edit of the same element keeps the words it had first, so it is found on the page. */
const mergedEdit = (all: readonly TextEdit[], edit: TextEdit): TextEdit => {
    const earlier = all.find((item) => item.selector === edit.selector);
    return earlier ? { ...edit, before: earlier.before } : edit;
};

/** Where the user goes, once they said the unsaved changes may be dropped. */
type Leaving =
    | { to: 'design' | 'version'; id: string }
    | { to: 'focus'; focus: NonNullable<ChatWorkspaceProps['focus']> }
    | { to: 'close' };

const NO_TWEAKS: TweakValues = {};

/**
 * The canvas, drawn with the words typed over so far: it is drawn anew when
 * the user comes back from the code, or once the page's pictures are read, and
 * showed the page before the edits then (feature-gaps-2026-12-28.md). Only
 * then: an edit made on it is on it already, and a new document at each would
 * take the user's place in it. The tweaks are not written in: the canvas sets
 * them on the page's root, where taking them back shows the page's own values.
 */
const EditedCanvas: React.FC<React.ComponentProps<typeof DesignCanvas> & { edits: readonly TextEdit[] }> = ({ html, edits, ...canvas }) => {
    const [drawn, setDrawn] = useState(() => ({ from: html, html: withChanges(html, edits, NO_TWEAKS).html }));
    if (drawn.from !== html) setDrawn({ from: html, html: withChanges(html, edits, NO_TWEAKS).html });
    return <DesignCanvas {...canvas} html={drawn.html} />;
};

/** The name a design is saved under on the device, without its extension. */
const baseNameOf = (title: string): string => {
    const cleaned = Array.from(title, (ch) => (ch.charCodeAt(0) < 0x20 ? '-' : ch)).join('')
        .replace(/[\\/:*?"<>|\s]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
    return cleaned || 'design';
};

const saveOnDevice = (file: Blob, name: string) => {
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.rel = 'noopener';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
};

const download = (title: string, html: string) => saveOnDevice(new Blob([html], { type: 'text/html;charset=utf-8' }), `${baseNameOf(title)}.html`);

/** The forms the export row offers, in its order. */
const EXPORT_FORMATS: readonly DesignExportFormat[] = ['pdf', 'png', 'pptx', 'docx'];

/** The most page errors kept for a run of a design. */
const MAX_SCRIPT_ERRORS = 50;

/**
 * The design area beside its conversation
 * (design-workspace-2026-11-23.md D4, D5): the designs the conversation made
 * and their versions, at the width of a desktop, a tablet or a phone. A design
 * runs as it opens, in the chat's frames, and its scripts' errors are shown and
 * can be sent to the AI (design-scripts-run-2026-12-09.md); comments on the
 * elements, typing over words, the tweaks and printing are done on a copy
 * without scripts (the canvas). A simulation is shown as that copy until the
 * user runs it. The source; saving.
 */
const DesignWorkspace: React.FC<ChatWorkspaceProps> = ({ sessionId, messages, loading, send, notify, compact, focus, reload, onClose }) => {
    const { t } = useTranslation();
    const designs = useMemo(() => collectDesigns(messages), [messages]);
    const [chosenDesign, setChosenDesign] = useState<string | null>(null);
    // Words typed over and the tweak controls' values, until they are kept as a version or dropped.
    const [edits, setEdits] = useState<TextEdit[]>([]);
    const [tweaks, setTweaks] = useState<TweakValues>({});
    const changed = edits.length > 0 || Object.keys(tweaks).length > 0;
    // What they were made on stays on show while there are any: a version the AI made meanwhile took its place,
    // and the changes went onto a page they were not made for (feature-gaps-2026-12-28.md).
    const [changedOn, setChangedOn] = useState<{ design: Design; version: DesignVersion } | null>(null);
    const held = changed ? changedOn : null;
    const design = (held && (designs.find((item) => item.id === held.design.id) ?? held.design))
        ?? designs.find((item) => item.id === chosenDesign) ?? designs[0] ?? null;
    // A version the user chose stays on show; otherwise the newest one is, as it comes.
    const [chosenVersion, setChosenVersion] = useState<string | null>(null);
    const latest = design?.versions[design.versions.length - 1] ?? null;
    const version: DesignVersion | null = held?.version ?? design?.versions.find((item) => item.id === chosenVersion) ?? latest;
    const [viewport, setViewport] = useState<Viewport>(compact ? 'mobile' : 'desktop');
    // A design on paper is laid out at the paper's size: the screen widths do nothing for it (P1).
    const [onPaper, setOnPaper] = useState(false);
    // What is shown, when the user chose: null is the design's own (`home`, below).
    const [view, setView] = useState<View | null>(null);
    // What a click on the canvas does: nothing of the page's (`view`), point at an element, or type over its words.
    const [tool, setTool] = useState<'view' | 'comment' | 'edit'>('view');
    const commenting = tool === 'comment';
    const [startValues, setStartValues] = useState<TweakValues>({});
    const [tweaksOpen, setTweaksOpen] = useState(false);
    const [saving, setSaving] = useState(false);
    // Asked of the user: the changes would go.
    const [leaving, setLeaving] = useState<Leaving | null>(null);
    // Bumped to draw the version again as it was (the edits dropped).
    const [canvasKey, setCanvasKey] = useState(0);
    const [comments, setComments] = useState<DesignComment[]>([]);
    const [draft, setDraft] = useState<{ target: DesignTarget; text: string } | null>(null);
    const page = useSimulationHtml(version?.id ?? '', Boolean(version));
    // The conversation's pictures the page names, put in for the canvas and the run (D9).
    const drawn = useDesignPictures(page.status === 'ready' ? page.html : null);
    const { simulationPage, PlacePicker } = useChatHost();
    const home: View = openingView(design?.kind, simulationPage !== undefined);
    const shown: View = view ?? home;
    // The errors of the page running now: a new document is a new frame, and its own errors.
    // The run shows the unsaved changes as the canvas does.
    const runBase = drawn ?? (page.status === 'ready' ? page.html : '');
    const running = shown === 'run';
    const runHtml = useMemo(() => (running && runBase ? withChanges(runBase, edits, tweaks).html : runBase), [running, runBase, edits, tweaks]);
    const runKey = useMemo(() => documentKey(runHtml), [runHtml]);
    // A running design made for paper is laid out at the paper's width: the screen widths do nothing for it (P1).
    const runOnPaper = useMemo(() => runHtml !== '' && (pageSizeOf(runHtml) !== null || sheetWidthOf(runHtml) !== null), [runHtml]);
    const [scriptErrors, setScriptErrors] = useState<{ key: string; list: PageError[] }>({ key: '', list: [] });
    const errors = scriptErrors.key === runKey ? scriptErrors.list : [];
    const [errorsOpen, setErrorsOpen] = useState(false);
    const onPageError = (error: PageError) => setScriptErrors((held) => {
        const list = held.key === runKey ? held.list : [];
        return list.length >= MAX_SCRIPT_ERRORS ? { key: runKey, list } : { key: runKey, list: [...list, error] };
    });
    const [printRequest, setPrintRequest] = useState(0);
    const [exportOpen, setExportOpen] = useState(false);
    const [exporting, setExporting] = useState<DesignExportFormat | null>(null);
    const controlsOf = useMemo(() => (page.status === 'ready' ? tweakControlsOf(page.html) : []), [page]);
    const variableNames = useMemo(() => controlsOf.map((control) => control.name), [controlsOf]);
    /** The design with the unsaved changes: `base` is the page as kept, or with its pictures put in (what leaves the conversation). */
    const currentHtml = (base: string) => withChanges(base, edits, tweaks);
    /** A change is being made on the version on show: it stays there. */
    const holdShown = () => {
        if (design && version) setChangedOn({ design, version });
    };
    // The values the page starts with. A canvas drawn anew has the tweaks on it already: what was read first stays.
    const takeStartValues = useEventCallback((values: TweakValues) => {
        if (Object.keys(tweaks).length === 0) setStartValues(values);
    });
    const dropChanges = () => {
        setEdits([]);
        setTweaks({});
        setCanvasKey((key) => key + 1);
    };
    // The design as the canvas draws it now (the edits and the controls not yet kept too),
    // written out by the server (chat-attachments-documents-office-2026-11-29.md C2).
    const exportAs = async (format: DesignExportFormat) => {
        if (!version || !sessionId || page.status !== 'ready' || exporting) return;
        const html = staticDesignDocument(currentHtml(drawn ?? page.html).html);
        const title = version.title || design?.title || '';
        setExporting(format);
        try {
            const { file, extension } = await exportDesign(sessionId, { html, format, title: baseNameOf(title) });
            saveOnDevice(file, `${baseNameOf(title)}.${extension}`);
        } catch (error) {
            notify(t('design.export.failed', { error: chatErrorMessage(error, t('design.saveFailedUnknown')) }));
        } finally {
            setExporting(null);
        }
    };
    /** Keep the changes as a version; its id and what could not be put in, or null when it was not kept (the user is told why). */
    const keepChanges = async (): Promise<{ id: string; missed: string | null } | null> => {
        if (!version || !sessionId || page.status !== 'ready' || !changed || saving) return null;
        const { html, missed: left } = currentHtml(page.html);
        const missed = left.length > 0 ? t('design.edit.missed', { count: left.length }) : null;
        if (missed) notify(missed);
        setSaving(true);
        try {
            const kept = await saveDesignVersion(sessionId, { source: version.id, html, made: edits.length > 0 ? 'edit' : 'tweaks' });
            setEdits([]);
            setTweaks({});
            setChosenVersion(null);
            setTool('view');
            await reload();
            return { id: kept.id, missed };
        } catch (error) {
            notify(t('design.edit.saveFailed', { error: chatErrorMessage(error, t('design.saveFailedUnknown')) }));
            return null;
        } finally {
            setSaving(false);
        }
    };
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
        setView(null);
        setTool('view');
        setEdits([]);
        setTweaks({});
        setLeaving(null);
    }

    const showFocus = (asked: NonNullable<ChatWorkspaceProps['focus']>) => {
        const holder = designs.find((item) => item.versions.some((v) => v.id === asked.id));
        if (!holder) return;
        setChosenDesign(holder.id);
        setChosenVersion(holder.versions[holder.versions.length - 1].id === asked.id ? null : asked.id);
        setView(null);
        setComments([]);
        setDraft(null);
        setEdits([]);
        setTweaks({});
    };

    // A page the thread's line asked for: its design and that version go on show, on the canvas.
    const [followedFocus, setFollowedFocus] = useState(focus);
    if (followedFocus !== focus) {
        setFollowedFocus(focus);
        // The page being changed is on show already.
        if (focus && !changed) showFocus(focus);
        else if (focus && focus.id !== version?.id) setLeaving({ to: 'focus', focus });
    }

    const chooseDesign = (id: string) => {
        setChosenDesign(id);
        setView(null);
        setChosenVersion(null);
        setComments([]);
        setDraft(null);
        setEdits([]);
        setTweaks({});
    };

    const chooseVersion = (id: string) => {
        setChosenVersion(id === latest?.id ? null : id);
        setComments([]);
        setDraft(null);
        setEdits([]);
        setTweaks({});
    };

    const go = (where: Leaving) => {
        if (where.to === 'design') chooseDesign(where.id);
        else if (where.to === 'version') chooseVersion(where.id);
        else if (where.to === 'focus') showFocus(where.focus);
        else onClose();
    };
    /** Go there; with unsaved changes, once the user says they may go. */
    const leaveTo = (where: Leaving) => {
        if (changed) setLeaving(where);
        else go(where);
    };

    const sendComments = () => {
        if (!version || comments.length === 0) return;
        send(commentMessage(version.id, comments));
        setComments([]);
        setTool('view');
    };

    const saveToFolder = async (place: string) => {
        setPicking(false);
        if (!version) return;
        // The file is written from a kept version, so the changes are kept as one first: what is saved is what is on show.
        const kept = changed ? await keepChanges() : { id: version.id, missed: null };
        if (!kept) return;
        try {
            const saved = await transport.saveAttachment(kept.id, place, chatSession ?? '');
            notify([t('design.saved', { place: saved.place }), kept.missed].filter(Boolean).join(' '));
        } catch (error) {
            notify(t('design.saveFailed', { error: chatErrorMessage(error, t('design.saveFailedUnknown')) }));
        }
    };

    const closeButton = (
        <button type="button" className={controls.iconButton} aria-label={t('design.close')} title={t('design.close')} onClick={() => leaveTo({ to: 'close' })}>
            <X size={15} />
        </button>
    );

    // The area opens only with a page; for the moment a conversation is changing, nothing.
    if (!design || !version) return null;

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
                        onChange={(id) => { if (id !== design.id) leaveTo({ to: 'design', id }); }}
                        options={designs.map((item) => ({ value: item.id, label: item.title || t('design.untitled') }))}
                    />
                    </span>
                )}
                {design.versions.length > 1 && (() => {
                    // The versions are stepped through, as the other tools are clicked
                    // (design-canvas-paper-and-preview-2026-11-23.md P3).
                    const at = design.versions.findIndex((item) => item.id === version.id);
                    const isLatest = version.id === latest?.id;
                    return (
                        <span className={styles.versions} role="group" aria-label={t('design.versionChoice')}>
                            <button
                                type="button"
                                className={controls.iconButton}
                                aria-label={t('design.versionOlder')}
                                title={t('design.versionOlder')}
                                disabled={at <= 0}
                                onClick={() => leaveTo({ to: 'version', id: design.versions[at - 1].id })}
                            >
                                <ChevronLeft size={15} />
                            </button>
                            <span
                                className={isLatest ? styles.versionLabel : `${styles.versionLabel} ${styles.versionOld}`}
                                title={isLatest ? t('design.versionLatestHint') : t('design.versionOldHint', { latest: latest?.number })}
                            >
                                {t('design.versionOf', { number: version.number, count: design.versions.length })}
                            </span>
                            <button
                                type="button"
                                className={controls.iconButton}
                                aria-label={t('design.versionNewer')}
                                title={t('design.versionNewer')}
                                disabled={isLatest}
                                onClick={() => leaveTo({ to: 'version', id: design.versions[at + 1].id })}
                            >
                                <ChevronRight size={15} />
                            </button>
                        </span>
                    );
                })()}
                {!(shown === 'run' && design.kind === 'design' ? runOnPaper : onPaper) && (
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
                )}
                <span className={styles.group} role="group" aria-label={t('design.view.label')}>
                    <button
                        type="button"
                        className={`${controls.iconButton}${shown === home && tool === 'view' ? ` ${controls.iconButtonOn}` : ''}`}
                        aria-label={t('design.view.canvas')}
                        title={t('design.view.canvas')}
                        aria-pressed={shown === home && tool === 'view'}
                        onClick={() => {
                            setView(null);
                            setTool('view');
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
                            setTool((was) => (was === 'comment' ? 'view' : 'comment'));
                        }}
                    >
                        <MessageSquarePlus size={15} />
                    </button>
                    <button
                        type="button"
                        className={`${controls.iconButton}${tool === 'edit' ? ` ${controls.iconButtonOn}` : ''}`}
                        aria-label={t('design.view.edit')}
                        title={t('design.view.edit')}
                        aria-pressed={tool === 'edit'}
                        onClick={() => {
                            setView('canvas');
                            setTool((was) => (was === 'edit' ? 'view' : 'edit'));
                        }}
                    >
                        <Pencil size={15} />
                    </button>
                    {controlsOf.length > 0 && (
                        <button
                            type="button"
                            className={`${controls.iconButton}${tweaksOpen ? ` ${controls.iconButtonOn}` : ''}`}
                            aria-label={t('design.view.tweaks')}
                            title={t('design.view.tweaks')}
                            aria-pressed={tweaksOpen}
                            onClick={() => {
                                setView('canvas');
                                setTweaksOpen((open) => !open);
                            }}
                        >
                            <SlidersHorizontal size={15} />
                        </button>
                    )}
                    <button
                        type="button"
                        className={`${controls.iconButton}${shown === 'code' ? ` ${controls.iconButtonOn}` : ''}`}
                        aria-label={t('design.view.code')}
                        title={t('design.view.code')}
                        aria-pressed={shown === 'code'}
                        onClick={() => {
                            setView(shown === 'code' ? null : 'code');
                            setTool('view');
                        }}
                    >
                        <Code2 size={15} />
                    </button>
                    {simulationPage !== undefined && (
                        <button
                            type="button"
                            className={`${controls.iconButton}${shown === 'run' ? ` ${controls.iconButtonOn}` : ''}`}
                            aria-label={shown === 'run' ? t('design.view.stop') : t('design.view.run')}
                            title={shown === 'run' ? t('design.view.stopNote') : t('design.view.runNote')}
                            aria-pressed={shown === 'run'}
                            onClick={() => {
                                if (shown !== 'run') markRun(version.id);
                                setView(shown === 'run' ? 'canvas' : 'run');
                                setTool('view');
                            }}
                        >
                            {shown === 'run' ? <Square size={15} /> : <Play size={15} />}
                        </button>
                    )}
                </span>
                {shown === 'run' && errors.length > 0 && (
                    // A running design's script errors (design-scripts-run-2026-12-09.md D5), in the tool row rather
                    // than a box of their own above the page (design-script-errors-in-toolbar-2026-12-15.md): the count
                    // opens the list under the row, and the AI is asked to fix them from here.
                    <span className={styles.group} role="group" aria-label={t('design.scriptErrors.count', { count: errors.length })}>
                        <button
                            type="button"
                            className={`${controls.iconButton} ${styles.scriptErrorsButton}${errorsOpen ? ` ${controls.iconButtonOn}` : ''}`}
                            aria-label={`${t('design.scriptErrors.count', { count: errors.length })}: ${errorsOpen ? t('design.scriptErrors.hide') : t('design.scriptErrors.show')}`}
                            title={t('design.scriptErrors.count', { count: errors.length })}
                            aria-expanded={errorsOpen}
                            onClick={() => setErrorsOpen((open) => !open)}
                        >
                            <AlertTriangle size={15} aria-hidden="true" />
                            <span className={styles.scriptErrorsCount}>{errors.length}</span>
                        </button>
                        <button
                            type="button"
                            className={controls.iconButton}
                            aria-label={t('design.scriptErrors.send')}
                            title={t('design.scriptErrors.send')}
                            disabled={loading}
                            onClick={() => {
                                send(scriptErrorMessage(version.id, errors));
                                setScriptErrors({ key: runKey, list: [] });
                            }}
                        >
                            <Send size={15} />
                        </button>
                    </span>
                )}
                <span className={styles.group}>
                    <button
                        type="button"
                        className={controls.iconButton}
                        aria-label={t('design.download')}
                        title={t('design.download')}
                        disabled={page.status !== 'ready'}
                        // The file on the device carries its pictures: chat:<id> means nothing outside the conversation.
                        onClick={() => page.status === 'ready' && download(version.title || design.title, currentHtml(drawn ?? page.html).html)}
                    >
                        <Download size={15} />
                    </button>
                    <button
                        type="button"
                        className={controls.iconButton}
                        aria-label={t('design.export.open')}
                        title={t('design.export.open')}
                        aria-pressed={exportOpen}
                        disabled={page.status !== 'ready' || !sessionId}
                        onClick={() => setExportOpen((open) => !open)}
                    >
                        <FileDown size={15} />
                    </button>
                    <button
                        type="button"
                        className={controls.iconButton}
                        aria-label={t('design.print')}
                        title={t('design.printNote')}
                        disabled={page.status !== 'ready'}
                        onClick={() => {
                            setView('canvas');
                            setPrintRequest((count) => count + 1);
                        }}
                    >
                        <Printer size={15} />
                    </button>
                    {PlacePicker && (
                        <button
                            type="button"
                            className={controls.iconButton}
                            aria-label={t('design.saveToFolder')}
                            // The server keeps no version while an answer is written, and the changes need one.
                            title={changed && loading ? t('design.saveToFolderBusy') : t('design.saveToFolder')}
                            disabled={saving || (changed && (loading || page.status !== 'ready'))}
                            onClick={() => setPicking(true)}
                        >
                            <FolderInput size={15} />
                        </button>
                    )}
                </span>
                <span className={styles.spacer} />
                {closeButton}
            </div>

            {exportOpen && (
                <div className={styles.exportRow} role="group" aria-label={t('design.export.open')}>
                    <span className={styles.hint}>{exporting ? t('design.export.working', { format: exporting.toUpperCase() }) : t('design.export.hint')}</span>
                    {EXPORT_FORMATS.map((format) => (
                        <button
                            key={format}
                            type="button"
                            className={controls.secondaryAction}
                            disabled={exporting !== null}
                            title={t(`design.export.${format}`)}
                            onClick={() => { void exportAs(format); }}
                        >
                            {format.toUpperCase()}
                        </button>
                    ))}
                </div>
            )}
            {commenting && <p className={styles.hint} role="status">{t('design.commentHint')}</p>}
            {tool === 'edit' && <p className={styles.hint} role="status">{t('design.edit.hint')}</p>}
            {changed && (
                <div className={styles.pending} role="status">
                    <span className={styles.pendingText}>{t('design.edit.pending', { edits: edits.length, tweaks: Object.keys(tweaks).length })}</span>
                    <button type="button" className={controls.secondaryAction} disabled={saving} onClick={dropChanges}>
                        <Undo2 size={14} />
                        {t('design.edit.drop')}
                    </button>
                    <button type="button" className={controls.primaryAction} disabled={saving || loading} onClick={() => void keepChanges()}>
                        <Check size={14} />
                        {t('design.edit.keep')}
                    </button>
                </div>
            )}

            {shown === 'run' && errors.length > 0 && errorsOpen && (
                <ol className={styles.scriptErrorList} aria-label={t('design.scriptErrors.count', { count: errors.length })}>
                    {errors.map((error, index) => (
                        // The list only grows, in the order the page said them: the place is the key.
                        <li key={index}><code className={styles.scriptErrorCode}>{error.message}</code></li>
                    ))}
                </ol>
            )}

            <div className={styles.body}>
                {page.status === 'error' && <p className={styles.error} role="status">{t('design.unreadable')}</p>}
                {page.status === 'loading' && <p className={styles.loading} role="status">{t('design.loading')}</p>}
                {page.status === 'ready' && shown === 'canvas' && (
                    <div className={styles.canvasRow}>
                        <EditedCanvas
                            key={`${version.id}:${canvasKey}`}
                            html={drawn ?? page.html}
                            edits={edits}
                            printRequest={printRequest}
                            title={version.title || design.title}
                            viewport={viewport}
                            mode={tool}
                            onPick={(target) => setDraft({ target, text: '' })}
                            marked={marked}
                            onEdit={(edit) => {
                                holdShown();
                                setEdits((all) => [...all.filter((item) => item.selector !== edit.selector), mergedEdit(all, edit)]);
                            }}
                            onNotEditable={() => notify(t('design.edit.notWords'))}
                            tweaks={tweaks}
                            variables={variableNames}
                            onVariables={takeStartValues}
                            onPaper={setOnPaper}
                        />
                        {tweaksOpen && controlsOf.length > 0 && (
                            <DesignTweaks
                                controls={controlsOf}
                                values={{ ...startValues, ...tweaks }}
                                onChange={(name, value) => {
                                    holdShown();
                                    setTweaks((all) => ({ ...all, [name]: value }));
                                }}
                                onReset={() => setTweaks({})}
                            />
                        )}
                    </div>
                )}
                {page.status === 'ready' && shown === 'run' && simulationPage !== undefined && (design.kind === 'design' ? (
                    <DesignRun
                        src={simulationPage}
                        html={runHtml}
                        title={version.title || design.title}
                        viewport={viewport}
                        onPageError={onPageError}
                    />
                ) : (
                    <div className={styles.runStage}>
                        <SandboxFrame
                            src={simulationPage}
                            html={runHtml}
                            title={version.title || design.title}
                            className={styles.runFrame}
                            onPageError={onPageError}
                        />
                    </div>
                ))}
                {page.status === 'ready' && shown === 'code' && (
                    <div className={styles.code}>
                        {/* The page as it is kept, or would be with the changes (not with the pictures put in), read-only: a change is made by the model or on
                            the canvas (design-code-view-editor-2026-12-15.md). The canvas and the run are its preview. */}
                        <React.Suspense fallback={<p className={styles.loading} role="status">{t('design.loading')}</p>}>
                            <TextEditor
                                key={version.id}
                                value={currentHtml(page.html).html}
                                onChange={ignoreEdits}
                                filename="design.html"
                                readOnly
                                offerPreview={false}
                            />
                        </React.Suspense>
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

            <ConfirmDialog
                isOpen={leaving !== null}
                onClose={() => setLeaving(null)}
                onConfirm={() => {
                    setLeaving(null);
                    if (leaving) go(leaving);
                }}
                icon={<AlertTriangle size={24} />}
                title={t('design.leave.title')}
                message={t('design.leave.message')}
                confirmLabel={t('design.leave.confirm')}
                cancelLabel={t('design.leave.cancel')}
            />

            {picking && PlacePicker && (
                <HostPart>
                    <PlacePicker
                        isOpen
                        onClose={() => setPicking(false)}
                        pick="folder"
                        icon={<FolderInput size={20} />}
                        title={t('design.saveTitle', { name: `${baseNameOf(version.title || design.title)}.html` })}
                        submitLabel={t('design.saveSubmit')}
                        onPick={(picked) => void saveToFolder(picked.place)}
                    />
                </HostPart>
            )}
        </section>
    );
};

export default DesignWorkspace;
