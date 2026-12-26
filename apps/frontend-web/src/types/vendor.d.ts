// Type stubs for dependencies that ship without TypeScript definitions.
declare module 'shpjs';
declare module 'fit-file-parser';
declare module '@asciidoctor/core';

// Without this the `*.mjs` wildcard of utaformatix-core.d.ts types it as a namespace.
declare module 'katex/dist/contrib/auto-render.mjs' {
    const renderMathInElement: typeof import('katex/contrib/auto-render').default;
    export default renderMathInElement;
}
