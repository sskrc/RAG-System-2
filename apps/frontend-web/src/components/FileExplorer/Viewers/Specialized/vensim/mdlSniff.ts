// `.mdl` is a Vensim model and also an older Simulink model (`Model {`). Kept
// apart from the viewer so the dispatcher that asks does not load it.

/** The line that starts a Vensim model's sketch. */
const SKETCH_MARK = '\\\\\\---///';

/**
 * Whether the head of a `.mdl` file is a Vensim model: the `{UTF-8}` mark, an
 * equation's `name = … ~ units ~ comment |`, or the sketch's mark.
 */
export const looksLikeVensimMdl = (head: Uint8Array): boolean => {
    const text = new TextDecoder().decode(head).replace(/^\uFEFF/, '');
    return /^\s*\{UTF-8\}/.test(text) || /~[^~|]*~[^|]*\|/.test(text) || text.includes(SKETCH_MARK);
};
