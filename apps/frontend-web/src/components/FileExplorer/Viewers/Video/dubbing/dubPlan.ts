/**
 * The pure part of a dub (chat-features-2026-10-22.md I4): how fast a line is
 * asked to be read, when each line begins, and what of the dub is to sound
 * from where the playhead is. What fetches and what plays are
 * `useDubbing` and `dubPlayback`.
 *
 * The numbers are those the prototype measured
 * (dubbing-prototype-2026-10-24.md): the voice's `speed` does not shorten a
 * line in proportion (1.3 asked gave about 1.24 heard), so the speed asked is
 * worked from what is heard, never above 1.3; and a line that still does not
 * fit its room is let run on, the next one starting after it. A dub that has
 * fallen behind catches up (dub-catch-up-2026-10-24.md): the lines after a
 * late one are read to the time left them after the lateness, and faster than
 * 1.3 as far as the lateness goes, to [`CATCH_UP_SPEED`].
 */

/** The smallest pause kept between two dubbed lines, in seconds (the server's `DUB_GAP`). */
export const DUB_GAP = 0.15;
/** The fastest the voice is asked to read a line that is on time. */
export const MAX_ASKED_SPEED = 1.3;
/** The fastest it is asked to read when the dub is behind by [`CATCH_UP_LAG`] or more (1.6 asked is about 1.5 heard). */
export const CATCH_UP_SPEED = 1.6;
/** How far behind (seconds) the dub is when the voice is asked for all of [`CATCH_UP_SPEED`]. */
export const CATCH_UP_LAG = 1.0;
/** A line is never read to less than this part of its room, however late the dub is. */
export const MIN_ROOM_SHARE = 0.4;
/** Of the speed asked above 1, how much is heard (1.3 asked, 1.24 heard). */
export const SPEED_GAIN = 0.8;
/** How far ahead of the playhead lines are put to sound, in seconds. */
export const SCHEDULE_AHEAD = 20;

/** The speed heard when `asked` is asked of the voice. */
export const heardSpeed = (asked: number): number => (asked <= 1 ? asked : 1 + (asked - 1) * SPEED_GAIN);

/** The fastest to ask for a line that starts `lag` seconds late: [`MAX_ASKED_SPEED`] on time, up to [`CATCH_UP_SPEED`] at [`CATCH_UP_LAG`]. */
export const speedLimit = (lag: number): number =>
    MAX_ASKED_SPEED + (CATCH_UP_SPEED - MAX_ASKED_SPEED) * Math.min(1, Math.max(0, lag) / CATCH_UP_LAG);

/**
 * The speed to ask for a line that is `natural` seconds long in a room of
 * `room` seconds: 1 when it fits, else what should make it fit, at most
 * `limit` ([`MAX_ASKED_SPEED`] unless the dub is late), to a hundredth.
 */
export const askedSpeed = (natural: number, room: number, limit = MAX_ASKED_SPEED): number => {
    if (!(natural > room) || !(room > 0)) return 1;
    const asked = 1 + (natural / room - 1) / SPEED_GAIN;
    return Math.round(Math.min(limit, asked) * 100) / 100;
};

/** A line read: its sound's length and the speed it was asked at. */
export interface Reading {
    length: number;
    asked: number;
}

/**
 * A line fitted to its room: read once; read again faster when it is longer
 * than the room, and kept as it comes the second time (a third reading would
 * gain a little and cost a cue's time). `read` makes the sound of the text at
 * a speed and says its length.
 *
 * `lag` is how late the line would start (the lines before it ran on): it is
 * to end by the time the next line is due, so the room it gets is what is left
 * after the lag (not less than [`MIN_ROOM_SHARE`] of it), and a late dub is
 * let read faster ([`speedLimit`]). That is how it catches up.
 */
export const fitLine = async <T extends { length: number }>(
    room: number,
    read: (asked: number) => Promise<T>,
    lag = 0,
): Promise<{ sound: T; asked: number }> => {
    const first = await read(1);
    const budget = Math.max(room - Math.max(0, lag), room * MIN_ROOM_SHARE);
    const asked = askedSpeed(first.length, budget, speedLimit(lag));
    if (asked <= 1) return { sound: first, asked: 1 };
    return { sound: await read(asked), asked };
};

/**
 * How late a line due at `start` would begin after the `previous` lines (in
 * order, each with its start and the length of its sound), seconds, 0 when
 * the one before it is done by then.
 */
export const lagBefore = (previous: readonly { start: number; length: number }[], start: number, gap = DUB_GAP): number => {
    const placed = placeLines(previous, gap);
    const last = placed[placed.length - 1];
    return last ? Math.max(0, last.end + gap - start) : 0;
};

/** Where a line goes: when it begins, how late that is against its cue, when it ends. */
export interface Placed {
    begin: number;
    delay: number;
    end: number;
}

/**
 * The beginnings of lines read in order: a line begins at its cue's start,
 * or, when the one before it is still going, a pause after that one ends.
 * The delay is what that costs and is gone when a gap lets it be.
 */
export const placeLines = (lines: readonly { start: number; length: number }[], gap = DUB_GAP): Placed[] => {
    let clock = Number.NEGATIVE_INFINITY;
    return lines.map((line) => {
        const begin = Math.max(line.start, clock + gap);
        const end = begin + line.length;
        clock = end;
        return { begin, delay: begin - line.start, end };
    });
};

/** A sound to be played at a place of the film's time line. */
export interface Timed {
    key: string;
    /** Where it begins, in the film's seconds. */
    begin: number;
    length: number;
}

/** What of a sound is to start now: where in the film it begins and how far into the sound that is. */
export interface Due {
    key: string;
    /** The film's second it starts at (the playhead for one already going). */
    at: number;
    /** Seconds into the sound. */
    offset: number;
}

/**
 * The sounds to put on the clock for a playhead at `time`: those that end
 * after it and begin within `ahead` seconds of it, a sound already going
 * from the point the playhead is at.
 */
export const dueSounds = (sounds: readonly Timed[], time: number, ahead = SCHEDULE_AHEAD): Due[] => {
    const due: Due[] = [];
    for (const sound of sounds) {
        if (sound.begin + sound.length <= time || sound.begin > time + ahead) continue;
        const offset = Math.max(0, time - sound.begin);
        due.push({ key: sound.key, at: sound.begin + offset, offset });
    }
    return due;
};

/** When on the audio clock a film second sounds, for a playhead that was at `anchorFilm` when the clock read `anchorClock`, at `rate`. */
export const clockAt = (film: number, anchorFilm: number, anchorClock: number, rate: number): number =>
    anchorClock + (film - anchorFilm) / Math.max(rate, 0.0625);

/** The minute a film second is in, for instrumentals made `segmentSeconds` at a time. */
export const segmentOf = (film: number, segmentSeconds: number): number => Math.max(0, Math.floor(film / segmentSeconds));
