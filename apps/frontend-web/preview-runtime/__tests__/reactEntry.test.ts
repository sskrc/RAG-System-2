import { describe, expect, it } from 'vitest';
import * as reactModule from 'react';
import * as reactDomClient from 'react-dom/client';

import * as previewReact from '../react';
import * as previewReactDomClient from '../react-dom-client';

// The `.tsx` preview iframe imports React through these entries. They have to
// re-export every name by hand (React is CommonJS, so `export *` expands to
// nothing), which means a React upgrade can silently drop an export from the
// preview while the app itself keeps working. Catch that here instead.
const isInternal = (name: string) => name.startsWith('__');

const publicExports = (mod: object) =>
    Object.keys(mod)
        .filter((name) => name !== 'default' && !isInternal(name))
        .sort();

describe('tsx preview runtime entries', () => {
    it('re-exports every public React name', () => {
        expect(publicExports(previewReact)).toEqual(publicExports(reactModule));
    });

    it('re-exports every public react-dom/client name', () => {
        expect(publicExports(previewReactDomClient)).toEqual(publicExports(reactDomClient));
    });

    it('exposes React as the default export so `import React from "react"` works', () => {
        expect(previewReact.default).toBe(
            (reactModule as unknown as { default?: unknown }).default ?? reactModule
        );
    });
});
