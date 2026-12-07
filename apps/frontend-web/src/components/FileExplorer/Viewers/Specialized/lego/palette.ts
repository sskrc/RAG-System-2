// LDraw's standard colour table (LDConfig.ldr): number -> [name, sRGB]. These colours ARE the data
// (what colour a brick is), so they are fixed across themes and live in this one module.
// Colours that are missing here are shown by number with a neutral swatch.

const LDRAW_COLORS: ReadonlyArray<readonly [number, string, string]> = [
    [0, 'Black', '#05131D'], [1, 'Blue', '#0055BF'], [2, 'Green', '#237841'], [3, 'Dark Turquoise', '#008F9B'],
    [4, 'Red', '#C91A09'], [5, 'Dark Pink', '#C870A0'], [6, 'Brown', '#583927'], [7, 'Light Gray', '#9BA19D'],
    [8, 'Dark Gray', '#6D6E5C'], [9, 'Light Blue', '#B4D2E3'], [10, 'Bright Green', '#4B9F4A'],
    [11, 'Light Turquoise', '#55A5AF'], [12, 'Salmon', '#F2705E'], [13, 'Pink', '#FC97AC'], [14, 'Yellow', '#F2CD37'],
    [15, 'White', '#FFFFFF'], [17, 'Light Green', '#C2DAB8'], [18, 'Light Yellow', '#FBE696'], [19, 'Tan', '#E4CD9E'],
    [20, 'Light Violet', '#C9CAE2'], [22, 'Purple', '#81007B'], [25, 'Orange', '#FE8A18'], [26, 'Magenta', '#923978'],
    [27, 'Lime', '#BBE90B'], [28, 'Dark Tan', '#958A73'], [29, 'Bright Pink', '#E4ADC8'],
    [30, 'Medium Lavender', '#AC78BA'], [31, 'Lavender', '#E1D5ED'],
    [33, 'Trans Dark Blue', '#0020A0'], [34, 'Trans Green', '#237841'], [35, 'Trans Bright Green', '#56E646'],
    [36, 'Trans Red', '#C91A09'], [37, 'Trans Dark Pink', '#DF6695'], [38, 'Trans Neon Orange', '#FF800D'],
    [39, 'Trans Very Lt Blue', '#C1DFF0'], [40, 'Trans Black', '#635F52'], [41, 'Trans Medium Blue', '#559AB7'],
    [42, 'Trans Neon Green', '#C0FF00'], [43, 'Trans Light Blue', '#AEE9EF'], [44, 'Trans Light Purple', '#96709F'],
    [45, 'Trans Pink', '#FC97AC'], [46, 'Trans Yellow', '#F5CD2A'], [47, 'Trans Clear', '#FCFCFC'],
    [52, 'Trans Purple', '#A5A5CB'], [54, 'Trans Neon Yellow', '#DAB000'], [57, 'Trans Orange', '#F08F1C'],
    [68, 'Very Light Orange', '#F3CF9B'], [69, 'Bright Reddish Lilac', '#CD6298'], [70, 'Reddish Brown', '#582A12'],
    [71, 'Light Bluish Gray', '#A0A5A9'], [72, 'Dark Bluish Gray', '#6C6E68'], [73, 'Medium Blue', '#6C97D1'],
    [74, 'Medium Green', '#73DCA1'], [77, 'Light Pink', '#FECCCF'], [78, 'Light Nougat', '#F6D7B3'],
    [79, 'Milky White', '#FFFFFF'], [80, 'Metallic Silver', '#A5A9B4'], [82, 'Metallic Gold', '#DBAC34'],
    [84, 'Medium Nougat', '#CC702A'], [85, 'Dark Purple', '#3F3691'], [86, 'Dark Flesh', '#7C503A'],
    [89, 'Royal Blue', '#4C61DB'], [92, 'Nougat', '#D09168'], [100, 'Light Salmon', '#FEBABD'],
    [110, 'Violet', '#4354A3'], [112, 'Medium Violet', '#6874CA'], [115, 'Medium Lime', '#C7D23C'],
    [118, 'Aqua', '#B3D7D1'], [120, 'Light Lime', '#D9E4A7'], [125, 'Light Orange', '#F9BA61'],
    [132, 'Speckle Black Copper', '#000000'], [134, 'Pearl Copper', '#AE7A59'], [135, 'Pearl Light Gray', '#9CA3A8'],
    [137, 'Pearl Sand Blue', '#7988A1'], [142, 'Pearl Gold', '#DCBE61'], [148, 'Pearl Dark Gray', '#575857'],
    [150, 'Pearl Very Light Gray', '#ABADAC'], [151, 'Very Light Bluish Gray', '#E6E3E0'],
    [178, 'Flat Dark Gold', '#B48455'], [179, 'Flat Silver', '#898788'], [183, 'Pearl White', '#F2F3F2'],
    [191, 'Bright Light Orange', '#F8BB3D'], [212, 'Bright Light Blue', '#9DC3F7'], [216, 'Rust', '#B31004'],
    [226, 'Bright Light Yellow', '#FFF03A'], [232, 'Sky Blue', '#77C9D8'], [256, 'Rubber Black', '#212121'],
    [272, 'Dark Blue', '#0A3463'], [273, 'Rubber Blue', '#0033B2'], [288, 'Dark Green', '#184632'],
    [294, 'Glow In Dark Trans', '#BDC6AD'], [297, 'Pearl Gold', '#AA7F2E'], [308, 'Dark Brown', '#352100'],
    [313, 'Maersk Blue', '#ABD9FF'], [320, 'Dark Red', '#720E0F'], [321, 'Dark Azure', '#078BC9'],
    [322, 'Medium Azure', '#36AEBF'], [323, 'Light Aqua', '#ADC3C0'], [326, 'Yellowish Green', '#DFEEA5'],
    [334, 'Chrome Gold', '#BBA53D'], [335, 'Sand Red', '#D67572'], [366, 'Earth Orange', '#FA9C1C'],
    [373, 'Sand Purple', '#845E84'], [378, 'Sand Green', '#A0BCAC'], [379, 'Sand Blue', '#6074A1'],
    [383, 'Chrome Silver', '#E0E0E0'], [462, 'Medium Orange', '#F58624'], [484, 'Dark Orange', '#A95500'],
    [503, 'Very Light Gray', '#E6E3DA'],
];

const BY_CODE = new Map(LDRAW_COLORS.map(([code, name, hex]) => [code, { name, hex }]));

/** LEGO Digital Designer's material numbers that have an LDraw colour; the others are shown by number. */
const LDD_TO_LDRAW = new Map<number, number>([
    [1, 15], [5, 19], [18, 92], [21, 4], [23, 1], [24, 14], [26, 0], [28, 2], [37, 10], [38, 484], [102, 73],
    [104, 22], [106, 25], [119, 27], [124, 26], [138, 28], [140, 272], [141, 288], [192, 70], [194, 71],
    [199, 72], [208, 503], [221, 5], [222, 29], [226, 226], [268, 85], [283, 78], [308, 308], [312, 84],
    [321, 321], [322, 322], [323, 323], [135, 379], [151, 378],
]);

export interface ColorInfo {
    /** `null` when the colour is "the colour of the part it sits in" or unknown. */
    hex: string | null;
    name: string;
}

export type ColorSpace = 'ldraw' | 'ldd';

/** Name and sRGB of a colour code as a model file writes it. */
export function describeColor(space: ColorSpace, code: number): ColorInfo {
    if (space === 'ldd') {
        const mapped = LDD_TO_LDRAW.get(code);
        const known = mapped === undefined ? undefined : BY_CODE.get(mapped);
        return known ? { hex: known.hex, name: known.name } : { hex: null, name: `LDD ${code}` };
    }
    if (code === 16) return { hex: null, name: 'Main (16)' };
    if (code === 24) return { hex: null, name: 'Edge (24)' };
    // 0x2RRGGBB: a colour written out directly.
    if (code >= 0x2000000 && code < 0x3000000) {
        const hex = `#${(code & 0xffffff).toString(16).padStart(6, '0').toUpperCase()}`;
        return { hex, name: hex };
    }
    const known = BY_CODE.get(code);
    return known ? { hex: known.hex, name: known.name } : { hex: null, name: `#${code}` };
}

/** The colour a marker is drawn in when its colour is not known. */
export const UNKNOWN_BRICK = '#9BA19D';
