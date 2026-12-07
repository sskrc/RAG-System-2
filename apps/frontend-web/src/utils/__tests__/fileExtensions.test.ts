import { describe, expect, it } from 'vitest';
import { FILE_KINDS, FILE_KIND_EXTENSIONS, SERVER_THUMBNAIL_EXTENSIONS, extensionOf, hasAnyKind, hasKind, kindsOf, suffixesOf } from '../fileExtensions';
import * as fileUtils from '../fileUtils';

describe('extensionOf', () => {
    it('lowercases the last dot segment', () => {
        expect(extensionOf('Photo.JPG')).toBe('jpg');
        expect(extensionOf('a.b.TAR.gz')).toBe('gz');
    });

    it('treats a name with no dot as having no extension', () => {
        // `'png'.split('.').pop()` is `'png'`, which used to make a file
        // literally named `png` an image. It is not one.
        expect(extensionOf('png')).toBe('');
        expect(extensionOf('Makefile')).toBe('');
        expect(fileUtils.isImageFile('png')).toBe(false);
    });

    it('still resolves a leading-dot name, which is a real case here', () => {
        // `.htaccess` is in the text extension list on purpose.
        expect(extensionOf('.htaccess')).toBe('htaccess');
        expect(fileUtils.isTextFile('.htaccess')).toBe(true);
    });

    it('returns nothing for empty input', () => {
        expect(extensionOf('')).toBe('');
        expect(extensionOf('.')).toBe('');
    });
});

describe('the kind table', () => {
    it('lists no extension twice inside one kind', () => {
        const duplicated: string[] = [];
        for (const kind of FILE_KINDS) {
            const seen = new Set<string>();
            for (const extension of FILE_KIND_EXTENSIONS[kind]) {
                if (seen.has(extension)) duplicated.push(`${kind}:${extension}`);
                seen.add(extension);
            }
        }
        expect(duplicated).toEqual([]);
    });

    // A compound suffix (`nii.gz`) is fine; an empty part, a leading or a
    // trailing dot is not.
    it('holds only lowercase extensions without empty parts', () => {
        const malformed: string[] = [];
        for (const kind of FILE_KINDS) {
            for (const extension of FILE_KIND_EXTENSIONS[kind]) {
                if (extension !== extension.toLowerCase() || extension.split('.').some((part) => !part)) {
                    malformed.push(`${kind}:${extension}`);
                }
            }
        }
        expect(malformed).toEqual([]);
    });

    it('matches every extension it lists', () => {
        const misses: string[] = [];
        for (const kind of FILE_KINDS) {
            for (const extension of FILE_KIND_EXTENSIONS[kind]) {
                if (!hasKind(`sample.${extension}`, kind)) misses.push(`${kind}:${extension}`);
            }
        }
        expect(misses).toEqual([]);
    });
});

describe('lookup helpers', () => {
    it('reports every kind claiming an extension', () => {
        // Overlap is normal and intentional: a .shader is a Unity asset, a
        // shader and plain text all at once.
        expect([...kindsOf('a.shader')].sort()).toEqual(['shader', 'text', 'unity']);
    });

    it('returns nothing for an unknown extension', () => {
        expect(kindsOf('a.zzzz').size).toBe(0);
        expect(hasKind('a.zzzz', 'text')).toBe(false);
    });

    it('matches any of several kinds', () => {
        expect(hasAnyKind('a.gpx', ['kml', 'gpx'])).toBe(true);
        expect(hasAnyKind('a.gpx', ['kml', 'kmz'])).toBe(false);
    });
});

describe('predicates that the table cannot express on its own', () => {
    it('separates .tar.gz (archive) from .gz (single gzipped file)', () => {
        expect(fileUtils.isArchiveFile('a.tar.gz')).toBe(true);
        expect(fileUtils.isGzipFile('a.tar.gz')).toBe(false);
        expect(fileUtils.isGzipFile('a.gz')).toBe(true);
        expect(fileUtils.isGzipFile('a.svgz')).toBe(true);
        expect(fileUtils.isArchiveFile('a.tar.bz2')).toBe(true);
        expect(fileUtils.isArchiveFile('a.zip')).toBe(true);
    });

    it('gives .nii.gz to NIfTI rather than the gzip viewer', () => {
        expect(fileUtils.isNiftiFile('brain.nii.gz')).toBe(true);
        expect(fileUtils.isNiftiFile('brain.NII')).toBe(true);
        expect(fileUtils.isGzipFile('brain.nii.gz')).toBe(false);
        expect(fileUtils.isNiftiFile('notes.gz')).toBe(false);
    });

    it('leaves the colliding extensions with their existing owners', () => {
        // Molecular XYZ and FITS `.fit` exist, but point clouds and Garmin FIT
        // had these first.
        expect(fileUtils.isMoleculeFile('a.xyz')).toBe(false);
        expect(fileUtils.is3DFile('a.xyz')).toBe(true);
        expect(fileUtils.isFitsFile('a.fit')).toBe(false);
        expect(fileUtils.isFitsFile('a.fits')).toBe(true);
    });

    it('accepts the compound ebook suffix', () => {
        expect(fileUtils.isEbookFile('book.fb2.zip')).toBe(true);
        expect(fileUtils.isEbookFile('book.fb2')).toBe(true);
        expect(fileUtils.isEbookFile('book.zip')).toBe(false);
    });

    it('accepts model files named by suffix or by exact basename', () => {
        expect(fileUtils.isModelFile('m.onnx')).toBe(true);
        expect(fileUtils.isModelFile('m.onnx.data')).toBe(true);
        expect(fileUtils.isModelFile('weights/pytorch_model.bin')).toBe(true);
        expect(fileUtils.isModelFile('m.safetensors.index.json')).toBe(true);
        // A plain .bin is deliberately not a model: too many things are .bin.
        expect(fileUtils.isModelFile('m.bin')).toBe(false);
    });

    it('keeps .bin out of the ROM detection', () => {
        expect(fileUtils.isRomFile('game.bin')).toBe(false);
        expect(fileUtils.isRomFile('game.nes')).toBe(true);
        expect(fileUtils.getRomSystem('game.nes')).toBe('fceumm');
        expect(fileUtils.isPotentiallyRom('game.bin')).toBe(true);
    });
});

// architecture-review-viewer-extensions-2026-10-18.md: a name is the kinds of
// its longest suffix the table knows, or of its whole name.
describe('compound suffixes and file names', () => {
    it('lists the suffixes longest first', () => {
        expect(suffixesOf('dir/brain.NII.gz')).toEqual(['nii.gz', 'gz']);
        expect(suffixesOf('.htaccess')).toEqual(['htaccess']);
        expect(suffixesOf('Makefile')).toEqual([]);
    });

    it('takes the longest suffix with a kind', () => {
        expect([...kindsOf('brain.nii.gz')]).toEqual(['nifti']);
        expect([...kindsOf('notes.txt.gz')]).toEqual(['gzip']);
        expect([...kindsOf('backup.tar.gz')]).toEqual(['archive']);
        expect([...kindsOf('book.fb2.zip')]).toEqual(['ebook']);
        expect(hasKind('jquery.min.js', 'text')).toBe(true);
        // A compound suffix names every kind it has: the index is JSON too.
        expect(hasKind('m.safetensors.index.json', 'model')).toBe(true);
        expect(hasKind('m.safetensors.index.json', 'text')).toBe(true);
    });

    it('lets a whole file name decide', () => {
        expect([...kindsOf('ckpt/pytorch_model.bin')]).toEqual(['model', 'binary']);
        expect(hasKind('other.bin', 'model')).toBe(false);
    });
});

// fm-music-viewer-2026-11-14.md §4: the FM-music kinds hold only extensions no
// other kind has, and leave out the ones that other formats own.
describe('the FM music kinds', () => {
    const exclusive = FILE_KIND_EXTENSIONS.fmMusic as readonly string[];
    const shared = FILE_KIND_EXTENSIONS.fmMusicShared as readonly string[];

    it('hold exactly the planned extensions', () => {
        expect([...exclusive].sort()).toEqual([
            'ay', 'dro', 'gbs', 'gym', 'hes', 'kss', 'm26', 'm86', 'mbm', 'mgs',
            'mnd', 'mpk', 'nrd', 'nsf', 'nsfe', 'opi', 'opx', 'ovi', 'ozi', 's98', 'sap',
            'spc', 'vgm', 'vgz', 'xgm',
        ]);
        // .m2 is Macaulay2's source and .mz is not PMD's alone: they are told by the head, as .m is
        // the voice files (F11) have no mark inside: `.dmp` is a Windows memory dump too
        expect([...shared].sort()).toEqual(['bgm', 'dmf', 'dmp', 'fur', 'm', 'm2', 'mdx', 'muc', 'mz', 'opm', 'syx', 'tfi', 'y12']);
    });

    it('share no extension with each other or with any other kind', () => {
        const owners: string[] = [];
        for (const extension of [...exclusive, ...shared]) {
            const kinds = [...kindsOf(`sample.${extension}`)];
            const own = kinds.filter((kind) => kind !== 'fmMusic' && kind !== 'fmMusicShared');
            // `.dmf` is X-Tracker's module too (the tracker kind): told by the mark of its unpacked head (furnaceSniff.ts)
            // `.gbs` is a Gerber layer too and `.spc` a spectrum (signalSpc): the registry rows sniff those two (registry.test.ts)
            // `.dmp` is a Windows minidump too (devForensic, Q13): its row sniffs the head
            const ownedBy = ({ dmf: 'trackerAudio', dmp: 'devForensic', gbs: 'gerberLayer', spc: 'signalSpc' } as Record<string, string>)[extension];
            if (ownedBy ? own.join() !== ownedBy : own.length > 0 || kinds.length !== 1) owners.push(`${extension}:${kinds.join(',')}`);
        }
        expect(owners).toEqual([]);
        expect(exclusive.filter((extension) => shared.includes(extension))).toEqual([]);
    });

    it('keep the shared extensions out of the exclusive kind', () => {
        for (const extension of ['m', 'm2', 'mz', 'mdx', 'syx', 'bgm', 'muc', 'opm', 'tfi', 'dmp', 'y12', 'fur', 'dmf']) {
            expect(hasKind(`a.${extension}`, 'fmMusicShared')).toBe(true);
            expect(hasKind(`a.${extension}`, 'fmMusic')).toBe(false);
        }
    });

    it('leave out what other formats own and the banks a song names', () => {
        const left = [
            'pmd', 'pps', 'imf',
            'ppc', 'p86', 'pzi', 'pvi', 'pdx', 'mwi', 'owi', 'pwi',
            'ins', 'bnk', 'mub',
        ];
        const claimed = left.filter((extension) => fileUtils.isFmMusicFile(`a.${extension}`));
        expect(claimed).toEqual([]);
        // Their owners keep them.
        expect(hasKind('a.pmd', 'pmx')).toBe(true);
        expect(hasKind('a.pps', 'office')).toBe(true);
        expect(hasKind('a.imf', 'trackerAudio')).toBe(true);
        expect(hasKind('a.dmf', 'trackerAudio')).toBe(true);
    });

    it('stay out of the ROM table and the server thumbnails', () => {
        for (const extension of [...exclusive, ...shared]) {
            expect(fileUtils.isRomFile(`a.${extension}`)).toBe(false);
            expect(SERVER_THUMBNAIL_EXTENSIONS.has(extension)).toBe(false);
        }
    });

    it('are what isFmMusicFile answers for, whatever the case and folder', () => {
        for (const extension of [...exclusive, ...shared]) {
            expect(fileUtils.isFmMusicFile(`Songs/TRACK.${extension.toUpperCase()}`)).toBe(true);
        }
        expect(fileUtils.isFmMusicFile('song')).toBe(false);
        expect(fileUtils.isFmMusicFile('a.mp3')).toBe(false);
        expect(fileUtils.isFmMusicFile('a.xm')).toBe(false);
    });
});
