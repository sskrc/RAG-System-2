import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { appDir } from './sourceRoots';
import { specifiersOfText } from './sourceImports';
import { sourceFiles } from './style/styleSites';

/**
 * The chat is a package (`@rag-system/chat-ui`, ai-router-2026-11-01.md F6c),
 * and the app holds it in two ways.
 *
 * It is mounted only as `RagSystemChat`: a bare `AIChat` has no host and no
 * transport, and throws on its first read of them. `RagSystemChat/` is the one
 * place that names the package's component and its host and transport
 * contexts.
 *
 * And it is read through the package's `exports` and nothing else: no file of
 * the app names a path into the package's `src/`. What the package may reach
 * is `packageBoundary.test.ts` of the package.
 */

const hostDir = join(appDir, 'components', 'RagSystemChat') + sep;
const appFiles = sourceFiles.filter((file) => file.path.startsWith(appDir) && /\.tsx?$/.test(file.path));

describe('the chat in the app', () => {
    it('is mounted only through RagSystemChat', () => {
        expect(appFiles.length).toBeGreaterThan(100);
        const bare = appFiles
            .filter((file) => !file.path.startsWith(hostDir))
            // Parsing the whole app is slow; only a file that says "chat-ui" can import it.
            .filter((file) => file.text.includes('chat-ui'))
            .filter((file) => specifiersOfText(file.path, file.text).includes('@rag-system/chat-ui/AIChat'))
            .map((file) => relative(appDir, file.path));
        expect(bare).toEqual([]);
        // The test sees the host's own mount.
        expect(readFileSync(join(hostDir, 'RagSystemChat.tsx'), 'utf8')).toContain('@rag-system/chat-ui/AIChat');
    });

    it('is read through the package\'s exports, not by a path into it', () => {
        const chatSrc = fileURLToPath(new URL('../../../chat-ui/src/', import.meta.url));
        const byPath = appFiles
            .filter((file) => specifiersOfText(file.path, file.text).some((specifier) => /chat-ui\/src\b/.test(specifier) || (specifier.startsWith('.') && join(file.path, '..', specifier).startsWith(chatSrc))))
            .map((file) => relative(appDir, file.path));
        expect(byPath).toEqual([]);
    });
});
