import yaml from 'js-yaml';

/**
 * The language the text editor (Monaco) highlights a file in, by extension.
 * One row per text extension: a text extension with no row fails
 * `editorLanguages.test.ts`, so a format added to `FILE_KIND_EXTENSIONS` has
 * to say how its text is highlighted. It used to be a table inside
 * `TextEditor.tsx` that a new format could silently be left out of
 * (AR-82).
 *
 * `'guess'` is a row too: the language comes from the content (JSON, XML or
 * YAML when it parses, else plain text), for an extension whose text could be
 * anything (`.txt`, `.log`, `.csv`).
 */
const GUESS_FROM_CONTENT = 'guess';

export const EDITOR_LANGUAGES: Readonly<Record<string, string>> = {
    'js': 'javascript',
    'ts': 'typescript',
    'tsx': 'typescript',
    'jsx': 'javascript',
    'rs': 'rust',
    'py': 'python',
    'rb': 'ruby',
    'md': 'markdown',
    'markdown': 'markdown',
    'mdown': 'markdown',
    'mkd': 'markdown',
    'mkdn': 'markdown',
    'json': 'json',
    'html': 'html',
    'htm': 'html',
    'mhtml': 'html',
    'css': 'css',
    'yml': 'yaml',
    'yaml': 'yaml',
    'toml': 'toml',
    'sh': 'shell',
    'sql': 'sql',
    'cpp': 'cpp',
    'cc': 'cpp',
    'c': 'c',
    'go': 'go',
    'ino': 'cpp',
    'php': 'php',
    'xml': 'xml',
    'xsd': 'xml',
    'bat': 'bat',
    'cmd': 'bat',
    'vbs': 'vb',
    'ini': 'ini',
    'htaccess': 'ini',
    'config': 'ini',
    'user': 'xml',
    'ps1': 'powershell',
    'kt': 'kotlin',
    'cs': 'csharp',
    'java': 'java',
    'vb': 'vb',
    'asm': 'nasm',
    'diff': 'diff',
    'patch': 'diff',
    'tex': 'latex',
    'json5': 'json',
    'eps': 'postscript',
    'toon': 'plaintext',
    'list': 'plaintext',
    'jsonl': 'plaintext',
    'ndjson': 'plaintext',
    'dot': 'plaintext',
    'gv': 'plaintext',
    'adoc': 'plaintext',
    'asciidoc': 'plaintext',
    'srt': 'plaintext',
    'vtt': 'plaintext',
    'ass': 'plaintext',
    'ssa': 'plaintext',
    'lrc': 'plaintext',
    // ABC notation: its `V: Vocal` lines would send every edit through the YAML guess below.
    'abc': 'plaintext',
    'mmd': 'plaintext',
    'puml': 'plaintext',
    'plantuml': 'plaintext',
    'pu': 'plaintext',
    // Whatever the content looks like.
    'txt': GUESS_FROM_CONTENT,
    'h': GUESS_FROM_CONTENT,
    'hpp': GUESS_FROM_CONTENT,
    'csv': GUESS_FROM_CONTENT,
    'log': GUESS_FROM_CONTENT,
    'tlh': GUESS_FROM_CONTENT,
    'vsh': GUESS_FROM_CONTENT,
    'ahk': GUESS_FROM_CONTENT,
    'dat': GUESS_FROM_CONTENT,
    'cfg': GUESS_FROM_CONTENT,
    'unity': GUESS_FROM_CONTENT,
    'prefab': GUESS_FROM_CONTENT,
    'anim': GUESS_FROM_CONTENT,
    'controller': GUESS_FROM_CONTENT,
    'spriteatlas': GUESS_FROM_CONTENT,
    'physicmaterial': GUESS_FROM_CONTENT,
    'rendertexture': GUESS_FROM_CONTENT,
    'mat': GUESS_FROM_CONTENT,
    'asset': GUESS_FROM_CONTENT,
    'meta': GUESS_FROM_CONTENT,
    'shader': GUESS_FROM_CONTENT,
    'frag': GUESS_FROM_CONTENT,
    'fx': GUESS_FROM_CONTENT,
    'fxh': GUESS_FROM_CONTENT,
    'cginc': GUESS_FROM_CONTENT,
    'hdrpterraintoolshader': GUESS_FROM_CONTENT,
    'urpterraintoolshader': GUESS_FROM_CONTENT,
    'compute': GUESS_FROM_CONTENT,
    'bval': GUESS_FROM_CONTENT,
    'bvec': GUESS_FROM_CONTENT,
    'cube': GUESS_FROM_CONTENT,
    'qml': GUESS_FROM_CONTENT,
    'xib': GUESS_FROM_CONTENT,
    'storyboard': GUESS_FROM_CONTENT,
    'ui': GUESS_FROM_CONTENT,
    'dialog': GUESS_FROM_CONTENT,
    'traceevents': GUESS_FROM_CONTENT,
    'dwi': GUESS_FROM_CONTENT,
    'osu': GUESS_FROM_CONTENT,
    'prototxt': GUESS_FROM_CONTENT,
    'pbtxt': GUESS_FROM_CONTENT,
    'param': GUESS_FROM_CONTENT,
    'params': GUESS_FROM_CONTENT,
    'tnnproto': GUESS_FROM_CONTENT,
};

/** The editor language of this extension (the last dot segment, lowercased), or null to guess it from the content. */
/** How much of the text the guess reads (editor-open-speed-2026-12-15.md S3). */
export const LANGUAGE_GUESS_CHARS = 64 * 1024;

/**
 * The language of a text whose extension does not say: JSON, XML or YAML when
 * its head reads as one, else plain text. Only the head, cut at a line end, is
 * read: a long file is told by its start, and a JSON longer than that reads
 * as plain text.
 */
export const guessEditorLanguage = (text: string): string => {
    let head = text;
    if (text.length > LANGUAGE_GUESS_CHARS) {
        const cut = text.lastIndexOf('\n', LANGUAGE_GUESS_CHARS);
        head = text.slice(0, cut > 0 ? cut : LANGUAGE_GUESS_CHARS);
    }
    const trimmed = head.trim();
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        try { JSON.parse(trimmed); return 'json'; } catch { /* not JSON */ }
    }
    if (trimmed.startsWith('<') && (trimmed.toLowerCase().startsWith('<?xml') || trimmed.endsWith('>'))) {
        return 'xml';
    }
    if (trimmed.includes(': ') && !trimmed.startsWith('{')) {
        try { if (typeof yaml.load(trimmed) === 'object') return 'yaml'; } catch { /* not YAML */ }
    }
    return 'plaintext';
};

export const editorLanguageOf = (extension: string): string | null => {
    const language = EDITOR_LANGUAGES[extension];
    return language === undefined || language === GUESS_FROM_CONTENT ? null : language;
};
