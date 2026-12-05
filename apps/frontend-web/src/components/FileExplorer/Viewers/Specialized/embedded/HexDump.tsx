import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { hex } from './format';
import type { MemSegment } from './memoryImage';
import styles from './HexDump.module.css';

// A memory dump of address ranges: 16 bytes a row in hex and ASCII, one header
// row per range. Only the rows in view are built, so a 16 MiB image scrolls as
// freely as a small one.

const BYTES_PER_ROW = 16;
const ROW_HEIGHT = 21;
const OVERSCAN = 12;

interface HexDumpProps {
    segments: MemSegment[];
    /** Scroll to this address; a new `nonce` scrolls again to the same one. */
    jump?: { addr: number; nonce: number } | null;
}

const HexDump: React.FC<HexDumpProps> = ({ segments, jump = null }) => {
    const { t } = useTranslation();
    const scrollRef = useRef<HTMLDivElement>(null);
    const [scrollTop, setScrollTop] = useState(0);
    const [height, setHeight] = useState(0);
    const [goto, setGoto] = useState('');

    // Row at which each range's header sits.
    const layout = useMemo(() => {
        const starts: number[] = [];
        let rows = 0;
        for (const s of segments) {
            starts.push(rows);
            rows += 1 + Math.ceil(s.data.length / BYTES_PER_ROW);
        }
        return { starts, total: rows };
    }, [segments]);

    const scrollToAddr = useCallback((addr: number) => {
        const el = scrollRef.current;
        if (!el) return;
        let i = segments.findIndex(s => addr >= s.start && addr < s.start + s.data.length);
        if (i < 0) i = segments.findIndex(s => s.start > addr);
        if (i < 0) return;
        const seg = segments[i];
        const row = addr >= seg.start ? 1 + Math.floor((addr - seg.start) / BYTES_PER_ROW) : 0;
        el.scrollTop = (layout.starts[i] + row) * ROW_HEIGHT;
    }, [segments, layout]);
    useEffect(() => {
        if (jump) scrollToAddr(jump.addr);
    }, [jump, scrollToAddr]);

    useEffect(() => {
        const el = scrollRef.current;
        if (!el) return;
        const ro = new ResizeObserver(() => setHeight(el.clientHeight));
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
    const last = Math.min(layout.total, Math.ceil((scrollTop + (height || 600)) / ROW_HEIGHT) + OVERSCAN);
    const rows: React.ReactNode[] = [];
    if (layout.total > 0) {
        // Binary search for the range holding row `first`.
        let lo = 0, hi = segments.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (layout.starts[mid] <= first) lo = mid; else hi = mid - 1;
        }
        for (let r = first, si = lo; r < last && si < segments.length; r++) {
            while (si + 1 < segments.length && layout.starts[si + 1] <= r) si++;
            const seg = segments[si];
            const rel = r - layout.starts[si];
            const top = r * ROW_HEIGHT;
            if (rel === 0) {
                rows.push(
                    <div key={r} className={`vw-syn-comment ${styles.row}`} style={{ top }}>
                        {`${hex(seg.start, 8)} – ${hex(seg.start + seg.data.length - 1, 8)}  (${seg.data.length} B)`}
                    </div>,
                );
                continue;
            }
            const off = (rel - 1) * BYTES_PER_ROW;
            const chunk = seg.data.subarray(off, off + BYTES_PER_ROW);
            let hx = '';
            let asc = '';
            for (let k = 0; k < BYTES_PER_ROW; k++) {
                if (k < chunk.length) {
                    const v = chunk[k];
                    hx += `${v < 16 ? '0' : ''}${v.toString(16).toUpperCase()}${k === 7 ? '  ' : ' '}`;
                    asc += v >= 32 && v < 127 ? String.fromCharCode(v) : '.';
                } else hx += k === 7 ? '    ' : '   ';
            }
            rows.push(
                <div key={r} className={styles.row} style={{ top }}>
                    <span className="vw-syn-key">{hex(seg.start + off, 8)}</span>
                    <span>{hx}</span>
                    <span className="vw-syn-comment">{asc}</span>
                </div>,
            );
        }
    }

    const submit = (e: React.FormEvent) => {
        e.preventDefault();
        const a = parseInt(goto.trim().replace(/^0x/i, ''), 16);
        if (!Number.isNaN(a)) scrollToAddr(a);
    };

    return (
        <div className={styles.root}>
            <form className={styles.bar} onSubmit={submit}>
                <input
                    className={`vw-field ${styles.goto}`}
                    value={goto}
                    onChange={e => setGoto(e.target.value)}
                    placeholder={t('preview.embedded.gotoAddress')}
                    aria-label={t('preview.embedded.gotoAddress')}
                    spellCheck={false}
                />
                <span className="vw-bar-note">{t('preview.embedded.dumpRanges', { count: segments.length })}</span>
            </form>
            <div ref={scrollRef} className={`vw-scroll ${styles.scroll}`} onScroll={e => setScrollTop(e.currentTarget.scrollTop)}>
                <div className={`vw-code ${styles.rows}`} style={{ height: layout.total * ROW_HEIGHT, lineHeight: `${ROW_HEIGHT}px` }}>
                    {rows}
                </div>
            </div>
        </div>
    );
};

export default HexDump;
