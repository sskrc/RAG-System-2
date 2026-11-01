import { describe, expect, it } from 'vitest';
import { EDITOR_LANGUAGES, editorLanguageOf } from '../editorLanguages';
import { FILE_KIND_EXTENSIONS, kindsOf } from '@rag-system/ui-kit/utils/fileExtensions';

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
