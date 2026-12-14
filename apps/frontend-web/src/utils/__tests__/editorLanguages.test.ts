import { describe, expect, it } from 'vitest';
import { EDITOR_LANGUAGES, LANGUAGE_GUESS_CHARS, editorLanguageOf, guessEditorLanguage } from '../editorLanguages';
import { FILE_KIND_EXTENSIONS, kindsOf } from '../fileExtensions';

const lastSegment = (extension: string) => extension.split('.').pop() ?? extension;

describe('the editor language table (AR-82)', () => {
  it('has a row for every text extension, so a new text format has to say how it is highlighted', () => {
    const missing = FILE_KIND_EXTENSIONS.text.filter((extension) => !(lastSegment(extension) in EDITOR_LANGUAGES));
    expect(missing).toEqual([]);
  });

  it('has no row for an extension no kind claims', () => {
    const orphans = Object.keys(EDITOR_LANGUAGES).filter((extension) => kindsOf(`file.${extension}`).size === 0);
    expect(orphans).toEqual([]);
  });

  it('reads the language by extension, and leaves a guess to the content', () => {
    expect(editorLanguageOf('rs')).toBe('rust');
    expect(editorLanguageOf('mkdn')).toBe('markdown');
    expect(editorLanguageOf('txt')).toBeNull();
    expect(editorLanguageOf('nope')).toBeNull();
  });
});

describe('guessEditorLanguage (editor-open-speed-2026-12-15.md S3)', () => {
  it('tells JSON, XML and YAML apart from plain text', () => {
    expect(guessEditorLanguage('{"a": [1, 2]}')).toBe('json');
    expect(guessEditorLanguage('[1, 2]')).toBe('json');
    expect(guessEditorLanguage('<?xml version="1.0"?>\n<a/>')).toBe('xml');
    expect(guessEditorLanguage('<a><b/></a>')).toBe('xml');
    expect(guessEditorLanguage('name: x\nlist:\n  - 1\n')).toBe('yaml');
    expect(guessEditorLanguage('just some words')).toBe('plaintext');
    expect(guessEditorLanguage('{ not json')).toBe('plaintext');
  });

  it('reads only the head of a long text, cut at a line end', () => {
    const yamlish = Array.from({ length: Math.ceil((LANGUAGE_GUESS_CHARS * 4) / 20) }, (_, i) => `key_${i}: some value`).join('\n');
    // Past the head the text stops being YAML; only the head is read.
    expect(guessEditorLanguage(`${yamlish}\n: : not yaml {[\n`)).toBe('yaml');
    const lines = '0123456789\n'.repeat(LANGUAGE_GUESS_CHARS);
    const started = performance.now();
    expect(guessEditorLanguage(lines)).toBe('plaintext');
    expect(performance.now() - started).toBeLessThan(200);
  });
});
