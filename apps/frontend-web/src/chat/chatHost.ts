import { createContext, useContext, type ComponentType, type ReactNode } from 'react';
import type { ChatJobKind, ChatJob } from './types/chatJobs.generated';
import type { ApprovalCard } from './types/hostTools.generated';
import type { ChatToolInfo } from './types/chatTools.generated';
import type { OpenPanels } from './openPanels';
import type { AppFile, ChatAttachment, PendingOperation, ToolTraceItem } from './chatTypes';

/**
 * What the chat asks of the app it sits in (ai-router-2026-11-01.md, F1;
 * chat-product-split-2026-11-07.md, G9).
 *
 * The chat draws a conversation and nothing else. What it needs of the app
 * around it comes through here, so the chat reads none of the app directly
 * and any app can hold it: who is signed in, what the app lets a turn do, how
 * it draws its own cards and names its own tools. Those are plain values every
 * app has (the tests' `standaloneChatHost` holds the ones of an app that says nothing).
 *
 * The rest are the app's pieces, and an app gives the ones it has: a viewer of
 * its files, a picture of one, a place where it lists them, a picker of a place,
 * the jobs it follows, a layer its Back button closes. Each is optional, and
 * the chat offers nothing that needs one the app did not give: without a
 * viewer, a file the answer pointed at is its name, kind and size, and a click
 * on it opens nothing; without a picker, a file of the conversation cannot be
 * saved into the app and a question that asks for a place is answered in
 * words. An app with no files at all gives none of them, and the chat is the
 * conversation, the composer, the cards and the voice.
 *
 * A file of the app's is named to the chat by its own tool, by an id of the
 * app's (`AppFile`), and that row is what the chat hands back to these pieces.
 * `packageBoundary.test.ts` keeps the package from reaching past the door (it
 * imports nothing of the app).
 *
 * Components and plain values only, no hooks: a host built from hooks lives
 * in the component that provides it, and this is what it hands over.
 */

/** Who is using the chat: the avatar's look, and the key the choices are kept under (the app's id of the user). */
export interface ChatHostUser {
    id: string;
    isAdmin: boolean;
}

/** A job the chat started, as the app learns of it before the server says more. */
export type JobSeed = Partial<ChatJob> & { id: string; kind: ChatJobKind };

/**
 * What the chat asks of the app that follows its jobs; the chat starts none itself, it hands them over.
 * How far they got is not here but in `ChatHostJobListContext`: it changes with every step of every job,
 * and the host is read by every row of the conversation.
 */
export interface ChatHostJobs {
    /** Follow a job the chat started. `downloaded`: never fetch its output here (a job of a conversation opened again). */
    track: (seed: JobSeed, options?: { downloaded?: boolean }) => void;
    /**
     * The server's record of a job: `gone` when it has none (it restarted, or
     * the job expired). Rejects when the server cannot be reached; ask again later.
     */
    look: (id: string) => Promise<ChatJob | 'gone'>;
}

/** The app's viewer of a file of its own, laid over the chat. */
export interface ChatFilePreviewProps {
    /** The file, as the app's tool named it: the viewer finds the app's own record of it by its id (or a field of its own in the row). */
    file: AppFile;
    onClose: () => void;
    onPrev?: () => void;
    onNext?: () => void;
    hasPrev: boolean;
    hasNext: boolean;
}

/**
 * The app's viewer of a file of the conversation (an attachment, a file a tool
 * or a job made), laid over the chat (chat-attachment-viewer-2026-11-24.md).
 * The chat says where its bytes are (`url`: the conversation's URL of it, or
 * the app's for a file of the app's, `appFileId`), since only the chat knows
 * which conversation (and which share link) it is read through.
 */
export interface ChatAttachmentPreviewProps {
    attachment: ChatAttachment;
    url: string;
    onClose: () => void;
    onPrev?: () => void;
    onNext?: () => void;
    hasPrev: boolean;
    hasNext: boolean;
    /**
     * The sound's place in the chat's player that opened the viewer (chat-mini-player-seamless-2026-12-15.md): the
     * app's player goes on from there, playing if it was, and gives its place back to `onLeave` when it closes.
     * An app whose viewer does not take it over leaves it (the sound then starts again there).
     */
    playback?: ChatPlayback;
}

/** Where the chat's player was in a sound, handed to the app's viewer and back. */
export interface ChatPlayback {
    seconds: number;
    playing: boolean;
    onLeave: (at: { seconds: number; playing: boolean }) => void;
}

/** A picture of a file of the app's (a thumbnail), in a square of `size` pixels: the app's own, or an icon of its own when it has none. */
export interface ChatFileThumbnailProps {
    file: AppFile;
    size: number;
}

/**
 * A place in the app chosen by the user: where a file of the conversation is
 * saved, or the answer to a question that asks for one (`ask_user`'s `pick`).
 * `place` is the app's own name of it, which the chat sends back as it is (to
 * the transport's `saveAttachment`, or in the question's answer).
 */
export interface ChatPlacePickerProps {
    isOpen: boolean;
    onClose: () => void;
    /** What may be chosen: a place to put something in (a notebook, a channel), or a file (those only open). */
    pick: 'folder' | 'file';
    icon?: ReactNode;
    title: ReactNode;
    submitLabel: ReactNode;
    onPick: (picked: { place: string }) => void;
}

/** What the app's dialog of a conversation's links is given (`ChatHost.ShareDialog`). */
export interface ChatShareDialogProps {
    /** The conversation, by the server's id. */
    sessionId: string;
    /** Its title, as the list shows it. */
    title: string;
    onClose: () => void;
}

/** Something laid over the chat that the app's Back button closes. */
export interface ChatBackLayerProps {
    /** Back (or anything else that took the layer away) closed it: the chat drops what it shows. */
    onBack: () => void;
    /** `close` is for the user closing it by hand: it takes the layer away the way Back does. */
    children: (close: () => void) => ReactNode;
}

/**
 * What an app's own way of drawing a kind of card is given (F4). It draws the
 * card between the header and the buttons, which are the chat's: a card is
 * answered the same way whoever drew it.
 */
export interface ChatCardBodyProps {
    /** The operation as the server sent it. Its own fields (`preview`, `target`, `card.fields`) are what an app's kind draws from. */
    operation: PendingOperation;
    /** The card in the one shape every app's card has (`cardOf`); an app's kind may leave it unread. */
    card: ApprovalCard;
    /** The call's line, for what it said of the operation (`operation_summary`). */
    trace: ToolTraceItem;
    /** Where a fold of this card is kept in `panels` (add a suffix for each fold the card has). */
    panelKey: string;
    panels: OpenPanels;
}

/**
 * The kinds of card an app draws itself, by kind: an operation's `kind`
 * (`delete_note`), or for a card of the app's own tool the `kind` the
 * app gave it (`ApprovalCard::kind`). A kind that is not here is drawn
 * generically from the card's `title`, `summary` and `preview` (`ApprovalCardView`).
 */
export type ChatCardKinds = Readonly<Record<string, ComponentType<ChatCardBodyProps>>>;

/**
 * What an app says of one of its own tools: what it does and the job its card
 * starts (the icon of a call, the bar of a job), and the name it is shown by in
 * each language the app speaks (`labels`). A tool with no label of the language
 * is shown by the name the router sent (its `label`, else the name the model
 * calls it by). `descriptions` is the sentence "what it can do" gives the tool,
 * for the person (not the one the model reads); without one the tool is listed
 * by its name alone. It has no provider: the providers are the chat's built-in
 * tools' (`ToolProvider`), and an app's own tool is none of them (the app gives
 * it or not; it is outside the tool policy's steps).
 */
export interface ChatToolGuideGroup {
    id: string;
    labels: Readonly<Partial<Record<'ja' | 'en', string>>>;
    descriptions?: Readonly<Partial<Record<'ja' | 'en', string>>>;
}

export type ChatHostTool = Omit<ChatToolInfo, 'provider'> & {
    labels?: Readonly<Partial<Record<'ja' | 'en', string>>>;
    descriptions?: Readonly<Partial<Record<'ja' | 'en', string>>>;
    /** Optional guide group for "What it can do": tools sharing an `id` collapse into one section. */
    guideGroup?: ChatToolGuideGroup;
};

/**
 * What an app says of its own tools, by the name the model calls them.
 * AI-Router's own tools are known to the chat (`CHAT_TOOLS`, named by the
 * chat's own words), so an app lists only the tools it offers a turn
 * (`HostToolSpec`), with its own words for them.
 */
export type ChatTools = Readonly<Record<string, ChatHostTool>>;

/**
 * The words an app has for what the chat says in general terms. Each is one
 * sentence in the app's own vocabulary ("Save to the notebook") that replaces the
 * chat's ("Save"); `{{name}}` stands for the file's name, and the others named
 * below for what the chat's own sentence has there. Every one is optional,
 * and one the app leaves out is the chat's own.
 */
export interface ChatHostWords {
    /** The button that saves a file of the conversation into the app (`PlacePicker`). */
    save?: string;
    /** The title of the picker that button opens. */
    saveTitle?: string;
    /** The button on a file's card that shows it where the app lists it (`showInApp`). */
    showInApp?: string;
    /** A question's button that picks a place (`chat.question.pickPlace`). */
    pickPlace?: string;

    /** What goes with a conversation that is deleted, and that what was saved in the app stays (`chat.sessions.deleteFiles`). */
    sessionDeleteFiles?: string;

    // The places a run writes under without asking: the composer's chip, its dialog and the
    // editor of the list (`chat.places.*`). The chat calls them places; an app says what they are.

    /** The chip when no place is chosen (`chat.places.chip`). */
    placesChip?: string;
    /** The chip with `{{count}}` places chosen (`chat.places.chipCount`). */
    placesChipCount?: string;
    /** The chip's hint when none is chosen (`chat.places.chipHint`). */
    placesChipHint?: string;
    /** The chip's hint with the chosen `{{places}}` (`chat.places.chipHintSome`). */
    placesChipHintSome?: string;
    /** The dialog's title (`chat.places.title`). */
    placesTitle?: string;
    /** The dialog's explanation (`chat.places.explain`). */
    placesExplain?: string;
    /** The dialog's warning once a place is chosen (`chat.places.fullWarning`). */
    placesFullWarning?: string;
    /** The name of the list of chosen places (`chat.places.list`). */
    placesList?: string;
    /** The button that opens the picker (`chat.places.pick`). */
    placesPick?: string;
    /** The picker's title (`chat.places.pickTitle`). */
    placesPickTitle?: string;
    /** The field a path is typed in, where the app has no picker (`chat.places.type`). */
    placesType?: string;
    /** The note that places are kept by their path (`chat.places.byPath`). */
    placesByPath?: string;

    // The same places, for a schedule (`chat.schedules.*`).

    /** The schedules dialog's explanation (`chat.schedules.description`). */
    schedulesDescription?: string;
    /** What a schedule does without asking (`chat.schedules.access.explain`). */
    schedulesAccessExplain?: string;
    /** The choice of writing only under the places chosen (`chat.schedules.access.choice.places`). */
    schedulesAccessChoicePlaces?: string;
    /** A schedule's permissions in the list, with its `{{places}}` (`chat.schedules.access.listPlaces`). */
    schedulesAccessListPlaces?: string;
}

/**
 * Where the PlantUML diagrams of an answer are drawn. PlantUML is drawn by a server, and the
 * diagram's text is the address, so what an answer says is sent to that server when the picture
 * loads: the app that holds the chat decides which server there is, if any, and the chat only asks.
 */
export type PlantUmlServer =
    /** The app's settings have not arrived: draw nothing yet, and do not say there is no server. */
    | { status: 'loading' }
    /** Cleared to draw; `url` is the server's address, the encoded diagram goes after it. */
    | { status: 'ready'; url: string }
    /** No server to send a diagram to: the chat shows why, and the source. */
    | { status: 'unavailable'; reason: 'disabled' | 'unconfigured' };

export interface ChatHost {
    user: ChatHostUser | null;
    /** Whether the app lets a turn run with full access (an administrator can take it away). */
    fullAccessEnabled: boolean;
    /** How the app draws its own kinds of approval card; every other kind is drawn generically. */
    cardKinds: ChatCardKinds;
    /** The app's own tools, which the chat draws a call of by what each does. */
    tools: ChatTools;
    /**
     * Where the app serves the page a simulation runs in: the address of the
     * chat's `simulation-host.html` (`assets/` beside this file), which the app
     * puts out with its two files and the policies they need. **No default**:
     * an app that does not serve
     * them gives none, and the chat does not offer to run a simulation (it
     * says so, and still shows the source).
     */
    simulationPage?: string;
    /**
     * The server the diagrams written in PlantUML are drawn by. **No default**: without it the chat draws
     * no PlantUML diagram, says there is no server to send it to, and shows the diagram's source.
     * Even with one, a picture loads by itself only where the chat's image policy
     * allows (`chatImagePolicy.ts`); a server of another origin is a link the reader opens.
     */
    plantUmlServer?: PlantUmlServer;
    /** The app's own words for the buttons its pieces add, in each language the app speaks. Without them the chat says "Save" and "Open in the app". */
    words?: Readonly<Partial<Record<'ja' | 'en', ChatHostWords>>>;

    // The app's pieces: each is the app's to give, and without one the chat offers nothing that needs it.

    /**
     * The jobs the app follows (its own tools start them). Without it the
     * chat follows none: a call's jobs are not drawn, and a job is handed to
     * nobody.
     */
    jobs?: ChatHostJobs;
    /**
     * The app's viewer of its files. Without it a file the answer pointed at
     * opens nothing: its card is its name, kind and size, and no button.
     */
    FilePreview?: ComponentType<ChatFilePreviewProps>;
    /**
     * The app's viewer of a file of the conversation. Without it a picture
     * enlarges in the chat's own lightbox, a score opens in the chat's score
     * viewer, and any other file is its name and size, with no button.
     */
    AttachmentPreview?: ComponentType<ChatAttachmentPreviewProps>;
    /**
     * A picture of a file of the app's. Without it a file's card has the
     * icon of its kind, and a picture or a video is a row, not a tile.
     */
    FileThumbnail?: ComponentType<ChatFileThumbnailProps>;
    /**
     * Keeps the pictures of the thread's files current while it is mounted:
     * one that is made after its card was drawn replaces the icon. `ids` are
     * the files of the app's the thread shows, those of the kind `'folder'`
     * left out (`presentedThumbnailIds`). Without it a picture is as it was
     * first drawn.
     */
    ThumbnailSync?: ComponentType<{ ids: ReadonlySet<string> }>;
    /**
     * Show the app's page of every conversation's files (chat-files-view-2026-12-15.md).
     * Without it the conversation list offers none.
     */
    showFiles?: () => void;
    /** Show a file (of any kind, `'folder'` too) where the app lists them. Without it a file's card has no button for it; the button's words are `words.showInApp`. */
    showInApp?: (file: AppFile) => void;
    /**
     * The app's picker of a place. Without it a file of the conversation
     * cannot be saved into the app from its card (no button), and a question
     * that asks for a place is answered in words.
     */
    PlacePicker?: ComponentType<ChatPlacePickerProps>;
    /**
     * A layer the app's Back button closes, round what the chat lays over
     * itself (a file's viewer, a score). Without it Back is the page's own,
     * and what is laid over the chat closes by its own button.
     */
    BackLayer?: ComponentType<ChatBackLayerProps>;
    /**
     * The app's dialog that makes and lists links to a conversation, which
     * open it read only to whoever has one (chat-share-link-2026-11-22.md).
     * Without it the chat offers no sharing.
     */
    ShareDialog?: ComponentType<ChatShareDialogProps>;
    /**
     * Makes a slide deck of the conversation (`source`: its id) a new design, without the model
     * (pptx-into-design-2026-12-11.md); the new design's id. Without it, or without the work area
     * (`AIChatCore`'s `workspace`), a deck's card has no button for it.
     */
    importDesign?: (sessionId: string, source: string) => Promise<{ id: string }>;
}

/**
 * The jobs the app follows now, beside the host (`ChatHost.jobs`) and not in it: only what draws a job is
 * drawn again when one goes on (project-review-fixes-2026-12-26.md). A row is the chat's own `ChatJob`: an app
 * whose jobs have a type of its own hands over rows of that shape. An app that follows none provides nothing.
 */
export const ChatHostJobListContext = createContext<readonly ChatJob[]>([]);

export const ChatHostContext = createContext<ChatHost | undefined>(undefined);

export const useChatHost = (): ChatHost => {
    const host = useContext(ChatHostContext);
    if (host === undefined) {
        throw new Error('useChatHost must be used within a ChatHostContext.Provider');
    }
    return host;
};
