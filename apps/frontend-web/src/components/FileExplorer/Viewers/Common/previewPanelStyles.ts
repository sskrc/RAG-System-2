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
    gap: '4px 10px',
    padding: '0 12px',
    borderBottom: PANEL_BORDER,
    background: 'rgba(0,0,0,0.35)',
    color: TEXT_MAIN,
    fontSize: '12px',
    minWidth: 0,
};

// Header on narrow containers: wraps, tabs drop to their own full-width row.
export const narrowHeaderStyle: CSSProperties = {
    padding: '6px 8px',
    gap: '6px',
};

// Header action buttons move as one group when the header wraps.
export const headerActionsStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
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
    padding: '10px',
    fontSize: '12px',
    color: TEXT_MAIN,
};

export const sectionTitleStyle: CSSProperties = {
    margin: '12px 0 6px',
    fontSize: '10.5px',
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
    color: TEXT_DIM,
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
};

export const rowStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: '7px',
    padding: '3px 6px',
    borderRadius: '5px',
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
    fontSize: '11px',
    fontVariantNumeric: 'tabular-nums',
};

export const smallButtonStyle: CSSProperties = {
    background: 'rgba(255,255,255,0.06)',
    border: PANEL_BORDER,
    borderRadius: '6px',
    padding: '4px 9px',
    color: TEXT_MAIN,
    cursor: 'pointer',
    fontSize: '11.5px',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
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
    borderRadius: '8px',
    padding: '6px 12px',
    fontSize: '11px',
    color: 'rgba(255,255,255,0.55)',
    display: 'flex',
    gap: '14px',
    pointerEvents: 'none',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
};

export const hintStyle: CSSProperties = {
    position: 'absolute',
    bottom: '12px',
    right: '12px',
    background: 'rgba(0,0,0,0.4)',
    borderRadius: '6px',
    padding: '4px 8px',
    fontSize: '10px',
    color: 'rgba(255,255,255,0.35)',
    pointerEvents: 'none',
};

export const hintTextStyle: CSSProperties = {
    color: TEXT_DIM,
    fontSize: '11.5px',
    lineHeight: 1.55,
    padding: '0 4px',
};

export const numberInputStyle: CSSProperties = {
    width: '54px',
    background: 'rgba(0,0,0,0.35)',
    color: TEXT_MAIN,
    border: PANEL_BORDER,
    borderRadius: '4px',
    padding: '2px 5px',
    fontSize: '11px',
    textAlign: 'right',
    fontVariantNumeric: 'tabular-nums',
};

export const checkLabelStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: '7px',
    padding: '3px 6px',
    cursor: 'pointer',
    color: TEXT_DIM,
    fontSize: '12px',
};

export const searchInputStyle: CSSProperties = {
    width: '100%',
    background: 'rgba(0,0,0,0.35)',
    color: TEXT_MAIN,
    border: PANEL_BORDER,
    borderRadius: '6px',
    padding: '4px 8px',
    fontSize: '12px',
    marginBottom: '4px',
    boxSizing: 'border-box',
};

export const swatchStyle = (color: string, on = true): CSSProperties => ({
    width: '12px',
    height: '12px',
    borderRadius: '3px',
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
    gap: '10px',
    padding: '24px',
    textAlign: 'center',
    fontSize: '13px',
};
