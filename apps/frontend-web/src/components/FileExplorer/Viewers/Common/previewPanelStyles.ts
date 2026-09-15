import type { CSSProperties } from 'react';

// Small shared style vocabulary for viewers that need a header bar and a side
// panel (GDS / xschem / Vensim). Matches the translucent dark overlays used by
// ThreeDPreview, GCodeViewer and StepPreview.

export const PANEL_BG = 'rgba(0,0,0,0.45)';
export const PANEL_BORDER = '1px solid rgba(255,255,255,0.1)';
export const TEXT_DIM = 'rgba(255,255,255,0.55)';
export const TEXT_MAIN = 'rgba(255,255,255,0.85)';

export const headerBarStyle: CSSProperties = {
    minHeight: '40px',
    flex: '0 0 auto',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 'var(--space-2) var(--space-4)',
    padding: '0 var(--space-5)',
    borderBottom: PANEL_BORDER,
    background: 'rgba(0,0,0,0.35)',
    color: TEXT_MAIN,
    fontSize: 'var(--text-2)',
    minWidth: 0,
};

// Header on narrow containers: wraps, tabs drop to their own full-width row.
export const narrowHeaderStyle: CSSProperties = {
    padding: 'var(--space-3) var(--space-4)',
    gap: 'var(--space-3)',
};

// Header action buttons move as one group when the header wraps.
export const headerActionsStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 'var(--space-3)',
    flexShrink: 0,
    marginLeft: 'auto',
};

// Wide layout: the tab group wraps to its own row rather than squeezing its buttons.
export const tabRowStyle: CSSProperties = {
    flexShrink: 0,
    display: 'flex',
};

export const narrowTabRowStyle: CSSProperties = {
    order: 5,
    width: '100%',
    display: 'flex',
    minWidth: 0,
};

// Side panel shown as a right-hand drawer over the content on narrow containers.
export const drawerPanelStyle: CSSProperties = {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    width: 'min(84%, 300px)',
    flex: 'none',
    zIndex: 8,
    background: 'rgba(11,14,19,0.96)',
    boxShadow: '0 0 40px rgba(0,0,0,0.6)',
};

export const scrimStyle: CSSProperties = {
    position: 'absolute',
    inset: 0,
    zIndex: 7,
    background: 'rgba(0,0,0,0.45)',
};

export const sidePanelStyle: CSSProperties = {
    width: '250px',
    flex: '0 0 250px',
    borderLeft: PANEL_BORDER,
    background: 'rgba(0,0,0,0.35)',
    overflowY: 'auto',
    padding: 'var(--space-4)',
    fontSize: 'var(--text-2)',
    color: TEXT_MAIN,
};

export const sectionTitleStyle: CSSProperties = {
    margin: 'var(--space-5) 0 var(--space-3)',
    fontSize: 'var(--text-1)',
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
    color: TEXT_DIM,
    display: 'flex',
    alignItems: 'center',
    gap: 'var(--space-4)',
};

export const rowStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 'var(--space-3)',
    padding: 'var(--space-1) var(--space-3)',
    borderRadius: 'var(--radius-1)',
    cursor: 'pointer',
    minWidth: 0,
};

export const rowActiveStyle: CSSProperties = {
    background: 'rgba(255,255,255,0.08)',
    outline: '1px solid rgba(255,255,255,0.12)',
};

export const rowNameStyle: CSSProperties = {
    flex: 1,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
};

export const rowCountStyle: CSSProperties = {
    color: TEXT_DIM,
    fontSize: 'var(--text-2)',
    fontVariantNumeric: 'tabular-nums',
};

export const smallButtonStyle: CSSProperties = {
    background: 'rgba(255,255,255,0.06)',
    border: PANEL_BORDER,
    borderRadius: 'var(--radius-1)',
    padding: 'var(--space-2) var(--space-4)',
    color: TEXT_MAIN,
    cursor: 'pointer',
    fontSize: 'var(--text-2)',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 'var(--space-2)',
    whiteSpace: 'nowrap',
};

export const smallButtonActiveStyle: CSSProperties = {
    borderColor: 'var(--accent-primary)',
    color: '#fff',
    background: 'rgba(129,140,248,0.18)',
};

export const overlayBadgeStyle: CSSProperties = {
    position: 'absolute',
    background: 'rgba(0,0,0,0.5)',
    backdropFilter: 'blur(8px)',
    border: '1px solid rgba(255,255,255,0.08)',
    borderRadius: 'var(--radius-2)',
    padding: 'var(--space-3) var(--space-5)',
    fontSize: 'var(--text-2)',
    color: 'rgba(255,255,255,0.55)',
    display: 'flex',
    gap: 'var(--space-5)',
    pointerEvents: 'none',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
};

export const hintStyle: CSSProperties = {
    position: 'absolute',
    bottom: '12px',
    right: '12px',
    background: 'rgba(0,0,0,0.4)',
    borderRadius: 'var(--radius-1)',
    padding: 'var(--space-2) var(--space-4)',
    fontSize: 'var(--text-1)',
    color: 'rgba(255,255,255,0.35)',
    pointerEvents: 'none',
};

export const hintTextStyle: CSSProperties = {
    color: TEXT_DIM,
    fontSize: 'var(--text-2)',
    lineHeight: 'var(--leading-normal)',
    padding: '0 var(--space-2)',
};

export const numberInputStyle: CSSProperties = {
    width: '54px',
    background: 'rgba(0,0,0,0.35)',
    color: TEXT_MAIN,
    border: PANEL_BORDER,
    borderRadius: 'var(--radius-1)',
    padding: 'var(--space-1) var(--space-2)',
    fontSize: 'var(--text-2)',
    textAlign: 'right',
    fontVariantNumeric: 'tabular-nums',
};

export const checkLabelStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 'var(--space-3)',
    padding: 'var(--space-1) var(--space-3)',
    cursor: 'pointer',
    color: TEXT_DIM,
    fontSize: 'var(--text-2)',
};

export const searchInputStyle: CSSProperties = {
    width: '100%',
    background: 'rgba(0,0,0,0.35)',
    color: TEXT_MAIN,
    border: PANEL_BORDER,
    borderRadius: 'var(--radius-1)',
    padding: 'var(--space-2) var(--space-4)',
    fontSize: 'var(--text-2)',
    marginBottom: 'var(--space-2)',
    boxSizing: 'border-box',
};

export const swatchStyle = (color: string, on = true): CSSProperties => ({
    width: '12px',
    height: '12px',
    borderRadius: 'var(--radius-1)',
    flex: '0 0 auto',
    background: color,
    border: '1px solid rgba(255,255,255,0.28)',
    opacity: on ? 1 : 0.25,
});

export const centerMessageStyle: CSSProperties = {
    position: 'absolute',
    inset: 0,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 'var(--space-4)',
    padding: 'var(--space-8)',
    textAlign: 'center',
    fontSize: 'var(--text-3)',
};
