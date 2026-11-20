// What the chat knows of spoken text: the contract of a `SpeechSource` (which
// an app's `ChatTransport` hands the chat), and the one player's state. They
// are structural types: an app's own player and engine description fit them
// by shape, and the compiler keeps the two in step.

/** Why a text was not read, in the words the screens translate. */
export type SpeechFailure = 'unavailable' | 'busy' | 'voice' | 'failed';

export class SpeechError extends Error {
    constructor(readonly failure: SpeechFailure) {
        super(failure);
        this.name = 'SpeechError';
    }
}

/** A source line a screen must show for the engine (a training set's attribution). */
export interface Credit {
    text: string;
    /** Only an `http(s)://` link is kept. */
    url: string | null;
}

export interface EngineAbout {
    engine: string;
    version: string | null;
    model: string | null;
    license: string | null;
    /** What the screens must show for it. */
    credits: Credit[];
}

export interface Voice {
    id: string;
    name: string;
    /** The language's primary tag (`ja`, `en`). */
    lang: string;
}

/** What a speech engine says of itself. */
export interface SpeechEngine {
    available: boolean;
    about: EngineAbout | null;
    voices: Voice[];
}

export type PlayerStatus = 'idle' | 'loading' | 'playing';

export interface PlayerState {
    status: PlayerStatus;
    /** Who asked for the reading going now (a message). */
    owner: string | null;
    /** Why the last reading stopped short, until the next one starts. */
    failure: SpeechFailure | null;
    /** Whose reading it was, for the one that asked to say so. */
    failedOwner: string | null;
}

export interface Reading {
    owner: string;
    segments: string[];
    voice: string;
    speed: number;
}

/**
 * The one player of spoken text, as the chat uses it. An interface, not the
 * class below: an app that plays speech with a player of its own passes it
 * without taking this module's `AudioPlayer` (a class with private fields only
 * matches itself).
 */
export interface SpeechPlayer {
    subscribe(listener: () => void): () => void;
    getState(): PlayerState;
    /** Reads the pieces in order, in place of a reading going now. Resolves when it ends or is stopped. */
    read(reading: Reading): Promise<void>;
    /** Stops what is going, if anything. */
    stop(): void;
}

/**
 * Where speech comes from: the engine that says what it can do, and the one
 * player that plays what it makes.
 */
export interface SpeechSource {
    fetchEngine(signal?: AbortSignal): Promise<SpeechEngine>;
    player: SpeechPlayer;
}
