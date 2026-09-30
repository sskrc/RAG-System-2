import { describe, expect, it } from 'vitest';
import { transform } from 'sucrase';
import { compileTsxPreview, TSX_PREVIEW_PICK_COMPONENT, TSX_PREVIEW_PRELUDE } from '../tsxPreviewModule';

type Element = { type: unknown; props: Record<string, unknown> | null; children: unknown[] };

// Stand-ins for the frame's runtime modules, shaped like module namespaces:
// React itself on `default`, the API also as named exports.
const createElement = (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): Element =>
    ({ type, props, children });
const ReactDefault = { createElement, Fragment: 'Fragment' };
const runtimeModules = {
    react: { default: ReactDefault, createElement, Fragment: 'Fragment', useState: (initial: unknown) => [initial, () => {}] },
    'react-dom/client': { default: { createRoot: () => ({}) }, createRoot: () => ({}) },
    'lucide-react': { Star: 'StarIcon' },
};

/** Runs compiled code the way the frame does: prelude and code in one block, then the pick. */
function runCompiled(compiled: string): unknown {
    const body = new Function(
        '__runtimeModules',
        'React',
        `'use strict';\n${TSX_PREVIEW_PRELUDE}\n${compiled}\nreturn ${TSX_PREVIEW_PICK_COMPONENT};`,
    );
    return body(runtimeModules, ReactDefault);
}

const run = (source: string) => runCompiled(compileTsxPreview(source));

const APP_WITH_IMPORTS = `
import React, { useState } from 'react';
import { Star } from 'lucide-react';
import type { FC } from 'react';

type Props = { label?: string };

const Badge: FC<Props> = ({ label = 'hi' }) => <span className="badge">{label}</span>;

export default function App() {
    const [count] = useState(3);
    return <><Star /><Badge label={String(count)} /></>;
}
`;

describe('compileTsxPreview (PA-247)', () => {
    it('leaves no import or export declaration behind', () => {
        const compiled = compileTsxPreview(APP_WITH_IMPORTS);
        expect(compiled).not.toMatch(/^\s*(import|export)\s/m);
    });

    it('would not even parse with only the typescript and jsx transforms', () => {
        const old = transform(APP_WITH_IMPORTS, {
            transforms: ['typescript', 'jsx'],
            jsxPragma: 'React.createElement',
            jsxFragmentPragma: 'React.Fragment',
        }).code;
        expect(() => runCompiled(old)).toThrow(SyntaxError);
    });

    it('runs a file that imports React, a hook and an icon, and renders its default export', () => {
        const App = run(APP_WITH_IMPORTS) as () => Element;
        expect(typeof App).toBe('function');
        const tree = App();
        expect(tree.type).toBe('Fragment');
        const [star, badge] = tree.children as Element[];
        expect(star.type).toBe('StarIcon');
        expect(badge.props).toMatchObject({ label: '3' });
        // The inner component renders through React's default export.
        const inner = (badge.type as (p: unknown) => Element)(badge.props);
        expect(inner).toMatchObject({ type: 'span', props: { className: 'badge' }, children: ['3'] });
    });

    it('still finds a top-level App that is not exported', () => {
        const App = run('const App = () => <div>plain</div>;') as () => Element;
        expect(App().children).toEqual(['plain']);
    });

    it('names the modules it can provide when a file imports another one', () => {
        // (An import whose binding is never used is dropped by the TypeScript
        // transform, as if it were type-only, so this one is used.)
        expect(() => run("import { motion } from 'framer-motion';\nexport default () => <motion.div />;"))
            .toThrow(/can only import react, react-dom\/client, lucide-react \(the file imports "framer-motion"\)/);
    });

    it('keeps a literal </script> from ending the frame script', () => {
        const compiled = compileTsxPreview('export default () => "a </script> b";');
        expect(compiled).not.toMatch(/<\/script/i);
        expect((runCompiled(compiled) as () => string)()).toBe('a </script> b');
    });
});
