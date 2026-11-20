import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appDir, chatDir } from './sourceRoots';
import { specifiersOfText } from './sourceImports';
import { sourceFiles } from './style/styleSites';

/**
 * The chat (`src/chat/`) is mounted only as `RagSystemChat`: a bare `AIChat`
 * has no host and no transport, and throws on its first read of them.
 * `RagSystemChat/` is the one place that names the chat's component and its
 * host and transport contexts.
 */

const hostDir = join(appDir, 'components', 'RagSystemChat') + sep;
const appFiles = sourceFiles.filter((file) => file.path.startsWith(appDir) && /\.tsx?$/.test(file.path));

describe('the chat in the app', () => {
    it('is mounted only through RagSystemChat', () => {
        expect(appFiles.length).toBeGreaterThan(100);
        const bare = appFiles
            .filter((file) => !file.path.startsWith(hostDir))
            .filter((file) => !file.path.startsWith(chatDir))
            // Parsing the whole app is slow; only a file that says "AIChat" can import it.
            .filter((file) => file.text.includes('AIChat'))
            .filter((file) => specifiersOfText(file.path, file.text).some((specifier) => specifier.startsWith('.') && /\/chat\/AIChat$/.test(specifier)))
            .map((file) => relative(appDir, file.path));
        expect(bare).toEqual([]);
        // The test sees the host's own mount.
        expect(readFileSync(join(hostDir, 'RagSystemChat.tsx'), 'utf8')).toContain('../../chat/AIChat');
    });
});
