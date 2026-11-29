import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ArrowRight, Highlighter, RotateCw } from 'lucide-react';
import { controls } from './chatControls';
import { chatHover } from './chatHover';
import styles from './BrowserLive.module.css';
import { markedArea, modifiersOf, pagePoint, sentAsKey, viewPoint } from './browserLiveInput';

/**
 * The live view of the conversation's page in the user's browser on the server
 * (browser-server-chromium-2026-11-29.md K6, K7): its frames drawn on a canvas, and
 * the user's own mouse, wheel, keys and typing sent back (no card is asked: it is the
 * user's hand). The page is laid out for this view's size: the view says it whenever
 * it changes, with the screen's density and whether it is a phone's.
 *
 * Keys go through a hidden text field that has the focus while the view does: what
 * an IME or a phone's keyboard composes arrives as text (`input`), and only the keys
 * that type nothing (Enter, the arrows, Backspace, a shortcut) go as keys.
 *
 * "印を付ける" (browser-tools-more-2026-11-29.md L10): the next drag on the screen draws a box
 * instead of reaching the page, and the frame with the box drawn on it goes to `onMark`.
 */

/** What the server says of the page. */
interface PageState {
    url: string;
    title: string;
    loading: boolean;
}

type Phase = 'connecting' | 'starting' | 'live' | 'closed' | 'error';

/** A failure the server said: its code, and what the browser said of it. */
interface Failure {
    code: string;
    detail: string | null;
}

/** The failures the server words by a code (`api/ai_chat_browser.rs`). */
const ERROR_CODES = ['unavailable', 'busy', 'failed', 'gone', 'crashed', 'invalid'];

/** A view this narrow, on a touch screen, is laid out as a phone's. */
const PHONE_WIDTH = 768;
/** How far a finger moves before a touch is a scroll, not a tap (CSS pixels). */
const TAP_SLOP = 8;
/** The wheel's lines, in pixels. */
const LINE_PIXELS = 40;
/**
 * A view no one touched and whose page did not change for this long lets go of the browser
 * (the server stops one that no one watches): it says so, and a click opens it again.
 */
const IDLE_MS = 15 * 60 * 1000;

/** A box smaller than this on a side (CSS pixels of the view) is a slip, not a mark. */
const MARK_MIN = 6;

/**
 * `startUrl`: what the page opens when it is empty (a new page, the browser started again): the
 * address of the screen the view was opened from. `onMark`: a marked frame (a PNG) and the page's
 * address; without it there is no marking.
 */
const BrowserLive: React.FC<{ socketUrl: string; compact?: boolean; startUrl?: string | null; onMark?: (picture: File, url: string) => void }> = ({ socketUrl, compact = false, startUrl = null, onMark }) => {
    const { t } = useTranslation();
    const boxRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const keysRef = useRef<HTMLTextAreaElement>(null);
    const socketRef = useRef<WebSocket | null>(null);
    // The CSS size of the page the last frame showed.
    const pageSize = useRef({ width: 1280, height: 800 });
    const touch = useRef<{ id: number; x: number; y: number; lastX: number; lastY: number; scrolling: boolean } | null>(null);
    const pendingMove = useRef<{ x: number; y: number; buttons: number } | null>(null);
    const [phase, setPhase] = useState<Phase>('connecting');
    const [failure, setFailure] = useState<Failure | null>(null);
    const [page, setPage] = useState<PageState>({ url: '', title: '', loading: false });
    const [address, setAddress] = useState<string | null>(null);
    const [attempt, setAttempt] = useState(0);
    const [note, setNote] = useState<Failure | null>(null);
    // Where the page's caret is drawn in the view: the keys' field sits there, so an IME's candidates
    // come up beside what is typed (and what it composes shows in the page itself).
    const [caretAt, setCaretAt] = useState<{ left: number; top: number; height: number } | null>(null);
    // A tab out of sight lets go of the browser, and takes it again when it is shown.
    const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
    const [idle, setIdle] = useState(false);
    // When the user last did something here, or the page last changed (a frame came).
    const lastSeen = useRef(Date.now());
    // Marking: whether the next drag draws a box, and the box being drawn (the screen's CSS pixels).
    const [marking, setMarking] = useState(false);
    const [markBox, setMarkBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
    const markRef = useRef<HTMLDivElement>(null);

    const send = (message: Record<string, unknown>) => {
        lastSeen.current = Date.now();
        const socket = socketRef.current;
        if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    };

    // Read by the socket's handler, which outlives a render; a new address does not reconnect.
    const startRef = useRef(startUrl);
    useEffect(() => {
        startRef.current = startUrl;
    }, [startUrl]);

    const pointOf = (clientX: number, clientY: number) => {
        const canvas = canvasRef.current;
        if (!canvas) return { x: 0, y: 0 };
        const rect = canvas.getBoundingClientRect();
        return pagePoint({ x: clientX - rect.left, y: clientY - rect.top }, { width: rect.width, height: rect.height }, pageSize.current);
    };

    useEffect(() => {
        const shown = () => setVisible(!document.hidden);
        document.addEventListener('visibilitychange', shown);
        return () => document.removeEventListener('visibilitychange', shown);
    }, []);

    // The socket: frames in, the page's state in, and the view's size out when it opens.
    useEffect(() => {
        if (!visible || idle) return undefined;
        lastSeen.current = Date.now();
        const socket = new WebSocket(socketUrl);
        socket.binaryType = 'arraybuffer';
        socketRef.current = socket;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let sent = '';
        const sizeChanged = () => {
            const box = boxRef.current;
            if (!box) return;
            const width = Math.round(box.clientWidth);
            const height = Math.round(box.clientHeight);
            if (width < 50 || height < 50) return;
            const mobile = width < PHONE_WIDTH && window.matchMedia('(pointer: coarse)').matches;
            const size = { t: 'viewport', width, height, dpr: Math.min(window.devicePixelRatio || 1, 3), mobile };
            const key = JSON.stringify(size);
            if (key === sent || socket.readyState !== WebSocket.OPEN) return;
            sent = key;
            socket.send(key);
        };
        let drawing = false;
        let waiting: ArrayBuffer | null = null;
        // Whether this socket has shown the page: a failure after that is of something the user did.
        let shown = false;
        // Whether the empty page was sent to the address it was opened for (once a socket).
        let started = false;
        const draw = async (data: ArrayBuffer) => {
            drawing = true;
            try {
                const view = new DataView(data);
                const width = view.getUint16(0, true);
                const height = view.getUint16(2, true);
                if (width > 0 && height > 0) pageSize.current = { width, height };
                const bitmap = await createImageBitmap(new Blob([data.slice(4)], { type: 'image/jpeg' }));
                const canvas = canvasRef.current;
                const context = canvas?.getContext('2d');
                if (canvas && context) {
                    if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
                        canvas.width = bitmap.width;
                        canvas.height = bitmap.height;
                    }
                    context.drawImage(bitmap, 0, 0);
                }
                bitmap.close();
            } catch {
                // A frame that does not decode is skipped: the next one draws.
            } finally {
                drawing = false;
                // Only the newest frame that came while this one was drawn: older ones are past.
                const next = waiting;
                waiting = null;
                if (next) void draw(next);
            }
        };
        socket.onopen = () => {
            setPhase('starting');
            sizeChanged();
        };
        socket.onmessage = (event: MessageEvent) => {
            if (event.data instanceof ArrayBuffer) {
                shown = true;
                lastSeen.current = Date.now();
                setPhase('live');
                if (drawing) waiting = event.data;
                else void draw(event.data);
                return;
            }
            let message: { t?: string; url?: string; title?: string; loading?: boolean; code?: string; detail?: string | null; caret?: { x: number; y: number; h: number } | null };
            try {
                message = JSON.parse(String(event.data));
            } catch {
                return;
            }
            if (message.t === 'caret') {
                const canvas = canvasRef.current;
                if (!message.caret || !canvas) {
                    setCaretAt(null);
                    return;
                }
                const at = viewPoint(message.caret, { width: canvas.clientWidth, height: canvas.clientHeight }, pageSize.current);
                setCaretAt({ left: at.x, top: at.y, height: Math.max(12, message.caret.h * at.scale) });
                return;
            }
            if (message.t === 'state') {
                const start = startRef.current;
                if (!started && start && /^https?:\/\//.test(start) && (!message.url || message.url === 'about:blank')) {
                    started = true;
                    socket.send(JSON.stringify({ t: 'nav', action: 'go', url: start }));
                }
                started = true;
                shown = true;
                setPhase('live');
                setPage({ url: message.url ?? '', title: message.title ?? '', loading: message.loading === true });
                sizeChanged();
            } else if (message.t === 'error') {
                const code = ERROR_CODES.includes(message.code ?? '') ? message.code! : 'failed';
                const said: Failure = { code, detail: message.detail ?? null };
                // What the user did failed (an address that cannot be opened): said a moment, the page goes on.
                if (shown && (code === 'failed' || code === 'invalid')) {
                    setNote(said);
                    clearTimeout(noteTimer);
                    noteTimer = setTimeout(() => setNote(null), 5000);
                    return;
                }
                setFailure(said);
                setPhase('error');
            }
        };
        socket.onclose = () => setPhase((now) => (now === 'error' ? now : 'closed'));
        let noteTimer: ReturnType<typeof setTimeout> | undefined;
        const watch = setInterval(() => {
            if (Date.now() - lastSeen.current > IDLE_MS) setIdle(true);
        }, 30_000);
        const observer = new ResizeObserver(() => {
            clearTimeout(timer);
            timer = setTimeout(sizeChanged, 250);
        });
        if (boxRef.current) observer.observe(boxRef.current);
        return () => {
            observer.disconnect();
            clearInterval(watch);
            clearTimeout(timer);
            clearTimeout(noteTimer);
            socket.onopen = null;
            socket.onmessage = null;
            socket.onclose = null;
            socket.close();
            if (socketRef.current === socket) socketRef.current = null;
        };
    }, [socketUrl, attempt, visible, idle]);

    // The wheel: not passive, so the panel itself does not scroll under it.
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const onWheel = (event: WheelEvent) => {
            event.preventDefault();
            const scale = event.deltaMode === 1 ? LINE_PIXELS : event.deltaMode === 2 ? canvas.clientHeight : 1;
            const point = pointOf(event.clientX, event.clientY);
            const socket = socketRef.current;
            if (socket && socket.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify({ t: 'wheel', ...point, dx: event.deltaX * scale, dy: event.deltaY * scale, modifiers: modifiersOf(event) }));
            }
        };
        canvas.addEventListener('wheel', onWheel, { passive: false });
        return () => canvas.removeEventListener('wheel', onWheel);
    }, []);

    const buttonOf = (button: number) => (button === 1 ? 'middle' : button === 2 ? 'right' : 'left');

    /** Where a pointer is on the screen's box (CSS pixels from its corner). */
    const onScreen = (event: React.PointerEvent<HTMLCanvasElement>) => {
        const rect = event.currentTarget.getBoundingClientRect();
        return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    };

    /** The frame as it is drawn now, with the box on it, to `onMark`. */
    const finishMark = (box: { x0: number; y0: number; x1: number; y1: number }) => {
        const canvas = canvasRef.current;
        const color = markRef.current ? getComputedStyle(markRef.current).borderTopColor : '';
        setMarking(false);
        setMarkBox(null);
        if (!canvas || !onMark || canvas.width === 0 || canvas.height === 0) return;
        const area = markedArea(box, { width: canvas.clientWidth, height: canvas.clientHeight }, { width: canvas.width, height: canvas.height });
        if (!area) return;
        const copy = document.createElement('canvas');
        copy.width = canvas.width;
        copy.height = canvas.height;
        const context = copy.getContext('2d');
        if (!context) return;
        context.drawImage(canvas, 0, 0);
        // The box's own colour (a token): the picture's box is the one the user drew.
        if (color) context.strokeStyle = color;
        context.lineWidth = Math.max(3, Math.round(Math.max(canvas.width, canvas.height) / 300));
        context.strokeRect(area.x, area.y, area.width, area.height);
        const url = page.url;
        copy.toBlob((blob) => {
            if (blob) onMark(new File([blob], 'browser-mark.png', { type: 'image/png' }), url);
        }, 'image/png');
    };

    const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
        if (marking) {
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            const at = onScreen(event);
            setMarkBox({ x0: at.x, y0: at.y, x1: at.x, y1: at.y });
            return;
        }
        // The page's own mousedown would move the focus off the keys' field (to the body, the canvas
        // taking none): cancelled, and the field focused, so what is typed next goes to the browser.
        event.preventDefault();
        keysRef.current?.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        if (event.pointerType === 'touch') {
            touch.current = { id: event.pointerId, x: event.clientX, y: event.clientY, lastX: event.clientX, lastY: event.clientY, scrolling: false };
            return;
        }
        send({ t: 'mouse', kind: 'down', ...pointOf(event.clientX, event.clientY), button: buttonOf(event.button), buttons: event.buttons, clicks: event.detail || 1, modifiers: modifiersOf(event) });
    };

    const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
        if (marking) {
            if (markBox) {
                const at = onScreen(event);
                setMarkBox({ ...markBox, x1: at.x, y1: at.y });
            }
            return;
        }
        const held = touch.current;
        if (event.pointerType === 'touch') {
            if (!held || held.id !== event.pointerId) return;
            if (!held.scrolling && Math.hypot(event.clientX - held.x, event.clientY - held.y) > TAP_SLOP) held.scrolling = true;
            if (held.scrolling) {
                send({ t: 'wheel', ...pointOf(event.clientX, event.clientY), dx: held.lastX - event.clientX, dy: held.lastY - event.clientY });
            }
            held.lastX = event.clientX;
            held.lastY = event.clientY;
            return;
        }
        // One move a frame of the screen: the mouse sends far more than the page needs.
        const first = pendingMove.current === null;
        pendingMove.current = { ...pointOf(event.clientX, event.clientY), buttons: event.buttons };
        if (first) {
            requestAnimationFrame(() => {
                const move = pendingMove.current;
                pendingMove.current = null;
                if (move) send({ t: 'mouse', kind: 'move', x: move.x, y: move.y, buttons: move.buttons, button: move.buttons & 1 ? 'left' : 'none' });
            });
        }
    };

    const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
        if (marking) {
            if (!markBox) return;
            const at = onScreen(event);
            const box = { ...markBox, x1: at.x, y1: at.y };
            if (Math.abs(box.x1 - box.x0) < MARK_MIN || Math.abs(box.y1 - box.y0) < MARK_MIN) {
                setMarkBox(null);
                return;
            }
            finishMark(box);
            return;
        }
        const held = touch.current;
        if (event.pointerType === 'touch') {
            touch.current = null;
            if (held && held.id === event.pointerId && !held.scrolling) {
                // A tap: a click where it landed.
                const point = pointOf(event.clientX, event.clientY);
                send({ t: 'mouse', kind: 'down', ...point, button: 'left', buttons: 1, clicks: 1 });
                send({ t: 'mouse', kind: 'up', ...point, button: 'left', buttons: 0, clicks: 1 });
            }
            return;
        }
        send({ t: 'mouse', kind: 'up', ...pointOf(event.clientX, event.clientY), button: buttonOf(event.button), buttons: event.buttons, clicks: event.detail || 1, modifiers: modifiersOf(event) });
    };

    const keyMessage = (kind: 'down' | 'up', event: React.KeyboardEvent<HTMLTextAreaElement>) => ({
        t: 'key',
        kind,
        key: event.key,
        code: event.code,
        key_code: event.keyCode,
        modifiers: modifiersOf(event),
    });

    const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.nativeEvent.isComposing || !sentAsKey(event)) return;
        event.preventDefault();
        event.stopPropagation();
        send(keyMessage('down', event));
    };

    const onKeyUp = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.nativeEvent.isComposing || !sentAsKey(event)) return;
        event.preventDefault();
        event.stopPropagation();
        send(keyMessage('up', event));
    };

    const takeText = (field: HTMLTextAreaElement) => {
        const text = field.value;
        field.value = '';
        if (text) send({ t: 'text', text });
    };

    const go = (event: React.FormEvent) => {
        event.preventDefault();
        if (address && address.trim()) send({ t: 'nav', action: 'go', url: address.trim() });
        setAddress(null);
    };

    const wordsOf = (said: Failure) => {
        const words = t(`chat.browserLive.errors.${said.code}`);
        return said.detail ? `${words} (${said.detail})` : words;
    };
    const status = idle
        ? t('chat.browserLive.idle')
        : phase === 'error'
        ? failure ? wordsOf(failure) : t('chat.browserLive.failed')
        : phase === 'closed'
            ? t('chat.browserLive.closed')
            : phase === 'live'
                ? null
                : t('chat.browserLive.starting');

    return (
        <div className={`${styles.live}${compact ? ` ${styles.liveCompact}` : ''}`}>
            <form className={styles.bar} onSubmit={go}>
                <button type="button" className={`${controls.plainButton} ${styles.barButton} ${chatHover.browserIcon}`} onClick={() => send({ t: 'nav', action: 'back' })} aria-label={t('chat.browserLive.back')} title={t('chat.browserLive.back')}>
                    <ArrowLeft size={14} />
                </button>
                <button type="button" className={`${controls.plainButton} ${styles.barButton} ${chatHover.browserIcon}`} onClick={() => send({ t: 'nav', action: 'forward' })} aria-label={t('chat.browserLive.forward')} title={t('chat.browserLive.forward')}>
                    <ArrowRight size={14} />
                </button>
                <button type="button" className={`${controls.plainButton} ${styles.barButton} ${chatHover.browserIcon}`} onClick={() => send({ t: 'nav', action: 'reload' })} aria-label={t('chat.browserLive.reload')} title={t('chat.browserLive.reload')}>
                    <RotateCw size={14} className={page.loading ? styles.spinning : undefined} />
                </button>
                {onMark && (
                    <button
                        type="button"
                        className={`${controls.plainButton} ${styles.barButton} ${chatHover.browserIcon}${marking ? ` ${styles.barButtonOn}` : ''}`}
                        onClick={() => {
                            setMarking((on) => !on);
                            setMarkBox(null);
                        }}
                        disabled={phase !== 'live'}
                        aria-pressed={marking}
                        aria-label={t('chat.browserLive.mark')}
                        title={t('chat.browserLive.mark')}
                    >
                        <Highlighter size={14} />
                    </button>
                )}
                <input
                    className={styles.address}
                    value={address ?? page.url}
                    onChange={(event) => setAddress(event.target.value)}
                    onFocus={(event) => {
                        setAddress(page.url);
                        event.target.select();
                    }}
                    onBlur={() => setAddress(null)}
                    aria-label={t('chat.browserLive.address')}
                    placeholder={t('chat.browserLive.addressPlaceholder')}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                    inputMode="url"
                    enterKeyHint="go"
                />
            </form>
            <div ref={boxRef} className={styles.screen}>
                <canvas
                    ref={canvasRef}
                    className={`${styles.canvas}${marking ? ` ${styles.canvasMarking}` : ''}`}
                    aria-label={page.title || t('chat.browserPanel.title')}
                    onPointerDown={onPointerDown}
                    onPointerMove={onPointerMove}
                    onPointerUp={onPointerUp}
                    onPointerCancel={() => {
                        touch.current = null;
                        setMarkBox(null);
                    }}
                    onContextMenu={(event) => event.preventDefault()}
                />
                <textarea
                    ref={keysRef}
                    className={styles.keys}
                    aria-label={t('chat.browserLive.keys')}
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    onKeyDown={onKeyDown}
                    onKeyUp={onKeyUp}
                    onInput={(event) => {
                        if (!(event.nativeEvent as InputEvent).isComposing) takeText(event.currentTarget);
                    }}
                    onCompositionUpdate={(event) => {
                        // What the IME composes, shown in the page's field as it is typed (underlined there).
                        const field = event.currentTarget;
                        send({ t: 'compose', text: event.data, cursor: Math.min(field.selectionEnd ?? event.data.length, event.data.length) });
                    }}
                    onCompositionEnd={(event) => {
                        const field = event.currentTarget;
                        // Committed: the text replaces the composition. Nothing committed (Escape): the composition is taken back.
                        if (field.value) takeText(field);
                        else send({ t: 'compose', text: '' });
                    }}
                    style={caretAt ? { left: caretAt.left, top: caretAt.top, height: caretAt.height, fontSize: caretAt.height * 0.8, lineHeight: `${caretAt.height}px` } : undefined}
                />
                {marking && (
                    <div
                        ref={markRef}
                        className={styles.markBox}
                        hidden={!markBox}
                        style={markBox ? { left: Math.min(markBox.x0, markBox.x1), top: Math.min(markBox.y0, markBox.y1), width: Math.abs(markBox.x1 - markBox.x0), height: Math.abs(markBox.y1 - markBox.y0) } : undefined}
                    />
                )}
                {marking && !markBox && <div className={styles.note} role="status">{t('chat.browserLive.markHint')}</div>}
                {note && !status && !marking && <div className={styles.note} role="status">{wordsOf(note)}</div>}
                {status && (
                    <div className={styles.status} role="status">
                        <span>{status}</span>
                        {(idle || phase === 'closed' || phase === 'error') && (
                            <button type="button" className={`${controls.plainButton} ${styles.retry}`} onClick={() => {
                                setFailure(null);
                                setIdle(false);
                                setPhase('connecting');
                                setAttempt((count) => count + 1);
                            }}>
                                {t('chat.browserLive.retry')}
                            </button>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
};

export default BrowserLive;
