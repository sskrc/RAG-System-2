/**
 * The user's schedules (chat-design-memory-schedule-2026-11-23.md S2), opened
 * from the foot of the conversation list: each one's request, when it runs and
 * how its last run went, to turn off, run now, change, remove, or open its
 * conversation; and a form to make one. The times are the browser's time zone's.
 *
 * A run needs no click but for writing, deleting and moving files, which wait
 * for the owner outside the places the schedule lets (all of them: full
 * access). The form says so where that is chosen
 * (schedule-unattended-access-2026-11-28.md). A run asks the model chosen here, one
 * of the chat's model menu, or the chat's default (schedule-edit-model-phone-2026-11-29.md).
 */

import React, { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MapPinPlus, MessageSquare, Pencil, Play, Plus, Trash2, X } from 'lucide-react';
import { chatErrorMessage, useChatTransport } from './chatTransport';
import { useChatHost } from './chatHost';
import { HostPart } from './partScope';
import { useChatModalLayer } from './ui/modalLayer';
import type { ChatModelRow, ChatSchedule, ChatScheduleInput, ChatSchedules } from './types/chatApi.generated';
import SelectMenu from './ui/SelectMenu';
import { ChatPortal } from './chatLayer';
import { controls } from './chatControls';
import styles from './ChatScheduleDialog.module.css';

type Repeat = ChatScheduleInput['repeat'];
const REPEATS: readonly Repeat[] = ['once', 'daily', 'weekly', 'hourly'];
/** What a run may change without a click: nothing of the files, the places chosen, or everything. */
type Access = 'ask' | 'places' | 'full';
const ACCESSES: readonly Access[] = ['ask', 'places', 'full'];

/** The access a schedule's places are (`/` is all of them). */
const accessOf = (places: readonly string[]): Access => (places.includes('/') ? 'full' : places.length > 0 ? 'places' : 'ask');

/** The places a form's access sends. */
const placesOf = (access: Access, places: readonly string[]): string[] => (access === 'full' ? ['/'] : access === 'places' ? [...places] : []);
const DAYS = [0, 1, 2, 3, 4, 5, 6] as const;

const browserZone = (): string => {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
        return 'UTC';
    }
};

/** What the form holds: every field of every kind of repeat, so switching keeps what was typed. */
interface Draft {
    id: string | null;
    title: string;
    prompt: string;
    repeat: Repeat;
    at: string;
    time: string;
    weekdays: number[];
    everyHours: number;
    timeZone: string;
    access: Access;
    /** The places chosen, kept while another access is picked. */
    places: string[];
    /** The model a run asks; empty is the chat's default. */
    modelId: string;
}

const blank = (): Draft => ({ id: null, title: '', prompt: '', repeat: 'daily', at: '', time: '07:00', weekdays: [0, 1, 2, 3, 4], everyHours: 6, timeZone: browserZone(), access: 'ask', places: [], modelId: '' });

const draftOf = (schedule: ChatSchedule): Draft => ({
    ...blank(),
    id: schedule.id,
    title: schedule.title,
    prompt: schedule.prompt,
    repeat: schedule.repeat,
    at: schedule.at ?? '',
    time: schedule.time ?? '07:00',
    weekdays: schedule.weekdays.length > 0 ? schedule.weekdays : [0, 1, 2, 3, 4],
    everyHours: schedule.every_hours ?? 6,
    timeZone: schedule.time_zone,
    access: accessOf(schedule.writable_places),
    places: schedule.writable_places.filter((place) => place !== '/'),
    modelId: schedule.model_id ?? '',
});

const inputOf = (draft: Draft, enabled?: boolean): ChatScheduleInput => ({
    title: draft.title,
    prompt: draft.prompt,
    repeat: draft.repeat,
    time_zone: draft.timeZone,
    ...(draft.repeat === 'once' ? { at: draft.at } : {}),
    ...(draft.repeat === 'daily' || draft.repeat === 'weekly' ? { time: draft.time } : {}),
    ...(draft.repeat === 'weekly' ? { weekdays: draft.weekdays } : {}),
    ...(draft.repeat === 'hourly' ? { every_hours: draft.everyHours } : {}),
    ...(enabled === undefined ? {} : { enabled }),
    // Sent every time, the list's switch too: what is not sent is kept, but the form says it all.
    writable_places: placesOf(draft.access, draft.places),
    // Empty is the chat's default.
    model_id: draft.modelId,
});

const ChatScheduleDialog: React.FC<{ onClose: () => void; onOpenConversation: (sessionId: string) => void }> = ({ onClose, onOpenConversation }) => {
    const { t, i18n } = useTranslation();
    const titleId = useId();
    const { layerRef, onKeyDown } = useChatModalLayer<HTMLDivElement>(onClose);
    const transport = useChatTransport();
    const schedules = transport.schedules;
    const [data, setData] = useState<ChatSchedules | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [draft, setDraft] = useState<Draft | null>(null);
    const [busy, setBusy] = useState(false);
    // The chat's model menu: what a run may ask.
    const [models, setModels] = useState<ChatModelRow[]>([]);
    useEffect(() => {
        let cancelled = false;
        transport.fetchStatus()
            .then((status) => {
                if (!cancelled) setModels(status.models.chat.available);
            })
            // No menu: the field offers the chat's default and what the schedule has.
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, [transport]);
    const modelName = (id: string | null) => (id ? models.find((model) => model.id === id)?.label ?? id : t('chat.schedules.model.default'));
    const { PlacePicker } = useChatHost();
    const [pickingPlace, setPickingPlace] = useState(false);
    const [typedPlace, setTypedPlace] = useState('');
    const addPlace = (picked: string) => {
        const place = picked.trim();
        if (!draft || !place.startsWith('/')) return;
        if (!draft.places.includes(place)) setDraft({ ...draft, places: [...draft.places, place] });
        setTypedPlace('');
    };

    useEffect(() => {
        if (!schedules) return undefined;
        let cancelled = false;
        schedules.list()
            .then((answer) => {
                if (!cancelled) setData(answer);
            })
            .catch(() => {
                if (!cancelled) setProblem(t('chat.schedules.loadFailed'));
            });
        return () => {
            cancelled = true;
        };
    }, [schedules, t]);

    const change = async (call: () => Promise<ChatSchedules>) => {
        setBusy(true);
        setProblem(null);
        setNotice(null);
        try {
            setData(await call());
            return true;
        } catch (error) {
            setProblem(chatErrorMessage(error, t('chat.schedules.saveFailed')));
            return false;
        } finally {
            setBusy(false);
        }
    };
    const save = async () => {
        if (!schedules || !draft) return;
        const input = inputOf(draft);
        const saved = await change(() => (draft.id ? schedules.update(draft.id, input) : schedules.create(input)));
        if (saved) setDraft(null);
    };
    const runNow = async (schedule: ChatSchedule) => {
        if (!schedules) return;
        try {
            await schedules.run(schedule.id);
            setNotice(t('chat.schedules.started', { title: schedule.title }));
        } catch (error) {
            setProblem(chatErrorMessage(error, t('chat.schedules.saveFailed')));
        }
    };

    const when = (schedule: ChatSchedule): string => {
        const days = schedule.weekdays.map((day) => t(`chat.schedules.days.${day}`)).join('・');
        switch (schedule.repeat) {
            case 'once': return t('chat.schedules.rule.once', { at: (schedule.at ?? '').replace('T', ' ') });
            case 'daily': return t('chat.schedules.rule.daily', { time: schedule.time });
            case 'weekly': return t('chat.schedules.rule.weekly', { days, time: schedule.time });
            default: return t('chat.schedules.rule.hourly', { hours: schedule.every_hours });
        }
    };
    const accessText = (schedule: ChatSchedule): string => {
        const access = accessOf(schedule.writable_places);
        const permissions = access === 'places'
            ? t('chat.schedules.access.listPlaces', { places: schedule.writable_places.join('、') })
            : t(`chat.schedules.access.list.${access}`);
        return `${t('chat.schedules.model.list', { model: modelName(schedule.model_id) })} · ${permissions}`;
    };
    const timeText = (unix: number | null) => (unix === null ? '—' : new Date(unix * 1000).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }));

    const form = draft && (
        <div className={styles.form}>
            <label className={controls.fieldLabel} htmlFor={`${titleId}-name`}>{t('chat.schedules.fields.title')}</label>
            <input id={`${titleId}-name`} className={controls.glassInput} value={draft.title} maxLength={80} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
            <label className={controls.fieldLabel} htmlFor={`${titleId}-prompt`}>{t('chat.schedules.fields.prompt')}</label>
            <textarea
                id={`${titleId}-prompt`}
                className={`${controls.glassInput} ${styles.prompt}`}
                rows={4}
                value={draft.prompt}
                placeholder={t('chat.schedules.fields.promptPlaceholder')}
                onChange={(event) => setDraft({ ...draft, prompt: event.target.value })}
            />
            <span className={controls.fieldLabel}>{t('chat.schedules.fields.repeat')}</span>
            <div className={styles.choices} role="radiogroup" aria-label={t('chat.schedules.fields.repeat')}>
                {REPEATS.map((repeat) => (
                    <label key={repeat} className={styles.choice}>
                        <input type="radio" name={`${titleId}-repeat`} checked={draft.repeat === repeat} onChange={() => setDraft({ ...draft, repeat })} />
                        <span>{t(`chat.schedules.repeat.${repeat}`)}</span>
                    </label>
                ))}
            </div>
            {draft.repeat === 'once' && (
                <input type="datetime-local" className={`${controls.glassInput} ${styles.when}`} aria-label={t('chat.schedules.fields.at')} value={draft.at} onChange={(event) => setDraft({ ...draft, at: event.target.value })} />
            )}
            {(draft.repeat === 'daily' || draft.repeat === 'weekly') && (
                <input type="time" className={`${controls.glassInput} ${styles.when}`} aria-label={t('chat.schedules.fields.time')} value={draft.time} onChange={(event) => setDraft({ ...draft, time: event.target.value })} />
            )}
            {draft.repeat === 'weekly' && (
                <div className={styles.choices} role="group" aria-label={t('chat.schedules.fields.weekdays')}>
                    {DAYS.map((day) => (
                        <label key={day} className={styles.choice}>
                            <input
                                type="checkbox"
                                checked={draft.weekdays.includes(day)}
                                onChange={(event) => setDraft({ ...draft, weekdays: event.target.checked ? [...draft.weekdays, day].sort() : draft.weekdays.filter((other) => other !== day) })}
                            />
                            <span>{t(`chat.schedules.days.${day}`)}</span>
                        </label>
                    ))}
                </div>
            )}
            {draft.repeat === 'hourly' && (
                <label className={styles.choice}>
                    <input
                        type="number"
                        min={1}
                        max={168}
                        className={`${controls.glassInput} ${styles.hours}`}
                        value={draft.everyHours}
                        onChange={(event) => setDraft({ ...draft, everyHours: Number(event.target.value) })}
                    />
                    <span>{t('chat.schedules.fields.everyHours')}</span>
                </label>
            )}
            <p className={controls.fieldHint}>{t('chat.schedules.zone', { zone: draft.timeZone })}</p>
            <span className={controls.fieldLabel}>{t('chat.schedules.model.title')}</span>
            <SelectMenu
                value={draft.modelId}
                ariaLabel={t('chat.schedules.model.title')}
                onChange={(modelId) => setDraft({ ...draft, modelId })}
                options={[
                    { value: '', label: t('chat.schedules.model.default') },
                    ...models.map((model) => ({ value: model.id, label: model.label })),
                    // A model the menu no longer has stays shown, so it can be seen and changed.
                    ...(draft.modelId && !models.some((model) => model.id === draft.modelId) ? [{ value: draft.modelId, label: t('chat.schedules.model.gone', { id: draft.modelId }) }] : []),
                ]}
            />
            <span className={controls.fieldLabel}>{t('chat.schedules.access.title')}</span>
            <p className={styles.accessNote}>{t('chat.schedules.access.explain')}</p>
            {data && !data.unattended && <p className={styles.problem} role="note">{t('chat.schedules.access.adminOff')}</p>}
            <div className={styles.accessChoices} role="radiogroup" aria-label={t('chat.schedules.access.title')}>
                {ACCESSES.map((access) => (
                    <label key={access} className={styles.choice}>
                        <input type="radio" name={`${titleId}-access`} checked={draft.access === access} onChange={() => setDraft({ ...draft, access })} />
                        <span>{t(`chat.schedules.access.choice.${access}`)}</span>
                    </label>
                ))}
            </div>
            {draft.access === 'places' && (
                <div className={styles.places}>
                    {draft.places.length > 0 && (
                        <ul className={styles.placeList} aria-label={t('chat.schedules.access.places')}>
                            {draft.places.map((place) => (
                                <li key={place} className={styles.placeRow}>
                                    <span className={styles.placePath}>{place}</span>
                                    <button
                                        type="button"
                                        className={controls.iconButton}
                                        aria-label={t('chat.schedules.access.removePlace', { place })}
                                        title={t('chat.schedules.access.removePlace', { place })}
                                        onClick={() => setDraft({ ...draft, places: draft.places.filter((other) => other !== place) })}
                                    >
                                        <X size={14} />
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                    {PlacePicker ? (
                        <button type="button" className={controls.secondaryAction} onClick={() => setPickingPlace(true)}>
                            <MapPinPlus size={14} />
                            {t('chat.schedules.access.pickPlace')}
                        </button>
                    ) : (
                        <div className={styles.placeAdd}>
                            <input
                                className={controls.glassInput}
                                aria-label={t('chat.schedules.access.typePlace')}
                                placeholder="/メモ"
                                value={typedPlace}
                                onChange={(event) => setTypedPlace(event.target.value)}
                            />
                            <button type="button" className={controls.secondaryAction} disabled={!typedPlace.trim().startsWith('/')} onClick={() => addPlace(typedPlace)}>
                                {t('chat.schedules.access.addPlace')}
                            </button>
                        </div>
                    )}
                    <p className={controls.fieldHint}>{t('chat.schedules.access.byPath')}</p>
                    {pickingPlace && PlacePicker && (
                        <HostPart>
                            <PlacePicker
                                isOpen
                                onClose={() => setPickingPlace(false)}
                                pick="folder"
                                icon={<MapPinPlus size={20} />}
                                title={t('chat.schedules.access.pickTitle')}
                                submitLabel={t('chat.schedules.access.pickSubmit')}
                                onPick={(picked) => {
                                    addPlace(picked.place);
                                    setPickingPlace(false);
                                }}
                            />
                        </HostPart>
                    )}
                </div>
            )}
            {draft.access === 'full' && <p className={styles.problem}>{t('chat.schedules.access.fullWarning')}</p>}
            <div className={styles.formActions}>
                <button type="button" className={controls.secondaryAction} disabled={busy} onClick={() => setDraft(null)}>{t('chat.ui.common.cancel')}</button>
                <button
                    type="button"
                    className={controls.primaryAction}
                    disabled={busy || !draft.title.trim() || !draft.prompt.trim() || (draft.access === 'places' && draft.places.length === 0)}
                    onClick={() => void save()}
                >
                    {t('chat.ui.common.save')}
                </button>
            </div>
        </div>
    );

    return (
        <ChatPortal>
            <div data-chat-backdrop="" className={`${controls.modalBackdrop} ${controls.modalBackdropCenter} ${styles.overlay}`} onClick={onClose}>
                <div
                    ref={layerRef}
                    onKeyDown={onKeyDown}
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby={titleId}
                    className={`${controls.modalSheet} ${styles.dialog}`}
                    onClick={(event) => event.stopPropagation()}
                >
                    <div className={styles.header}>
                        <h3 id={titleId} className={styles.title}>{t('chat.schedules.title')}</h3>
                        <button type="button" className={controls.iconButton} onClick={onClose} aria-label={t('chat.ui.common.close')} title={t('chat.ui.common.close')}>
                            <X size={20} />
                        </button>
                    </div>
                    <div className={styles.body}>
                        <p className={styles.description}>{t('chat.schedules.description')}</p>
                        {problem && <p className={styles.problem} role="alert">{problem}</p>}
                        {notice && <p className={controls.fieldHint} role="status">{notice}</p>}
                        {data && !data.allowed && <p className={styles.problem} role="note">{t('chat.schedules.off')}</p>}
                        {form}
                        {data && !draft && (
                            <>
                                {data.schedules.length === 0 ? (
                                    <p className={controls.fieldHint}>{t('chat.schedules.empty')}</p>
                                ) : (
                                    <ul className={styles.list} aria-label={t('chat.schedules.title')}>
                                        {data.schedules.map((schedule) => (
                                            <li key={schedule.id} className={styles.item}>
                                                <div className={styles.itemHead}>
                                                    <label className={styles.choice}>
                                                        <input
                                                            type="checkbox"
                                                            checked={schedule.enabled}
                                                            disabled={busy || !data.allowed}
                                                            aria-label={t('chat.schedules.enabled', { title: schedule.title })}
                                                            onChange={(event) => {
                                                                const enabled = event.target.checked;
                                                                if (schedules) void change(() => schedules.update(schedule.id, inputOf(draftOf(schedule), enabled)));
                                                            }}
                                                        />
                                                        <span className={styles.itemTitle}>{schedule.title}</span>
                                                    </label>
                                                    <span className={styles.itemActions}>
                                                        <button type="button" className={controls.iconButton} aria-label={t('chat.schedules.openConversation')} title={t('chat.schedules.openConversation')} onClick={() => onOpenConversation(schedule.session_id)}>
                                                            <MessageSquare size={14} />
                                                        </button>
                                                        <button type="button" className={controls.iconButton} disabled={!data.allowed} aria-label={t('chat.schedules.runNow')} title={t('chat.schedules.runNow')} onClick={() => void runNow(schedule)}>
                                                            <Play size={14} />
                                                        </button>
                                                        <button type="button" className={controls.iconButton} aria-label={t('chat.schedules.edit')} title={t('chat.schedules.edit')} onClick={() => setDraft(draftOf(schedule))}>
                                                            <Pencil size={14} />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className={controls.iconButton}
                                                            disabled={busy}
                                                            aria-label={t('chat.schedules.remove')}
                                                            title={t('chat.schedules.remove')}
                                                            onClick={() => schedules && void change(() => schedules.remove(schedule.id))}
                                                        >
                                                            <Trash2 size={14} />
                                                        </button>
                                                    </span>
                                                </div>
                                                <p className={styles.rule}>{when(schedule)} · {schedule.time_zone}</p>
                                                <p className={styles.request}>{schedule.prompt}</p>
                                                <p className={controls.fieldHint}>{accessText(schedule)}</p>
                                                <p className={controls.fieldHint}>
                                                    {t('chat.schedules.next', { at: schedule.enabled ? timeText(schedule.next_run_at) : '—' })}
                                                    {' · '}
                                                    {t('chat.schedules.last', { at: timeText(schedule.last_run_at), status: schedule.last_status ? t(`chat.schedules.status.${schedule.last_status}`) : t('chat.schedules.status.none') })}
                                                </p>
                                                {schedule.last_error && <p className={styles.problem}>{schedule.last_error}</p>}
                                            </li>
                                        ))}
                                    </ul>
                                )}
                                {data.allowed && data.schedules.length < data.max && (
                                    <button type="button" className={controls.secondaryAction} onClick={() => setDraft(blank())}>
                                        <Plus size={14} />
                                        {t('chat.schedules.add')}
                                    </button>
                                )}
                            </>
                        )}
                    </div>
                </div>
            </div>
        </ChatPortal>
    );
};

export default ChatScheduleDialog;
