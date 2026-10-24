// What this browser keeps of reading aloud: the voice chosen and whether the
// chat reads each answer by itself. Per user (as the chat's own choices are,
// chatPreferences.ts, SC-70), and in one store, so the composer's switch, the
// voice menu and every message's button see the same.

export interface SpeechSettings {
    /** The voice's id; null = none chosen (the first of the language's). */
    voice: string | null;
    autoRead: boolean;
}

const key = (name: 'voice' | 'autoRead', uid: number) => `speech.${name}.${uid}`;

const read = (uid: number): SpeechSettings => {
    try {
        return {
            voice: window.localStorage.getItem(key('voice', uid)) || null,
            autoRead: window.localStorage.getItem(key('autoRead', uid)) === 'on',
        };
    } catch {
        return { voice: null, autoRead: false };
    }
};

const write = (name: 'voice' | 'autoRead', uid: number, value: string | null) => {
    try {
        if (value) window.localStorage.setItem(key(name, uid), value);
        else window.localStorage.removeItem(key(name, uid));
    } catch {
        // Private windows and blocked storage: the choice just does not persist.
    }
};

const NONE: SpeechSettings = { voice: null, autoRead: false };

/** The settings of the users this page has seen, and who is looking. */
class SettingsStore {
    private readonly byUser = new Map<number, SpeechSettings>();
    private readonly listeners = new Set<() => void>();

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    /** `uid`'s settings (the same object until they change); nothing for no user. */
    get(uid: number | undefined): SpeechSettings {
        if (uid === undefined) return NONE;
        let settings = this.byUser.get(uid);
        if (!settings) {
            settings = read(uid);
            this.byUser.set(uid, settings);
        }
        return settings;
    }

    private update(uid: number | undefined, next: Partial<SpeechSettings>) {
        if (uid === undefined) return;
        this.byUser.set(uid, { ...this.get(uid), ...next });
        for (const listener of this.listeners) listener();
    }

    setVoice(uid: number | undefined, voice: string | null) {
        if (uid !== undefined) write('voice', uid, voice);
        this.update(uid, { voice });
    }

    setAutoRead(uid: number | undefined, autoRead: boolean) {
        if (uid !== undefined) write('autoRead', uid, autoRead ? 'on' : null);
        this.update(uid, { autoRead });
    }
}

export const speechSettings = new SettingsStore();
