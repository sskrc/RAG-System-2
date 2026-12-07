/**
 * The thread colours the embroidery view paints with.
 *
 * These are drawing data: a stitch is the colour of its thread. Brother PEC
 * (PES, PEC), Janome JEF and Janome SEW files store only an index into the
 * machine's own thread chart, so the charts are here (the 64-entry PEC chart,
 * the JEF chart and the SEW chart, in file order, index 0 being "unknown").
 * DST, EXP and the like carry no colour at all; their colour changes take the
 * `DEFAULT_THREADS` in turn. The ground is fixed too: a fabric is not
 * repainted by the app theme.
 */

const PEC_CHART: ReadonlyArray<string | null> = [
    null, '#0e1f7c', '#0a55a3', '#008777', '#4b6baf', '#ed171f', '#d15c00', '#913697',
    '#e49acb', '#915fac', '#9ed67d', '#e8a900', '#feba35', '#ffff00', '#70bc1f', '#ba9800',
    '#a8a8a8', '#7d6f00', '#ffffb3', '#4f5556', '#000000', '#0b3d91', '#770176', '#293133',
    '#2a1301', '#f64a8a', '#b27624', '#fcbbc5', '#fe370f', '#f0f0f0', '#6a1c8a', '#a8ddc4',
    '#2584bb', '#feb343', '#fff36b', '#d0a660', '#d15400', '#66ba49', '#134a46', '#878787',
    '#d8ccc6', '#435607', '#fdd9de', '#f993bc', '#003822', '#b2afd4', '#686ab0', '#efe3b9',
    '#f73866', '#b54b64', '#132b1a', '#c70156', '#fe9e32', '#a8deeb', '#00673e', '#4e2990',
    '#2f7e20', '#ffcccc', '#ffd911', '#095ba6', '#f0f970', '#e3f35b', '#ff9900', '#fff08d',
    '#ffc8c8',
];

const JEF_CHART: ReadonlyArray<string | null> = [
    null, '#000000', '#ffffff', '#ffff17', '#ff6600', '#2f5933', '#237336', '#65c2c8',
    '#ab5a96', '#f669a0', '#ff0000', '#b1704e', '#0b2f84', '#e4c35d', '#481a05', '#ac9cc7',
    '#fcf294', '#f999b7', '#fab381', '#c9a480', '#970533', '#a0b8cc', '#7fc21c', '#e5e5e5',
    '#889b9b', '#98d6bd', '#b2e1e3', '#368ba0', '#4f83ab', '#386a91', '#071650', '#f999a2',
    '#f9676b', '#e3311f', '#e2a188', '#b59474', '#e4cf99', '#ffcb00', '#e1add4', '#c3007e',
    '#80004b', '#540571', '#b10525', '#cae0c0', '#899856', '#5c941a', '#003114', '#5dae94',
    '#4cbf8f', '#007772', '#595b61', '#fffff2', '#b15818', '#cb8a07', '#986c80', '#98692d',
    '#4d3419', '#4c330b', '#33200a', '#523a97', '#0d217e', '#1e77ac', '#b2dd53', '#f33689',
    '#de649e', '#984161', '#4c5612', '#4c881f', '#e4de79', '#cb8a1a', '#cba21c', '#ff9805',
    '#fcb257', '#ffe505', '#f0331f', '#1a842d', '#386cae', '#e3c4b4', '#e3ac81',
];

const SEW_CHART: ReadonlyArray<string | null> = [
    '#000000', '#000000', '#ffffff', '#ffff17', '#faa060', '#5c7649', '#40c030', '#65c2c8',
    '#ac80be', '#f5bccb', '#ff0000', '#c08000', '#0000f0', '#e4c35d', '#a52a2a', '#d5b0d4',
    '#fcf294', '#f0d0c0', '#ffc000', '#c9a480', '#9b3d4b', '#a0b8cc', '#7fc21c', '#b9b9b9',
    '#a0a0a0', '#98d6bd', '#b8f0f0', '#368ba0', '#4f83ab', '#386a91', '#00206b', '#e5c5ca',
    '#f9676b', '#e3311f', '#e2a188', '#b59474', '#e4cf99', '#e1cb00', '#e1add4', '#c3007e',
    '#80004b', '#a060b0', '#c04020', '#cae0c0', '#899856', '#00aa00', '#218a21', '#5dae94',
    '#4cbf8f', '#007772', '#707070', '#f2ffff', '#b15818', '#cb8a07', '#f7927b', '#98692d',
    '#a27148', '#7b554a', '#4f3946', '#523a97', '#0000a0', '#0096de', '#b2dd53', '#fa8fbb',
    '#de649e', '#b55066', '#5e5747', '#4c881f', '#e4dc79', '#cb8a1a', '#c6aa42', '#ecb02c',
    '#f88040', '#ffe505', '#fa7a7a', '#6be000', '#386cae', '#d0bab0', '#e3be81',
];

/** Husqvarna Viking HUS: the machine's 29-colour chart, in file order. */
const HUS_CHART: ReadonlyArray<string | null> = [
    '#000000', '#0000e7', '#00c600', '#ff0000', '#840084', '#ffff00', '#848484', '#8484e7',
    '#00ff84', '#ff7b31', '#ff8ca5', '#845200', '#ffffff', '#000084', '#008400', '#7b0000',
    '#ff6384', '#522952', '#ff00ff', '#ffde00', '#ffff9c', '#525252', '#d6d6d6', '#ff5208',
    '#ff9c5a', '#ff52b5', '#ffc6de', '#523100', '#b5a584',
];

/** Husqvarna Viking SHV: the machine's 43-colour chart, in file order (unused codes are black). */
const SHV_CHART: ReadonlyArray<string | null> = [
    '#000000', '#0000ff', '#33cc66', '#ff0000', '#ff00ff', '#ffff00', '#7f7f7f', '#339aff',
    '#00ff00', '#ff7f00', '#ffa0b4', '#994b00', '#ffffff', '#000000', '#000000', '#000000',
    '#000000', '#000000', '#000000', '#ff7f7f', '#ff7fff', '#ffff99', '#c0c0c0', '#000000',
    '#000000', '#ffa541', '#ffcccc', '#af5a0a', '#000000', '#000000', '#000000', '#000000',
    '#000000', '#00007f', '#007f00', '#7f0000', '#7f007f', '#c8c800', '#3c3c3c', '#000000',
    '#000000', '#e83f00', '#ff667a',
];

export const CHARTS = { pec: PEC_CHART, jef: JEF_CHART, sew: SEW_CHART, hus: HUS_CHART, shv: SHV_CHART } as const;

/** Used for formats without colours: each colour change moves to the next. */
export const DEFAULT_THREADS: ReadonlyArray<string> = [
    '#1f4e9c', '#c8281e', '#2e8b57', '#e0a800', '#7b3fa0', '#e87722', '#00899b', '#c2185b',
    '#5d4037', '#6d8f1e', '#3c5f7a', '#a0a0a0',
];

/** Fabric under the thread, light and dark: white and black thread both need to show. */
export const FABRIC = { light: '#f1efe8', dark: '#15171c' } as const;

/** A jump / trim travel line, drawn faintly over the fabric. */
export const TRAVEL = { onLight: 'rgba(120, 120, 130, 0.55)', onDark: 'rgba(200, 200, 210, 0.45)' } as const;

/** The thread colour a chart index stands for; unknown indexes fall back to the default cycle. */
export function chartColor(chart: ReadonlyArray<string | null>, index: number, fallbackSlot: number): string {
    const c = chart[((index % chart.length) + chart.length) % chart.length];
    return c ?? DEFAULT_THREADS[fallbackSlot % DEFAULT_THREADS.length];
}
