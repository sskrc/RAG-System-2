/**
 * A scene read from a `.excalidraw` file, cleaned before it goes to the
 * Excalidraw component (SD-83, security-review-2026-10-10.md).
 *
 * The component draws what the file says. An `iframe` element carries HTML
 * (`customData.generationData.html`) that it puts in a frame's `srcdoc`; an
 * `embeddable` element becomes an iframe of a page elsewhere; and a file's
 * `dataURL` is handed to `new Image().src` as it is, so it can name any URL.
 * The frames are sandboxed without `allow-same-origin`, but nothing keeps the
 * HTML in one from loading images and styles from the file's author, posting a
 * form, or moving the frame to a page of theirs. So neither element is kept,
 * and an image is kept only when its bytes are in the file.
 */

export interface ExcalidrawScene {
    elements?: unknown[];
    appState?: Record<string, unknown>;
    files?: Record<string, unknown>;
}

/** Element types that load HTML or a page. */
const FRAMED_ELEMENT_TYPES: ReadonlySet<string> = new Set(['iframe', 'embeddable']);

/** An image whose bytes are the data URL itself. */
const IMAGE_DATA_URL = /^data:image\/[a-z0-9.+-]+[;,]/i;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

export const sanitizeExcalidrawScene = (scene: ExcalidrawScene): { elements: unknown[]; files: Record<string, unknown> } => {
    const elements = (scene.elements ?? []).filter(
        (element) => isRecord(element) && !(typeof element.type === 'string' && FRAMED_ELEMENT_TYPES.has(element.type.toLowerCase())),
    );
    const files: Record<string, unknown> = {};
    for (const [id, file] of Object.entries(isRecord(scene.files) ? scene.files : {})) {
        if (isRecord(file) && typeof file.dataURL === 'string' && IMAGE_DATA_URL.test(file.dataURL)) {
            files[id] = file;
        }
    }
    return { elements, files };
};
