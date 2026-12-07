import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { noteName, type Bank, type BankSample, type BankZone } from './audioExtra/bankModel';
import { clipFrames, type PcmClip } from './audioExtra/pcm';
import styles from './BankKeyboard.module.css';

interface BankKeyboardProps {
    bank: Bank;
}

const BLACK = new Set([1, 3, 6, 8, 10]);
const MAX_LAYERS = 4;
const RELEASE = 0.25;
const MIN_RATE = 8000;

const isBlack = (n: number) => BLACK.has(n % 12);

function toBuffer(ctx: AudioContext, clip: PcmClip): AudioBuffer {
    const k = clip.sampleRate < MIN_RATE ? Math.ceil(MIN_RATE / clip.sampleRate) : 1;
    const buf = ctx.createBuffer(clip.channels.length, Math.max(1, clipFrames(clip) * k), clip.sampleRate * k);
    clip.channels.forEach((ch, c) => {
        const dst = buf.getChannelData(c);
        if (k === 1) dst.set(ch);
        else for (let i = 0; i < ch.length; i++) dst.fill(ch[i], i * k, (i + 1) * k);
    });
    return buf;
}

interface Voice { src: AudioBufferSourceNode; gain: GainNode; looping: boolean }

/** A piano keyboard that answers each key with the bank's zone (key and velocity range) and plays its sample pitched to the key. */
const BankKeyboard: React.FC<BankKeyboardProps> = ({ bank }) => {
    const { t } = useTranslation();
    const zones = useMemo(() => bank.zones ?? [], [bank]);
    const [velocity, setVelocity] = useState(100);
    const [down, setDown] = useState<ReadonlySet<number>>(new Set());
    const [failed, setFailed] = useState(false);
    const ctxRef = useRef<AudioContext | null>(null);
    const buffers = useRef(new Map<number, Promise<AudioBuffer>>());
    const voices = useRef(new Map<number, Voice[]>());
    const held = useRef(new Set<number>());

    const [lo, hi] = useMemo(() => {
        let a = 127, b = 0;
        for (const z of zones) { a = Math.min(a, z.lo); b = Math.max(b, z.hi); }
        if (a > b) return [48, 83];
        // Whole octaves, and at least three of them.
        a = Math.floor(a / 12) * 12;
        b = Math.min(127, Math.floor(b / 12) * 12 + 11);
        while (b - a < 35 && b < 127) b += 12;
        return [a, b];
    }, [zones]);
    const playable = useMemo(() => {
        const ok = new Set<number>();
        for (const z of zones) for (let n = z.lo; n <= z.hi; n++) ok.add(n);
        return ok;
    }, [zones]);

    const stopNote = useCallback((note: number) => {
        const list = voices.current.get(note);
        voices.current.delete(note);
        const ctx = ctxRef.current;
        if (!list || !ctx) return;
        for (const v of list) {
            // A sustained (looping) voice fades out; a one-shot rings to its end.
            if (!v.looping) continue;
            v.gain.gain.cancelScheduledValues(ctx.currentTime);
            v.gain.gain.setValueAtTime(v.gain.gain.value, ctx.currentTime);
            v.gain.gain.linearRampToValueAtTime(0, ctx.currentTime + RELEASE);
            try { v.src.stop(ctx.currentTime + RELEASE); } catch { /* already stopped */ }
        }
    }, []);

    const release = useCallback((note: number) => {
        held.current.delete(note);
        setDown(prev => { const n = new Set(prev); n.delete(note); return n; });
        stopNote(note);
    }, [stopNote]);

    useEffect(() => () => {
        const open = ctxRef.current;
        ctxRef.current = null;
        voices.current.clear();
        buffers.current.clear();
        if (open) void open.close();
    }, [bank]);

    const press = useCallback((note: number) => {
        if (held.current.has(note)) return;
        const hits: BankZone[] = zones.filter(z => note >= z.lo && note <= z.hi && velocity >= z.vlo && velocity <= z.vhi).slice(0, MAX_LAYERS);
        if (!hits.length) return;
        held.current.add(note);
        setDown(prev => new Set(prev).add(note));
        try {
            const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
            const ctx = ctxRef.current ?? new Ctor();
            ctxRef.current = ctx;
            void ctx.resume();
            for (const z of hits) {
                const sample: BankSample | undefined = bank.samples[z.sampleId];
                if (!sample?.load) continue;
                let pending = buffers.current.get(sample.id);
                if (!pending) {
                    pending = sample.load().then(clip => toBuffer(ctx, clip));
                    buffers.current.set(sample.id, pending);
                }
                const root = z.rootKey ?? sample.rootKey ?? 60;
                const loop = sample.loop;
                pending.then(buf => {
                    // The key may have been let go while the wave was decoding.
                    if (!held.current.has(note) && loop) return;
                    const src = ctx.createBufferSource();
                    const gain = ctx.createGain();
                    src.buffer = buf;
                    src.playbackRate.value = Math.pow(2, (note - root) / 12);
                    gain.gain.value = Math.pow(velocity / 127, 1.5);
                    if (loop && loop[1] > loop[0]) {
                        src.loop = true;
                        src.loopStart = loop[0] / buf.sampleRate;
                        src.loopEnd = loop[1] / buf.sampleRate;
                    }
                    src.connect(gain).connect(ctx.destination);
                    src.start();
                    const list = voices.current.get(note) ?? [];
                    list.push({ src, gain, looping: src.loop });
                    voices.current.set(note, list);
                    if (!held.current.has(note)) stopNote(note);
                }, () => { buffers.current.delete(sample.id); setFailed(true); });
            }
            setFailed(false);
        } catch {
            setFailed(true);
        }
    }, [zones, velocity, bank, stopNote]);

    const keyProps = (n: number) => ({
        type: 'button' as const,
        disabled: !playable.has(n),
        'aria-label': noteName(n),
        'aria-pressed': down.has(n),
        title: noteName(n),
        onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => { e.currentTarget.setPointerCapture(e.pointerId); press(n); },
        onPointerUp: () => release(n),
        onPointerCancel: () => release(n),
        onKeyDown: (e: React.KeyboardEvent) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); press(n); } },
        onKeyUp: (e: React.KeyboardEvent) => { if (e.key === ' ' || e.key === 'Enter') release(n); },
    });

    if (!zones.length) return null;
    const notes = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
    let whiteCount = 0;
    return (
        <div className={styles.root}>
            <div className={styles.bar}>
                <label>
                    {t('preview.audioExtra.velocity')} {velocity}{' '}
                    <input
                        type="range" min={1} max={127} value={velocity} className={styles.slider}
                        aria-label={t('preview.audioExtra.velocity')}
                        onChange={e => setVelocity(Number(e.target.value))}
                    />
                </label>
                <span className={styles.hint}>{t('preview.audioExtra.keyboardHint')}</span>
                {failed && <span className={styles.hint}>{t('preview.audioExtra.playFailed')}</span>}
            </div>
            <div className={styles.scroll}>
                <div className={styles.keys}>
                    {notes.map(n => {
                        if (isBlack(n)) {
                            const left = `calc(var(--wk) * ${whiteCount} - var(--bk) / 2)`;
                            return <button key={n} {...keyProps(n)} className={`${styles.key} ${styles.black}${down.has(n) ? ` ${styles.down}` : ''}`} style={{ left }} />;
                        }
                        whiteCount++;
                        return (
                            <button key={n} {...keyProps(n)} className={`${styles.key} ${styles.white}${down.has(n) ? ` ${styles.down}` : ''}`}>
                                {n % 12 === 0 && <span className={styles.label} aria-hidden="true">{noteName(n)}</span>}
                            </button>
                        );
                    })}
                </div>
            </div>
        </div>
    );
};

export { BankKeyboard };
