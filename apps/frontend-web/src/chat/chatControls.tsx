import './chatControls.skin.css';

/**
 * What the chat's parts share (the look of a dialog, an icon button, a primary action, a field ...): the classes of
 * `chatControls.skin.css`, which keeps the look and the `:hover` of each in the one layer (a CSS Module may hold no
 * `:hover`). A part names one here, `controls.iconButton`, and puts its own module's class after it.
 */
export const controls = {
    fadeIn: 'chat-ctl-fade-in',
    spin: 'chat-ctl-spin',
    ellipsis: 'chat-ctl-ellipsis',
    gradientText: 'chat-ctl-gradient-text',
    glass: 'chat-ctl-glass',
    glassInput: 'chat-ctl-glass-input',
    fieldLabel: 'chat-ctl-field-label',
    fieldHint: 'chat-ctl-field-hint',
    plainButton: 'chat-ctl-plain-button',
    zoomTrigger: 'chat-ctl-zoom-trigger',
    zoomTriggerBlock: 'chat-ctl-zoom-trigger-block',
    iconButton: 'chat-ctl-icon-button',
    iconButtonOn: 'chat-ctl-icon-button-on',
    iconButtonDanger: 'chat-ctl-icon-button-danger',
    iconButtonBordered: 'chat-ctl-icon-button-bordered',
    primaryAction: 'chat-ctl-primary-action',
    secondaryAction: 'chat-ctl-secondary-action',
    dangerSolid: 'chat-ctl-danger-solid',
    quietAction: 'chat-ctl-quiet-action',
    menuItem: 'chat-ctl-menu-item',
    modalBackdrop: 'chat-ctl-modal-backdrop',
    modalBackdropCenter: 'chat-ctl-modal-backdrop-center',
    modalContent: 'chat-ctl-modal-content',
    modalSheet: 'chat-ctl-modal-sheet',
    progressTrack: 'chat-ctl-progress-track',
    progressIndeterminate: 'chat-ctl-progress-indeterminate',
    composerIcon: 'chat-ctl-composer-icon',
    modeChip: 'chat-ctl-mode-chip',
    modeChipFull: 'chat-ctl-mode-chip-full',
    modeChipOn: 'chat-ctl-mode-chip-on',
    sendButton: 'chat-ctl-send-button',
    sendButtonStop: 'chat-ctl-send-button-stop',
} as const;
