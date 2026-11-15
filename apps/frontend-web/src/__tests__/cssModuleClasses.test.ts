import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { chatDir } from './sourceRoots';

/**
 * A class a component takes from its CSS Module (`styles.name`) must be
 * defined there. A class that is not comes out `undefined`: no error, no
 * type error, and the element loses its style. It happened when the card's
 * rules moved to their own module and one line of the old file still named
 * one of them (ai-router-2026-11-01.md F4).
 *
 * Read for the chat's package and RAG-System's host of it, where the card
 * rules moved, and for the shared components (the dialogs, the Markdown renderer, the shortcut sheet) that
 * were the kit's before ui-kit was taken apart; the rule is for every component, and a file that breaks it elsewhere
 * is to be fixed, then added here.
 */
const srcDir = fileURLToPath(new URL('..', import.meta.url));
/** [the root a folder is read in, the folder]: the chat's package, RAG-System's host of it, and the shared components. */
const FOLDERS: [string, string][] = [
    [chatDir, '.'],
    [srcDir, 'components/RagSystemChat'],
    [srcDir, 'components/common'],
    [srcDir, 'components/Markdown'],
    [srcDir, 'shortcuts'],
];

const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return walk(path);
        return /\.tsx$/.test(entry.name) ? [path] : [];
    });

/** `import <name> from './X.module.css'` → the local name and the file. */
const IMPORT = /import\s+(\w+)\s+from\s+'(\.[^']*\.module\.css)'/g;

describe('the classes a component takes from its CSS Module', () => {
    it('are all defined in it', () => {
        const missing: string[] = [];
        let checked = 0;
        for (const [root, folder] of FOLDERS) {
            for (const file of walk(join(root, folder))) {
                const source = readFileSync(file, 'utf8');
                for (const [, local, cssPath] of source.matchAll(IMPORT)) {
                    const cssFile = join(dirname(file), cssPath);
                    expect(existsSync(cssFile), `${relative(root, file)} imports ${cssPath}`).toBe(true);
                    const defined = new Set([...readFileSync(cssFile, 'utf8').matchAll(/\.([A-Za-z_][\w-]*)/g)].map((match) => match[1]));
                    for (const [, name] of source.matchAll(new RegExp(`\\b${local}\\.([A-Za-z_]\\w*)`, 'g'))) {
                        checked += 1;
                        if (!defined.has(name)) missing.push(`${relative(root, file)}: ${local}.${name} is not in ${cssPath}`);
                    }
                }
            }
        }
        expect(checked).toBeGreaterThan(200);
        expect(missing).toEqual([]);
    });
});
