import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { effective, moduleSheets, ownerOf, styleSites } from './styleSites';
import { relOf, sourceRoots } from '../sourceRoots';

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
 *
 * A component's CSS Module counts as part of the component: `Foo.module.css`
 * is read with `Foo.tsx` and answers to its allowlist entry, and the context
 * check reads what an element's own style says from both places
 * (styleSites.ts).
 */


/** Where the viewers live, only to keep the allowlist keys short to read. */
const VIEWERS = 'components/FileExplorer/Viewers/';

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
    [VIEWERS + 'Common/viewerPalette.ts']: 'the stage and paper values for three.js, canvas and srcDoc',

    // Audio: what the sound looks like.
    [VIEWERS + 'Audio/MidiDAWPlayer.tsx']: 'piano-roll note, track and velocity colors',
    [VIEWERS + 'Audio/VocaloidPreview.tsx']: 'note and phoneme colors of the sequence',
    [VIEWERS + 'Audio/AudioAnalysisPlayer.tsx']: 'waveform and spectrogram ramps',
    [VIEWERS + 'Audio/TrackerPlayer.tsx']: 'per-channel colors of the pattern grid',
    [VIEWERS + 'Audio/FmMusic/palette.ts']: 'the lit FM display: channel-group inks, meter and key colours on the fixed stage ground, the spectrum bars',

    // The chat's mini player: the spectrum bars take a hue from the frequency they show.
    'chat/MiniAudioPlayer.tsx': "the hue of each spectrum bar is its frequency",

    // The design page's canvas: a web page is drawn on white paper, as a browser draws one, under the design's own colors.
    'components/Design/DesignCanvas.tsx': 'the white paper a web page is drawn on, under the design\'s own colors',
    'components/Design/DesignRun.tsx': 'the desk and the white paper inside the running design\'s frame, which is another origin the app\'s tokens do not reach',

    // Boards, chips and schematics: a layer palette IS the drawing.
    [VIEWERS + 'Specialized/ic/kicadPcb.ts']: 'KiCad copper, mask and silkscreen layers',
    [VIEWERS + 'Specialized/ic/kicadDraw.ts']: 'KiCad layer palette',
    [VIEWERS + 'Specialized/ic/xschemParser.ts']: 'xschem layer palette',
    [VIEWERS + 'Specialized/ic/gdsParser.ts']: 'GDSII layer palette',
    [VIEWERS + 'Specialized/ic/icDraw.ts']: 'IC layout layer palette',
    [VIEWERS + 'Specialized/ic/eagleXml.ts']: 'EAGLE layer palette',
    [VIEWERS + 'Specialized/gerber/pcbColors.ts']:
        "JLCPCB's solder mask colors and surface finishes, and the layer overlay's false colors",
    [VIEWERS + 'Specialized/GerberViewer.tsx']: 'the drop shadow under the board, on a stage that never lightens',
    [VIEWERS + 'Specialized/UnityShaderGraphView.tsx']: 'shader-graph port and node type colors',

    // Plots and diagrams: the series and the shapes are the data.
    [VIEWERS + 'Specialized/VectorPlotPreview.tsx']: 'plot series colors',
    [VIEWERS + 'Specialized/TraceFlowPreview.tsx']: 'span and phase colors of the trace',

    // Specialized science / engineering formats: the palette is the data.
    [VIEWERS + 'Specialized/sequence/palette.ts']: 'nucleotide / amino-acid class tints, Phred quality ramp, feature-type and match colours',
    [VIEWERS + 'Specialized/cae2d/palette.ts']: 'the 16 layer colours of 2D CAD / board drawings (drawn data, theme-independent)',
    [VIEWERS + 'Specialized/pcap/palette.ts']: 'Wireshark-style protocol colouring rule hues',
    [VIEWERS + 'Specialized/lifeSci/palette.ts']: 'plasmid-map feature-type colours (drawn data; a colour the file sets too pale for the ground is replaced)',
    [VIEWERS + 'Specialized/molecule/palette.ts']: 'CPK element, chain, residue-class and B-factor / charge ramp colours',
    [VIEWERS + 'Specialized/model3dExtra/opensimPalette.ts']: 'OpenSim curve line colours (eight mid-tone hues readable on both themes; drawn data)',
    [VIEWERS + 'Specialized/microscopy/palette.ts']: 'channel colours: fluorescence composite hues and colours from a wavelength (data colours, theme-independent; tintCss builds the rgb() strings)',
    [VIEWERS + 'Specialized/earthSci/palette.ts']: 'grid and point-cloud height colour ramps (numeric RGB), ASPRS classification colours, and one function turning a colour the document names into rgb()',
    [VIEWERS + 'Specialized/edf/palette.ts']: 'per-signal-type trace colours and the annotation / cursor / gap marks',
    [VIEWERS + 'Specialized/media2/palette.ts']: 'page paper, frame-edge and text colours of the layout viewer, and the rgb() strings handed to the canvas (CGM colours; drawn data)',
    [VIEWERS + 'Specialized/audioExtra/palette.ts']: 'waveform, loop band, playhead, decay / frequency-response lines, annotation tier colours and the feature heat-map steps (drawn data)',
    [VIEWERS + 'Specialized/gameAsset/palette.ts']: 'PICO-8 and TIC-80 16-colour palettes, Doom map line colours, input-strip colours, tile-map object / LDtk colours, tile and block colours from IDs, BSP / MDL wire colours (drawn data, theme-independent)',
    [VIEWERS + 'Specialized/nifti/palette.ts']: 'intensity colormaps and the crosshair / side-letter ink painted into the slices',
    [VIEWERS + 'Specialized/projectTimeline/palette.ts']: 'clip-kind fills and the ink on them (drawn data)',
    [VIEWERS + 'Specialized/nuke/palette.ts']: 'Nuke node-family fills, borders and edge colours (drawn on the white Graphviz paper)',
    [VIEWERS + 'Specialized/circuitFab/palette.ts']: 'HP-GL pen colours, chip layer colours, schematic line / body / pin inks and toolpath rapid / depth colours (fixed colours on the black stage)',
    [VIEWERS + 'Specialized/touchstone/palette.ts']: 'S-parameter trace colours and dashes, and the stability traces',
    [VIEWERS + 'Specialized/boardGame/palette.ts']: 'chess, go, shogi and mahjong board, stone, piece and tile colours; the crossword grid (drawn data, theme-independent)',
    [VIEWERS + 'Specialized/fits/palette.ts']: 'FITS image colormaps (viridis / inferno / ds9 heat)',
    [VIEWERS + 'Specialized/lego/palette.ts']: 'LDraw standard colour table: the colour a LEGO brick is (drawn data, theme-independent)',
    [VIEWERS + 'Specialized/genomics/bed.ts']: 'the itemRgb a BED record carries: the file\'s own colour for its feature',
    [VIEWERS + 'Specialized/genomics/bigwig.ts']: 'the itemRgb a bigBed record carries: the file\'s own colour for its feature',
    [VIEWERS + 'Specialized/genomics/palette.ts']: 'genomic track, gene model, alignment and tree data colours',
    [VIEWERS + 'Specialized/signalPlot/palette.ts']: 'series, base (A/C/G/T), quality, FCS density ramp, seismic section (blue-white-red) and peak-mark colours',
    [VIEWERS + 'Specialized/geo/palette.ts']: 'track-chart and plan-view line colours and the DEM hypsometric ramp',
    [VIEWERS + 'Specialized/devArtifact/palette.ts']: 'flame-graph box hues (warm hsl from the function name), dark ink and selection frame',
    [VIEWERS + 'Specialized/vcd/vcdPalette.ts']: 'waveform signal-state colours (driven, unknown x, high-Z, real, cursor)',
    [VIEWERS + 'Specialized/hobbyData/palette.ts']: 'embroidery thread tables (PEC / JEF / SEW), default thread inks for colourless DST / EXP, the embroidery ground and jump-line colours',
    [VIEWERS + 'Specialized/metafile/palette.ts']: 'the white paper a Windows metafile is replayed on, and the default pen and stock-brush colours (fixed GDI colours)',
    [VIEWERS + 'Specialized/icc/palette.ts']: 'tone-curve and primary R / G / B line colours (the channel itself is the colour)',
    [VIEWERS + 'Specialized/chemDraw/palette.ts']: 'structure-formula hetero-atom label colours (CPK as mid tones that read on both themes)',
    [VIEWERS + 'Specialized/twine/palette.ts']: 'Graphviz fills, outlines and arrows of the passage-branch figure (light fills with dark ink so it reads on both themes; start, unreachable and broken-link marks)',
    [VIEWERS + 'Specialized/sciData/palette.ts']: 'Graphviz fills for reaction boxes and event vertices',
    [VIEWERS + 'Specialized/embedded/palette.ts']: 'robot 3D scene: link-shape hues for links without a colour, and the selected-link glow (fixed, on STAGE.ground)',
    [VIEWERS + 'Specialized/chartScore/palette.ts']: 'rhythm-chart lanes, notes, go-go bands, bar lines and piano-roll voice colours (drawn data on a fixed dark STAGE.ground)',
    [VIEWERS + 'Specialized/graphDiagram/palette.ts']: 'graph canvas and diagram SVG paper / ink, default node and edge colours, selection colours, timing-diagram data and unknown fills, Ditaa colour tags (drawn data on a fixed white sheet)',
    [VIEWERS + 'Specialized/dataModel/palette.ts']: 'tldraw colour names (the drawing is the ink) and paper, UML class-diagram line and header colours (fixed colours handed to Graphviz), MAT plot series and heat-map gradient',
    [VIEWERS + 'Specialized/devForensic/palette.ts']: 'Perfetto timeline: slice hues, ground, text and selection frame (drawn data on a fixed STAGE.ground)',
    [VIEWERS + 'Specialized/gameData/palette.ts']: 'XTrackCAD wiring diagram line colours (on a fixed dark ground) and the RPG Maker 2000 map tile-number colours (computed from HSL)',
    [VIEWERS + 'Specialized/geo3d/palette.ts']: 'vector-tile layer colours (eight hues for the layers of a map tile, drawn data on the map)',
    [VIEWERS + 'Specialized/hdf5/palette.ts']: 'HDF5 data plot trace colours (eight hues) and heat-map colour stops (drawn data)',

    // Images and volumes.
    [VIEWERS + 'Specialized/DwiPreview.tsx']: 'diffusion direction colormap',
    [VIEWERS + 'Specialized/GeoMapPreview.tsx']: 'leaflet tile skin, marker and track colors',
    [VIEWERS + 'Specialized/OsuPreview.tsx']: 'beatmap combo and hit-object colors',

    // Deliberate judging surfaces: a white light table for artwork with an
    // alpha channel, switched on by a button whose label says "white
    // background". It stays white in every theme because that is the point.
    [VIEWERS + 'Image/ImageStage.tsx']: 'the optional white judging surface behind the artwork',

    // A collaborator's colour is a hash of their id: the hue IS the identity,
    // so it must be the same for the same person in every theme.
    [VIEWERS + 'Code/CollaborativeMonacoEditor.tsx']: 'the peer identity hue, hashed from the user id',

    // A document rendered inside a sandboxed srcDoc, whose opaque origin
    // cannot resolve a custom property declared out here.
    [VIEWERS + 'Code/tsxPreviewDocument.ts']: 'the error styles inside the TSX preview document',

    /* ---- Outside the viewers ------------------------------------------
       Same rule, same reasons. This half of the app was unguarded until
       2026-09-17, and the first sweep found one real bug behind the gap:
       `SharedView`'s active tab wrote `color: 'white'` on `--accent-soft`,
       which is a 10% indigo tint -- white on near-white the moment the app
       goes light.
       ------------------------------------------------------------------- */

    // Colors that sit ON a user's pixels or ON a saturated fill of their own,
    // so the theme must not move them.
    'components/Dashboard/StorageTreemap.tsx': 'labels over rectangles this file saturates itself',
    'components/Photos/photoMap.skin.css': 'the leaflet tile skin and marker colors over map tiles',
    'components/Photos/MapAreaPicker.tsx': 'the area count pill floating over map tiles',
    'components/FileExplorer/utils/ocrRegions.ts': 'the OCR category palette drawn over a scan',

    // Identity, not decoration: the same thing keeps the same hue in every
    // theme, because the hue is how it is recognised.
    'components/FileExplorer/Components/FileIcon.tsx': 'the language colors of each file type (Rust tan, Go cyan, ...)',
    'components/Sidebar.tsx': "the administrator badge's gold, which marks the role",

    // A JS palette for a renderer CSS cannot reach, written per color scheme
    // rather than per theme -- the same shape as `Common/viewerPalette.ts`.
    'components/Markdown/GrowiMarkdownPreview.tsx': "mermaid's themeVariables, one set per color scheme",
};

/** `__tests__` is skipped: a fixture is allowed to name a colour. */
const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === '__tests__' ? [] : walk(path);
        // A component's skin (`Foo.skin.css`, global.css) is read as a file of its own.
        return /\.tsx?$|\.skin\.css$/.test(entry.name) ? [path] : [];
    });

/**
 * Comments are stripped first: this file's own siblings explain which literals
 * are drawing data, quoting them, and a checker that reads prose as code
 * reports a viewer that is already clean.
 */
const stripComments = (text: string): string =>
    text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/**
 * #abc, #aabbcc, #aabbccdd, rgb()/rgba()/hsl()/hsla() -- and a quoted CSS
 * color name, which the first version missed. `color: isActive ? 'white' :
 * 'var(--text-muted)'` is exactly as theme-blind as `#fff` and reads as more
 * innocent. Only the handful of names anyone actually writes are listed; a
 * full CSS name table would start matching prose and identifiers.
 */
const COLOR =
    /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(|['"](?:white|black|red|green|blue|yellow|orange|purple|gray|grey|silver|pink|brown|gold|cyan|magenta)['"]/g;

/** In a stylesheet a colour name is a bare word in a value, not a quoted string. */
const CSS_COLOR_NAME = /(?:^|[\s,(])(white|black|red|green|blue|yellow|orange|purple|gray|grey|silver|pink|brown|gold|cyan|magenta)(?=$|[\s,)])/g;

const moduleLiterals = new Map<string, string[]>();
for (const sheet of moduleSheets()) {
    const found = sheet.rules.flatMap((rule) =>
        rule.decls.flatMap((decl) => [
            ...[...decl.value.matchAll(COLOR)].map((m) => m[0]),
            ...[...decl.value.matchAll(CSS_COLOR_NAME)].map((m) => m[1]),
        ]),
    );
    const owner = ownerOf(sheet.rel);
    moduleLiterals.set(owner, [...(moduleLiterals.get(owner) ?? []), ...found]);
}

const files = sourceRoots.flatMap(walk).map((path) => {
    const rel = relOf(path);
    const text = readFileSync(path, 'utf8');
    return {
        rel,
        text,
        literals: [
            ...[...stripComments(text).matchAll(COLOR)].map((m) => m[0]),
            ...(rel.endsWith('.css') ? [...stripComments(text).matchAll(CSS_COLOR_NAME)].map((m) => m[1]) : []),
            ...(moduleLiterals.get(rel) ?? []),
        ],
    };
});

describe('raw colors', () => {
    it('reads the sources it claims to check (parser health)', () => {
        expect(files.length).toBeGreaterThan(250);
    });

    it('leaves no raw color in a file that does not draw its own data', () => {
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

    /** Each element's own style -- inline and module -- as property -> every value it can take. */
    const styleObjects = styleSites()
        .map((site) => {
            const decls = effective(site);
            return { rel: site.rel, line: site.line, decls };
        })
        .filter((s) => s.decls.length > 0);

    const any = (decls: ReturnType<typeof effective>, test: (prop: string, value: string) => boolean) =>
        decls.some((d) => d.values.some((v) => test(d.prop, v)));
    const onMediaSurface = (_prop: string, value: string) => /var\(--on-media-(?:plate|plate-strong|scrim|dim)\)/.test(value);
    const themedSurface = (prop: string, value: string) =>
        (prop === 'background' || prop === 'background-color') &&
        /^var\(--(?:viewer-canvas|bg-color|bg-elevated|surface-color|code-bg|viewer-bar|bar-sunken)\)$/.test(value);
    const chromeInk = (prop: string, value: string) =>
        prop === 'color' && /^var\(--(text-primary|text-secondary|text-muted|accent-primary|danger|warning|success|info)\)$/.test(value);
    const onMediaInk = (prop: string, value: string) => prop === 'color' && /^var\(--on-media-(?:text|text-muted|accent|danger|warning)\)$/.test(value);

    it('puts no chrome ink on a surface that floats over the file', () => {
        const mixed = styleObjects
            .filter((s) => any(s.decls, onMediaSurface) && any(s.decls, chromeInk))
            .map((s) => `${s.rel}:${s.line}`);
        expect(mixed).toEqual([]);
    });

    it('puts no on-media ink on a surface that follows the theme', () => {
        const mixed = styleObjects
            .filter((s) => any(s.decls, themedSurface) && any(s.decls, onMediaInk))
            .map((s) => `${s.rel}:${s.line}`);
        expect(mixed).toEqual([]);
    });

    it('reads the style objects it claims to check (parser health)', () => {
        expect(styleObjects.length).toBeGreaterThan(1000);
        // ...and the contexts in them: a matcher that finds nothing passes both checks above.
        expect(styleObjects.filter((s) => any(s.decls, onMediaSurface)).length).toBeGreaterThan(20);
        expect(styleObjects.filter((s) => any(s.decls, chromeInk)).length).toBeGreaterThan(200);
    });

    it('gives a reason for every allowlist entry', () => {
        const unexplained = Object.entries(DRAWS_ITS_OWN_DATA)
            .filter(([, why]) => why.trim().length < 12)
            .map(([rel]) => rel);
        expect(unexplained).toEqual([]);
    });
});
