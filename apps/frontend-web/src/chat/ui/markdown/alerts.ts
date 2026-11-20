import { Info, Lightbulb, MessageSquareWarning, OctagonAlert, TriangleAlert } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { AlertType } from './remarkPlugins';

/** The five callouts (`> [!NOTE]`, `:::tip`): the icon in the heading and the word it says when the document gave none. */
export const ALERT_ICONS: Record<AlertType, LucideIcon> = {
    note: Info,
    tip: Lightbulb,
    important: MessageSquareWarning,
    warning: TriangleAlert,
    caution: OctagonAlert,
};

export const ALERT_LABELS: Record<AlertType, string> = {
    note: 'Note',
    tip: 'Tip',
    important: 'Important',
    warning: 'Warning',
    caution: 'Caution',
};

/** Which callout a class list says it is (`chat-md-alert--note`, which the plugins put on), or none. */
export const getAlertType = (className?: string): AlertType | null => {
    const match = /(?:^|\s)chat-md-alert--(note|tip|important|warning|caution)(?:\s|$)/.exec(className || '');
    return (match?.[1] as AlertType | undefined) ?? null;
};
