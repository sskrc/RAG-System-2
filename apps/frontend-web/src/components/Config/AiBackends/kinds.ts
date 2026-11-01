import { AI_SERVICE_TRAITS } from '@rag-system/ai-types/aiSettings';
import type { AiEndpoint, Purpose, RowField, ServiceTraits } from '@rag-system/ai-types/aiSettings';

/**
 * What each service of an endpoint row is: which fields its row carries and
 * which uses it can serve. The table is the backend's (`common::ai_backends`,
 * written into `aiSettings.generated.ts`, `@rag-system/ai-types`), so the screen never looks at a
 * service's name to decide what to draw; it reads the row of this table.
 */

export type { Purpose, RowField };
export type AiServiceKind = ServiceTraits;
/** The row as the settings hold it. */
export type BackendRow = AiEndpoint;

/**
 * Every use the "何に使うか" panel assigns rows to, in the order it lists
 * them. Speech, separation and the generators are not assigned: every row
 * of their service is used (ai-purpose-assignments-2026-10-26.md).
 */
export const PURPOSES: readonly Purpose[] = ['chat', 'caption', 'subtitle_translation'];

export const SERVICE_KINDS: readonly AiServiceKind[] = AI_SERVICE_TRAITS;

export const kindOf = (kinds: readonly AiServiceKind[], service: string): AiServiceKind | undefined =>
    kinds.find((kind) => kind.service === service);

export const hasField = (kind: AiServiceKind | undefined, field: RowField): boolean => Boolean(kind?.fields.includes(field));

/** The fields of the "上限" block: limits, the engine's version and licence, the models users may ask a separation for. */
const LIMIT_FIELDS: readonly RowField[] = ['max_images', 'max_image_side', 'max_duration', 'license_note', 'allowed_models'];

/** Whether the service's row has any of them. */
export const hasLimitFields = (kind: AiServiceKind | undefined): boolean => LIMIT_FIELDS.some((field) => hasField(kind, field));

/** A service whose rows name a model (the LLM family). */
export const takesModel = (kind: AiServiceKind | undefined): boolean => hasField(kind, 'model');
