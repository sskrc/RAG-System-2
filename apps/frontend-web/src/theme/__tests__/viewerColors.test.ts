import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * No raw color in a viewer's chrome.
 *
 * The 60-odd file viewers each painted their own toolbar, side panel, row and
 * floating badge inline, in a dark palette written out by hand - about 1,200
 * literals. That is what kept the whole preview subtree pinned to
 * `data-theme="dark"`: there was nothing to re-point. This test is what stops
 * it coming back, because the failure mode is invisible in the theme the
 * author is looking at. A `color: '#fff'` added in dark looks perfect; it is
 * white-on-white for the next person.
 *
 * The allowlist below is the other half of the design. A viewer that draws
 * DATA - KiCad's layer colors, a MIDI piano roll, a spectrogram ramp, DICOM
 * windowing, a map skin - must NOT be re-tinted by the theme, so its literals
 * are correct and permanent. Naming those files explicitly is what lets this
 * test say "zero" everywhere else instead of tracking a number down over
 * time.
 *
 * Both directions are checked: a file that leaves the allowlist has to lose
 * its literals, and an entry that no longer has any has to leave the list.
 */

const viewersDir = fileURLToPath(
    new URL('../../components/FileExplorer/Viewers', import.meta.url),
);

/**
 * Files whose colors ARE the content, with the reason each one is content.
 *
 * Keyed by path relative to the Viewers directory. The reason is not
 * decoration: it is the test's only defence against the list being used as a
 * place to park work.
 */
const DRAWS_ITS_OWN_DATA: Readonly<Record<string, string>> = {
    // The JS-side palette itself: the values CSS cannot reach, checked against
    // the token blocks by its own test.
    'Common/viewerPalette.ts': 'the stage and paper values for three.js, canvas and srcDoc',

    // Audio: what the sound looks like.
    'Audio/MidiDAWPlayer.tsx': 'piano-roll note, track and velocity colors',
    'Audio/VocaloidPreview.tsx': 'note and phoneme colors of the sequence',
    'Audio/AudioAnalysisPlayer.tsx': 'waveform and spectrogram ramps',
    'Audio/TrackerPlayer.tsx': 'per-channel colors of the pattern grid',

    // Boards, chips and schematics: a layer palette IS the drawing.
    'Specialized/ic/kicadPcb.ts': 'KiCad copper, mask and silkscreen layers',
    'Specialized/ic/kicadDraw.ts': 'KiCad layer palette',
    'Specialized/ic/xschemParser.ts': 'xschem layer palette',
    'Specialized/ic/gdsParser.ts': 'GDSII layer palette',
    'Specialized/ic/icDraw.ts': 'IC layout layer palette',
    'Specialized/ic/eagleXml.ts': 'EAGLE layer palette',
    'Specialized/GerberViewer.tsx': 'Gerber aperture and layer colors',
    'Specialized/UnityShaderGraphView.tsx': 'shader-graph port and node type colors',

    // Plots and diagrams: the series and the shapes are the data.
    'Specialized/vensim/vensimDraw.ts': 'stock-and-flow diagram colors',
    'Specialized/VensimPreview.tsx': 'the role colors vensimDraw paints the diagram with',
    'Specialized/VectorPlotPreview.tsx': 'plot series colors',
    'Specialized/TraceFlowPreview.tsx': 'span and phase colors of the trace',

    // Images and volumes.
    'Specialized/DwiPreview.tsx': 'diffusion direction colormap',
    'Specialized/VolumePreview.tsx': 'transfer-function colormap',
    'Specialized/GeoMapPreview.tsx': 'leaflet tile skin, marker and track colors',
    'Specialized/OsuPreview.tsx': 'beatmap combo and hit-object colors',

    // Deliberate judging surfaces: a white light table for artwork with an
    // alpha channel, switched on by a button whose label says "white
    // background". It stays white in every theme because that is the point.
    'Image/XpmPreview.tsx': 'the optional white judging surface behind the artwork',
    'Image/XbmPreview.tsx': 'the optional white judging surface behind the artwork',

    // A collaborator's colour is a hash of their id: the hue IS the identity,
    // so it must be the same for the same person in every theme.
    'Code/CollaborativeMonacoEditor.tsx': 'the peer identity hue, hashed from the user id',

    // A document rendered inside a sandboxed srcDoc, whose opaque origin
    // cannot resolve a custom property declared out here.
    'Code/TextEditor.tsx': 'the error styles inside the TSX preview srcDoc',
};

/** `__tests__` is skipped: a fixture is allowed to name a colour. */
const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === '__tests__' ? [] : walk(path);
        return /\.tsx?$/.test(entry.name) ? [path] : [];
    });

/**
 * Comments are stripped first: this file's own siblings explain which literals
 * are drawing data, quoting them, and a checker that reads prose as code
 * reports a viewer that is already clean.
 */
const stripComments = (text: string): string =>
    text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** #abc, #aabbcc, #aabbccdd, rgb()/rgba()/hsl()/hsla(). */
const COLOR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/g;

const files = walk(viewersDir).map((path) => {
    const rel = path.slice(viewersDir.length + 1);
    const text = readFileSync(path, 'utf8');
    return {
        rel,
        text,
        literals: [...stripComments(text).matchAll(COLOR)].map((m) => m[0]),
    };
});

describe('viewer colors', () => {
    it('reads the viewers it claims to check (parser health)', () => {
        expect(files.length).toBeGreaterThan(80);
    });

    it('leaves no raw color in a viewer that does not draw its own data', () => {
        const offenders = Object.fromEntries(
            files
                .filter((f) => !(f.rel in DRAWS_ITS_OWN_DATA) && f.literals.length > 0)
                .map((f) => [f.rel, f.literals]),
        );
        expect(offenders).toEqual({});
    });

    it('keeps no allowlist entry that has nothing left to allow', () => {
        // A stale entry is worse than a missing one: it reads as "this viewer
        // is content" long after the colors went, and the next person leaves
        // it alone.
        const byRel = new Map(files.map((f) => [f.rel, f.literals.length]));
        const stale = Object.keys(DRAWS_ITS_OWN_DATA).filter((rel) => (byRel.get(rel) ?? 0) === 0);
        expect(stale).toEqual([]);
    });

    it('names a file that exists for every allowlist entry', () => {
        const known = new Set(files.map((f) => f.rel));
        expect(Object.keys(DRAWS_ITS_OWN_DATA).filter((rel) => !known.has(rel))).toEqual([]);
    });

    /* ---------------------------------------------------------------------
       The two contexts must not be mixed.

       This is the other half of the rule, and the half a reader cannot check
       by eye in the theme they happen to be in. A chrome ink on an on-media
       plate is dark-on-dark the moment the app goes light; an on-media ink on
       a themed surface is white-on-white. Both look perfect in exactly one
       theme, which is why they are worth a machine.
       --------------------------------------------------------------------- */

    const styleObjects = files.flatMap(({ rel, text }) =>
        [...text.matchAll(/style=\{\{([^}]*)\}\}/g)].map((m) => ({
            rel,
            line: text.slice(0, m.index).split('\n').length,
            body: m[1],
        })),
    );

    const ON_MEDIA_SURFACE = /var\(--on-media-(?:plate|plate-strong|scrim|dim)\)/;
    const THEMED_SURFACE =
        /background(?:Color)?:\s*'var\(--(?:viewer-canvas|bg-color|bg-elevated|surface-color|code-bg|viewer-bar|bar-sunken)\)'/;
    const CHROME_INK =
        /(?:^|[^-])color:\s*'var\(--(text-primary|text-secondary|text-muted|accent-primary|danger|warning|success|info)\)'/;
    const ON_MEDIA_INK = /color:\s*'var\(--on-media-(?:text|text-muted|accent|danger|warning)\)'/;

    it('puts no chrome ink on a surface that floats over the file', () => {
        const mixed = styleObjects
            .filter((s) => ON_MEDIA_SURFACE.test(s.body) && CHROME_INK.test(s.body))
            .map((s) => `${s.rel}:${s.line}`);
        expect(mixed).toEqual([]);
    });

    it('puts no on-media ink on a surface that follows the theme', () => {
        const mixed = styleObjects
            .filter((s) => THEMED_SURFACE.test(s.body) && ON_MEDIA_INK.test(s.body))
            .map((s) => `${s.rel}:${s.line}`);
        expect(mixed).toEqual([]);
    });

    it('reads the style objects it claims to check (parser health)', () => {
        expect(styleObjects.length).toBeGreaterThan(200);
    });

    it('gives a reason for every allowlist entry', () => {
        const unexplained = Object.entries(DRAWS_ITS_OWN_DATA)
            .filter(([, why]) => why.trim().length < 12)
            .map(([rel]) => rel);
        expect(unexplained).toEqual([]);
    });
});
