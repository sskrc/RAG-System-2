import { describe, expect, it } from 'vitest';
import { AudioPlayer, type PlayerDeps, type Playback } from '../audioPlayer';
import { SpeechError } from '../speechError';
import { MAX_READING_CHARS, MAX_SEGMENT_CHARS, speakable, speechSegments } from '../speechText';

describe('what is read of a message', () => {
    it('leaves code, addresses and the marks Markdown draws with', () => {
        const markdown = [
            '# 見出し',
            '',
            'これは **大事な** 文です。詳しくは [こちら](https://example.com/a) と https://example.org を見てください。',
            '',
            '```python',
            'print("not read")',
            '```',
            '',
            '- 一つ目 `code` です',
            '- 二つ目',
            '| a | b |',
            '|---|---|',
        ].join('\n');
        const text = speakable(markdown);
        for (const gone of ['print', 'example.com', 'example.org', '```', '**', '`code`', '---', '#']) {
            expect(text).not.toContain(gone);
        }
        for (const kept of ['見出し', '大事な', 'こちら', '一つ目', '二つ目']) expect(text).toContain(kept);
    });

    it('takes an unclosed fence to the end', () => {
        expect(speakable('前の文。\n```\nコード\nまだコード')).not.toContain('コード');
        expect(speakable('前の文。\n```\nコード')).toContain('前の文');
    });

    it('cuts at sentence ends, joining short ones and cutting long ones at a comma', () => {
        expect(speechSegments('はい。')).toEqual(['はい。']);
        expect(speechSegments('はい。いいえ。そうです。')).toEqual(['はい。 いいえ。 そうです。']);
        const sentences = speechSegments('あ'.repeat(30) + '。' + 'い'.repeat(30) + '。');
        expect(sentences).toEqual(['あ'.repeat(30) + '。', 'い'.repeat(30) + '。']);
        const long = speechSegments(('あいうえお、'.repeat(60)));
        expect(long.length).toBeGreaterThan(1);
        expect(long.every((piece) => piece.length <= MAX_SEGMENT_CHARS)).toBe(true);
        expect(long.join('')).toBe('あいうえお、'.repeat(60).trim());
    });

    it('has nothing to read of a message of marks and code only', () => {
        expect(speechSegments('```\nonly code\n```')).toEqual([]);
        expect(speechSegments('---\n***')).toEqual([]);
        expect(speechSegments('')).toEqual([]);
    });

    it('stops at the ceiling of a reading', () => {
        const total = speechSegments('あ'.repeat(MAX_READING_CHARS * 2)).join('').length;
        expect(total).toBeLessThanOrEqual(MAX_READING_CHARS);
    });
});

/** A sound that ends when the test says. */
class FakePlayback implements Playback {
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    paused = false;
    constructor(readonly text: string) {}
    play = () => Promise.resolve();
    pause = () => {
        this.paused = true;
    };
    end = () => this.onended?.();
}

const makePlayer = () => {
    const log: string[] = [];
    const sounds: FakePlayback[] = [];
    let inFlight = 0;
    let mostInFlight = 0;
    let failOn: string | null = null;
    const deps: PlayerDeps = {
        synthesize: async (text, voice, speed, signal) => {
            inFlight += 1;
            mostInFlight = Math.max(mostInFlight, inFlight);
            log.push(`make ${text} ${voice} ${speed}`);
            await Promise.resolve();
            inFlight -= 1;
            if (signal.aborted) throw new DOMException('aborted', 'AbortError');
            if (text === failOn) throw new SpeechError('busy');
            return new Blob([text]);
        },
        open: (blob) => {
            const playback = new FakePlayback(String(blob.size));
            sounds.push(playback);
            return { playback, release: () => log.push('release') };
        },
    };
    return { player: new AudioPlayer(deps), log, sounds, mostInFlight: () => mostInFlight, failOn: (text: string) => { failOn = text; } };
};

const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe('the player', () => {
    it('makes the next piece while one plays, one at a time, and ends idle', async () => {
        const { player, log, sounds, mostInFlight } = makePlayer();
        const done = player.read({ owner: 'm1', segments: ['a', 'bb', 'ccc'], voice: 'v', speed: 1 });
        await settle();
        expect(player.getState()).toMatchObject({ status: 'playing', owner: 'm1' });
        // The second is made while the first sounds; the third waits for the second.
        expect(log.filter((line) => line.startsWith('make'))).toEqual(['make a v 1', 'make bb v 1']);
        sounds[0].end();
        await settle();
        expect(log.filter((line) => line.startsWith('make'))).toHaveLength(3);
        sounds[1].end();
        await settle();
        sounds[2].end();
        await done;
        expect(player.getState()).toEqual({ status: 'idle', owner: null, failure: null, failedOwner: null });
        expect(mostInFlight()).toBe(1);
        expect(log.filter((line) => line === 'release')).toHaveLength(3);
    });

    it('stops the one going when another is asked for, so two never sound together', async () => {
        const { player, sounds } = makePlayer();
        const first = player.read({ owner: 'm1', segments: ['a', 'b'], voice: 'v', speed: 1 });
        await settle();
        const second = player.read({ owner: 'm2', segments: ['c'], voice: 'v', speed: 1 });
        await settle();
        await first;
        expect(sounds[0].paused).toBe(true);
        expect(player.getState()).toMatchObject({ status: 'playing', owner: 'm2' });
        sounds[1].end();
        await second;
        expect(sounds).toHaveLength(2);
        expect(player.getState().status).toBe('idle');
    });

    it('stops on request and says nothing of it', async () => {
        const { player, sounds } = makePlayer();
        const done = player.read({ owner: 'm1', segments: ['a', 'b'], voice: 'v', speed: 1 });
        await settle();
        player.stop();
        await done;
        expect(sounds[0].paused).toBe(true);
        expect(sounds).toHaveLength(1);
        expect(player.getState()).toEqual({ status: 'idle', owner: null, failure: null, failedOwner: null });
    });

    it('says why a piece was not made, and ends idle', async () => {
        const { player, failOn } = makePlayer();
        failOn('a');
        await player.read({ owner: 'm1', segments: ['a'], voice: 'v', speed: 1 });
        expect(player.getState()).toEqual({ status: 'idle', owner: null, failure: 'busy', failedOwner: 'm1' });
        // The next reading starts clean.
        failOn('never');
        const next = player.read({ owner: 'm2', segments: ['b'], voice: 'v', speed: 1 });
        expect(player.getState().failure).toBeNull();
        await settle();
        player.stop();
        await next;
    });

    it('has nothing to do for no pieces', async () => {
        const { player } = makePlayer();
        await player.read({ owner: 'm1', segments: [], voice: 'v', speed: 1 });
        expect(player.getState().status).toBe('idle');
    });
});

describe('the player, where a piece is played as it arrives', () => {
    /** A piece begun by the player: what the test makes of its three moments. */
    class Piece {
        readonly log: string[];
        received!: Promise<void>;
        started!: Promise<void>;
        ended!: Promise<void>;
        private doReceived!: () => void;
        private failReceived!: (error: unknown) => void;
        private doStarted!: () => void;
        private doEnded!: () => void;
        stopped = false;
        constructor(readonly text: string, log: string[]) {
            this.log = log;
            this.received = new Promise((resolve, reject) => { this.doReceived = resolve; this.failReceived = reject; });
            this.started = new Promise((resolve) => { this.doStarted = resolve; });
            this.ended = new Promise((resolve) => { this.doEnded = resolve; });
        }
        receive = () => this.doReceived();
        fail = (failure: 'busy' | 'failed') => this.failReceived(new SpeechError(failure));
        start = () => this.doStarted();
        end = () => this.doEnded();
        // As the real one: a stop ends what is waited for, and says nothing of it.
        stop = () => {
            this.stopped = true;
            this.doReceived();
            this.doEnded();
        };
    }

    const makeStreamed = (ready = true) => {
        const log: string[] = [];
        const pieces: Piece[] = [];
        const synthesized: string[] = [];
        const deps: PlayerDeps = {
            synthesize: async (text) => {
                synthesized.push(text);
                return new Blob([text]);
            },
            open: () => ({ playback: new FakePlayback('x'), release: () => undefined }),
            stream: {
                ready: () => {
                    log.push('ready');
                    return ready;
                },
                begin: (text) => {
                    log.push(`begin ${text}`);
                    const piece = new Piece(text, log);
                    pieces.push(piece);
                    return piece;
                },
            },
        };
        return { player: new AudioPlayer(deps), log, pieces, synthesized };
    };

    it('makes the output ready in the click, begins a piece, and the next when the bytes of this one are all here', async () => {
        const { player, log, pieces } = makeStreamed();
        const done = player.read({ owner: 'm1', segments: ['a', 'bb', 'ccc'], voice: 'v', speed: 1 });
        // Before anything is waited for.
        expect(log).toEqual(['ready', 'begin a']);
        expect(player.getState().status).toBe('loading');
        await settle();
        // The first sound is the first bytes' and not the whole piece's.
        pieces[0].start();
        await settle();
        expect(player.getState()).toMatchObject({ status: 'playing', owner: 'm1' });
        expect(log).toEqual(['ready', 'begin a']);
        // The next is asked for when this one's bytes are all here, while it still plays.
        pieces[0].receive();
        await settle();
        expect(log).toEqual(['ready', 'begin a', 'begin bb']);
        pieces[1].receive();
        await settle();
        expect(log, 'not before the one before it is all received').toEqual(['ready', 'begin a', 'begin bb']);
        pieces[0].end();
        await settle();
        expect(log.at(-1), 'the third, once the second is received and the first has played').toBe('begin ccc');
        pieces[1].end();
        pieces[2].receive();
        pieces[2].end();
        await done;
        expect(player.getState()).toEqual({ status: 'idle', owner: null, failure: null, failedOwner: null });
    });

    it('stops every piece that was begun on a stop, and says nothing of it', async () => {
        const { player, pieces } = makeStreamed();
        const done = player.read({ owner: 'm1', segments: ['a', 'b'], voice: 'v', speed: 1 });
        await settle();
        pieces[0].receive();
        await settle();
        expect(pieces).toHaveLength(2);
        player.stop();
        await done;
        expect(pieces.every((piece) => piece.stopped)).toBe(true);
        expect(player.getState()).toEqual({ status: 'idle', owner: null, failure: null, failedOwner: null });
    });

    it('says why a piece failed, stops the others, and the next reading starts clean', async () => {
        const { player, pieces } = makeStreamed();
        const done = player.read({ owner: 'm1', segments: ['a', 'b'], voice: 'v', speed: 1 });
        await settle();
        pieces[0].receive();
        await settle();
        pieces[1].fail('busy');
        pieces[0].end();
        await done;
        expect(player.getState()).toEqual({ status: 'idle', owner: null, failure: 'busy', failedOwner: 'm1' });
        expect(pieces.every((piece) => piece.stopped || piece === pieces[0])).toBe(true);
        const next = player.read({ owner: 'm2', segments: ['c'], voice: 'v', speed: 1 });
        expect(player.getState().failure).toBeNull();
        await settle();
        player.stop();
        await next;
    });

    it('makes the pieces whole and plays them from files where the output cannot play as it arrives', async () => {
        const { player, log, synthesized } = makeStreamed(false);
        const done = player.read({ owner: 'm1', segments: ['a'], voice: 'v', speed: 1 });
        await settle();
        expect(log).toEqual(['ready']);
        expect(synthesized).toEqual(['a']);
        player.stop();
        await done;
    });
});
