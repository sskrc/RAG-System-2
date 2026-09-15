import React, { useEffect, useMemo, useRef, useState } from 'react';

interface MetadataItemProps {
    icon: React.ReactNode;
    label: string;
    value: string;
    compact?: boolean;
    variant?: 'card' | 'row';
}

const MetadataItem: React.FC<MetadataItemProps> = ({ icon, label, value, compact = false, variant = 'card' }) => {
    const valueWrapRef = useRef<HTMLDivElement>(null);
    const valueInnerRef = useRef<HTMLSpanElement>(null);
    const scrollRafRef = useRef<number | null>(null);
    const scrollDelayRef = useRef<number | null>(null);
    const [canHoverScroll, setCanHoverScroll] = useState(false);
    const [isHovering, setIsHovering] = useState(false);

    const normalizedValue = useMemo(() => String(value ?? ''), [value]);

    useEffect(() => {
        const wrap = valueWrapRef.current;
        const inner = valueInnerRef.current;
        if (!wrap || !inner) return;
        setCanHoverScroll(inner.scrollWidth > wrap.clientWidth + 6);
    }, [normalizedValue, variant]);

    const stopHoverScroll = () => {
        setIsHovering(false);
        if (scrollDelayRef.current !== null) {
            window.clearTimeout(scrollDelayRef.current);
            scrollDelayRef.current = null;
        }
        if (scrollRafRef.current !== null) {
            cancelAnimationFrame(scrollRafRef.current);
            scrollRafRef.current = null;
        }
        const el = valueWrapRef.current;
        if (el) el.scrollLeft = 0;
    };

    const startHoverScroll = () => {
        const wrap = valueWrapRef.current;
        if (!wrap || !canHoverScroll) return;

        const speed = 1.1;

        const step = () => {
            const current = valueWrapRef.current;
            const inner = valueInnerRef.current;
            if (!current || !inner) return;
            const max = Math.max(0, inner.scrollWidth - current.clientWidth);
            if (max <= 0) return;

            const next = Math.min(max, current.scrollLeft + speed);
            current.scrollLeft = next;
            if (next < max) {
                scrollRafRef.current = requestAnimationFrame(step);
            } else {
                scrollRafRef.current = null;
            }
        };

        scrollDelayRef.current = window.setTimeout(() => {
            scrollRafRef.current = requestAnimationFrame(step);
        }, 300);
    };

    useEffect(() => {
        return () => stopHoverScroll();
    }, []);

    if (variant === 'row') {
        return (
            <div
                style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 'var(--space-4)',
                    padding: compact ? 'var(--space-1) 0' : 'var(--space-2) 0',
                    borderBottom: '1px solid var(--border-color)',
                    userSelect: 'none'
                }}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', color: 'var(--text-muted)', minWidth: 0 }}>
                    <span style={{ display: 'inline-flex', flex: '0 0 auto', width: compact ? 14 : 16, height: compact ? 14 : 16, alignItems: 'center', justifyContent: 'center' }}>
                        {icon}
                    </span>
                    <span className="ui-text-ellipsis" style={{ fontSize: 'var(--text-1)', fontWeight: 'var(--weight-semibold)', textTransform: 'uppercase' }}>{label}</span>
                </div>
                <div
                    ref={valueWrapRef}
                    title={normalizedValue}
                    onMouseEnter={() => {
                        setIsHovering(true);
                        startHoverScroll();
                    }}
                    onMouseLeave={stopHoverScroll}
                    style={{
                        fontSize: 'var(--text-2)',
                        fontWeight: 'var(--weight-medium)',
                        color: 'var(--text-primary)',
                        userSelect: 'text',
                        textAlign: 'left',
                        minWidth: 0,
                        maxWidth: '62%',
                        overflowX: 'hidden',
                        overflowY: 'hidden',
                        whiteSpace: 'nowrap',
                        textOverflow: isHovering && canHoverScroll ? 'clip' : 'ellipsis',
                        cursor: canHoverScroll ? 'ew-resize' : 'text'
                    }}
                >
                    <span ref={valueInnerRef} style={{ display: 'inline-block', whiteSpace: 'nowrap', paddingRight: canHoverScroll ? 'var(--space-4)' : 0 }}>
                        {normalizedValue}
                    </span>
                </div>
            </div>
        );
    }

    return (
        <div
            className="glass"
            style={{
                padding: compact ? 'var(--space-3) var(--space-4)' : 'var(--space-4)',
                display: 'flex',
                flexDirection: 'column',
                gap: compact ? 'var(--space-1)' : 'var(--space-2)',
                userSelect: 'none'
            }}
        >
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', color: 'var(--text-muted)' }}>
                {icon}
                <span style={{ fontSize: 'var(--text-1)', fontWeight: 'var(--weight-semibold)', textTransform: 'uppercase' }}>{label}</span>
            </div>
            <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-medium)', color: 'var(--text-primary)', userSelect: 'text' }}>{value}</span>
        </div>
    );
};

export default MetadataItem;
