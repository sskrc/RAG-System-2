/**
 * The colours the EDF trace view paints with.
 *
 * These are drawing data, not chrome: a trace's hue says what kind of body
 * signal it is (EEG, ECG, EOG, EMG, respiration, oximetry), the same way
 * EDFbrowser and most PSG review software colour-code their montages. They sit
 * on the fixed `STAGE.ground`, so they are chosen once for that dark ground and
 * do not follow the app's theme. Grid lines and axis text come from `STAGE`.
 */

export type SignalKind = 'eeg' | 'ecg' | 'eog' | 'emg' | 'resp' | 'spo2' | 'other';

export const TRACE_COLORS: Readonly<Record<SignalKind, string>> = {
    eeg: '#d6deeb',
    ecg: '#ff7b7b',
    eog: '#7fd4ff',
    emg: '#b9f18c',
    resp: '#ffd166',
    spo2: '#f4a3ff',
    other: '#9fe0cf',
};

/** Annotation markers and their duration bands over the traces. */
export const ANNOTATION_COLOR = '#ffb347';
export const ANNOTATION_BAND = 'rgba(255, 179, 71, 0.13)';

/** The hover cursor line and the highlighted row under the pointer. */
export const CURSOR_COLOR = '#8ab4ff';
export const ROW_HIGHLIGHT = 'rgba(138, 180, 255, 0.07)';

/** A gap between the records of a discontinuous (EDF+D) recording. */
export const GAP_FILL = 'rgba(255, 255, 255, 0.05)';

/** Horizontal zero line through each channel's row. */
export const BASELINE = 'rgba(208, 208, 224, 0.10)';

const ELECTRODE = /^(?:EEG\b|(?:FP|AF|F|FC|FT|C|CP|T|TP|P|PO|O|A|M|I|N)[0-9Z]{1,2}\b)/i;

/** Classify a channel from its label and transducer, for its colour. */
export function signalKind(label: string, transducer = ''): SignalKind {
    const s = label.trim();
    const u = s.toUpperCase();
    const tr = transducer.toUpperCase();
    if (/\b(ECG|EKG)\b|^ECG|^EKG/.test(u)) return 'ecg';
    if (/\bEOG\b|^EOG|^(LOC|ROC|E1|E2)\b/.test(u)) return 'eog';
    if (/\bEMG\b|^EMG|CHIN|LEG|TIBIA|LAT\b|RAT\b/.test(u)) return 'emg';
    if (/SPO2|SAO2|PLETH|PULSE|\bHR\b|^HR$|OXIM/.test(u)) return 'spo2';
    if (/RESP|THOR|ABDO|ABD\b|FLOW|NASAL|EFFORT|SNORE|CHEST|BELT|PRESS|CANNULA/.test(u)) return 'resp';
    if (ELECTRODE.test(s) || /EEG|AGAGCL|AG-AGCL/.test(tr.replace(/[/ ]/g, ''))) return 'eeg';
    return 'other';
}

export const traceColor = (label: string, transducer = ''): string => TRACE_COLORS[signalKind(label, transducer)];
