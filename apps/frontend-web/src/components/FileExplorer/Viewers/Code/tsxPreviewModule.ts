/**
 * Compiling a `.tsx` / `.jsx` file for the preview frame.
 *
 * The compiled code is pasted into a block inside the frame's module script,
 * so ES `import` / `export` must not survive: an import declaration is only
 * legal at a module's top level, and with the `typescript` and `jsx`
 * transforms alone every file that imported React was a syntax error, which
 * the frame then reported eight seconds later as "the runtime could not be
 * loaded" (PA-247). The `imports` transform turns them into `require()` and
 * `exports.x = ...`, and TSX_PREVIEW_PRELUDE supplies the `require`, `module`
 * and `exports` that code expects, handing out the frame's own copies of the
 * runtime modules (the ones in its import map).
 */
import { transform } from 'sucrase';

export function compileTsxPreview(source: string): string {
    const code = transform(source, {
        transforms: ['typescript', 'jsx', 'imports'],
        jsxPragma: 'React.createElement',
        jsxFragmentPragma: 'React.Fragment',
    }).code;
    // The result is inlined into a <script> element, where a literal
    // "</script" (say, in a string) would end the element early. `<\/` means
    // the same thing in every place JavaScript can hold that text.
    return code.replace(/<\/script/gi, '<\\/script');
}

/**
 * Plain JavaScript, placed in the frame right before the compiled code and in
 * the same block. Expects `__runtimeModules` (specifier -> module namespace)
 * in scope. Each namespace is handed out marked `__esModule`, which is what
 * sucrase's interop helpers check before reading `.default`, so a default
 * import gets React itself and a named import gets the named export.
 */
export const TSX_PREVIEW_PRELUDE = `
const module = { exports: {} };
const exports = module.exports;
const __requireCache = {};
const require = (name) => {
    if (!Object.prototype.hasOwnProperty.call(__runtimeModules, name)) {
        throw new Error('This preview can only import ' + Object.keys(__runtimeModules).join(', ') + ' (the file imports "' + name + '").');
    }
    return __requireCache[name] ??= Object.assign({ __esModule: true }, __runtimeModules[name]);
};
`;

/**
 * JavaScript that evaluates to the component the frame should render, read
 * after the compiled code ran: the default export, a module that is itself
 * the component (`export =`), or a top-level `App`.
 */
export const TSX_PREVIEW_PICK_COMPONENT =
    "(module.exports.default || (typeof module.exports === 'function' ? module.exports : null) || (typeof App !== 'undefined' ? App : null))";
