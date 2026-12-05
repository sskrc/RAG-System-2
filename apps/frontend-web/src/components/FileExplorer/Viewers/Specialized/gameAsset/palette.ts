// Colours that are the data of the game-asset viewers: the fixed palettes of
// the fantasy consoles, the colour a tile or block id is drawn in when its
// picture is not available, the ink of a map outline, the input strip.

/** PICO-8's 16 colours. */
export const PICO8_COLORS = [
    '#000000', '#1d2b53', '#7e2553', '#008751', '#ab5236', '#5f574f', '#c2c3c7', '#fff1e8',
    '#ff004d', '#ffa300', '#ffec27', '#00e436', '#29adff', '#83769c', '#ff77a8', '#ffccaa',
] as const;

/** TIC-80's default (Sweetie 16) palette. */
export const TIC80_COLORS = [
    '#1a1c2c', '#5d275d', '#b13e53', '#ef7d57', '#ffcd75', '#a7f070', '#38b764', '#257179',
    '#29366f', '#3b5dc9', '#41a6f6', '#73eff7', '#f4f4f4', '#94b0c2', '#566c86', '#333c57',
] as const;

/** Ink for the Doom map outline: one-sided walls and two-sided lines. */
export const WAD_MAP = { solid: '#ff9f43', passable: '#6c7a89', selected: '#ffffff' } as const;

/** The strip of controller input: the pressed cells and the grid behind them. */
export const INPUT_STRIP = { on: '#4ade80', off: '#1f2937', grid: '#374151' } as const;

/** Outline of tile-map objects, and the colours LDtk gets when the file names none. */
export const TILE_MAP = { object: '#ff4d6d', intGrid: '#888888', entity: '#ff8800' } as const;

const hslToHex = (h: number, s: number, l: number): string => {
    const a = s * Math.min(l, 1 - l);
    const f = (n: number) => {
        const k = (n + h / 30) % 12;
        const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
        return Math.round(255 * c).toString(16).padStart(2, '0');
    };
    return `#${f(0)}${f(8)}${f(4)}`;
};

/** A stable colour for a number (a tile id when its tileset image is missing). */
export const idColor = (id: number): string => hslToHex((id * 137.508) % 360, 0.65, 0.5 + ((id >> 3) % 3) * 0.08);

/** Block colours by what the name says; the rest by a hash of the name. */
const BLOCK_HUES: [RegExp, string][] = [
    [/water|ice|prismarine|blue_/, '#3f76e4'], [/lava|magma|red_/, '#e25822'], [/grass|moss|leaves|lime|green|fern|vine/, '#5b9a3c'],
    [/dirt|mud|podzol|brown|soil|farmland/, '#7a5230'], [/sand|birch|yellow|gold|hay/, '#d8c88a'], [/log|wood|plank|oak|spruce|jungle|acacia|bamboo|door|fence/, '#9c7a4a'],
    [/stone|cobble|andesite|diorite|granite|deepslate|brick|furnace|gray|tuff/, '#8a8a8a'], [/snow|white|quartz|wool|calcite|powder/, '#ececec'],
    [/glass|pane/, '#bfe6f0'], [/black|obsidian|coal|basalt|blackstone|bedrock/, '#2a2a30'], [/iron|diamond|emerald|redstone|lapis|copper/, '#c8b6a0'],
    [/orange|terracotta|acacia|pumpkin|carrot/, '#d9803a'], [/purple|magenta|pink|amethyst|chorus/, '#a65fb0'], [/netherrack|crimson|nylium|nether/, '#7a2d2d'],
];

export function blockColor(name: string): string {
    const n = name.replace(/^minecraft:/, '').replace(/\[.*$/, '');
    for (const [re, color] of BLOCK_HUES) if (re.test(n)) return color;
    let h = 2166136261;
    for (let i = 0; i < n.length; i++) h = Math.imul(h ^ n.charCodeAt(i), 16777619);
    return hslToHex((h >>> 0) % 360, 0.45, 0.55);
}

/** Wireframe ink of the BSP and MDL viewers. */
export const SOURCE_WIRE = { line: '#7dd3fc', point: '#fbbf24' } as const;
