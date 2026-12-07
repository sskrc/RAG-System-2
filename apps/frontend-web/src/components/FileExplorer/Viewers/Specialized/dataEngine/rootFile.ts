import { openFile, FileProxy } from 'jsroot/io';
import type { RootDirectory, RootFile, RootKey } from 'jsroot/io';
import { settings } from 'jsroot/core';
import { openRangeBuffer } from '../../../../../lib/rangeBuffer';
import type { RangeAsyncBuffer } from '../../../../../lib/rangeBuffer';
import { DataEngineError } from './tableSource';

/**
 * CERN ROOT files through jsroot's `io` (reading) and `draw` (in RootPreview).
 *
 * jsroot builds functions from strings in two places this viewer does not use: a TF1/TF2/TF3 formula
 * (`func.mjs`) and a TTree selector (`tree.mjs`). The page's policy refuses both, so
 * - `PreferSavedPoints` makes a function draw from its saved points,
 * - `withoutFormulas` takes the functions that have no saved points out of an object before it is drawn,
 * - a tree is listed (branches, entries) and never drawn.
 */

/** Up to this size the file is read whole (one request); a bigger file is read by ranges as jsroot asks. */
const WHOLE_FILE_LIMIT = 128 * 1024 * 1024;

export interface RootNode {
    /** The path that `readObject` takes, with the cycle: `dir/hpx;1`. */
    path: string;
    name: string;
    className: string;
    title: string;
    cycle: number;
    size: number;
    isDirectory: boolean;
}

class RangeProxy extends FileProxy {
    constructor(private readonly buffer: RangeAsyncBuffer, private readonly name: string) {
        super();
    }
    async openFile() { return true; }
    getFileName() { return this.name; }
    getFileSize() { return this.buffer.byteLength; }
    async readBuffer(pos: number, length: number) {
        return new DataView(await this.buffer.slice(pos, pos + length));
    }
    closeFile() {}
}

export async function openRoot(url: string, filename: string, signal?: AbortSignal): Promise<RootFile> {
    settings.PreferSavedPoints = true;
    try {
        const ranged = await openRangeBuffer(url, { signal });
        if (ranged.byteLength <= WHOLE_FILE_LIMIT) return await openFile(await ranged.slice(0));
        return await openFile(new RangeProxy(ranged, filename));
    } catch (e) {
        throw new DataEngineError('notRoot', e instanceof Error ? e.message : String(e));
    }
}

const DIRECTORY = /^TDirectory/;

const toNodes = (dir: RootDirectory, prefix: string): RootNode[] =>
    dir.fKeys.map((key: RootKey) => ({
        path: `${prefix}${key.fName};${key.fCycle}`,
        name: key.fName,
        className: key.fClassName,
        title: key.fTitle,
        cycle: key.fCycle,
        size: key.fObjlen,
        isDirectory: DIRECTORY.test(key.fClassName),
    }));

export const topNodes = (file: RootFile): RootNode[] => toNodes(file, '');

export async function childNodes(file: RootFile, node: RootNode): Promise<RootNode[]> {
    const dir = await file.readDirectory(node.path.slice(0, node.path.lastIndexOf(';')), node.cycle);
    return dir ? toNodes(dir, `${node.path.slice(0, node.path.lastIndexOf(';'))}/`) : [];
}

const DRAWABLE = /^(TH1|TH2|TProfile|TProfile2D|TGraph|TGraphErrors|TGraphAsymmErrors|TGraphMultiErrors|TMultiGraph|THStack|TCanvas|TPad|TEfficiency|TF1|TF2|TLegend|TPaveText|TPaveStats|TText|TLatex|TBox|TLine|TEllipse|TArrow|TMarker|TPolyLine|TCutG|TSpline3|TSpline5)/;
const TREE = /^(TTree|TNtuple|TNtupleD|TChain)$/;

/** A kind of object this viewer draws (the 3D ones are not tried). */
export const isDrawable = (className: string): boolean => DRAWABLE.test(className) && !/^TH3|^TH2Poly/.test(className);
export const isTree = (className: string): boolean => TREE.test(className);
/** The draw option: a 2D histogram as a colour map, the rest as jsroot's default. */
export const drawOption = (className: string): string => (/^(TH2|TProfile2D)/.test(className) ? 'colz' : '');

interface Typed { _typename?: string }
const FORMULA = /^TF[123]$/;

/** A function that jsroot would draw from its formula (no saved points): not drawn here. */
export const isFormulaOnly = (object: unknown): boolean =>
    FORMULA.test((object as Typed | null)?._typename ?? '') && !((object as { fSave?: unknown[] }).fSave?.length);

/**
 * Takes out of every list inside `object` (a histogram's fitted functions, a canvas's primitives) the TF1/TF2/TF3
 * that would be drawn from a formula, i.e. those without saved points. Walks lists and plain members only.
 */
export function withoutFormulas<T>(object: T): T {
    const seen = new Set<unknown>();
    const walk = (node: unknown, depth: number): void => {
        if (depth > 12 || node === null || typeof node !== 'object' || seen.has(node)) return;
        seen.add(node);
        if (ArrayBuffer.isView(node)) return;
        if (Array.isArray(node)) {
            for (const item of node) walk(item, depth + 1);
            return;
        }
        const list = node as { arr?: unknown[]; opt?: unknown[] };
        if (Array.isArray(list.arr)) {
            const arr = list.arr;
            const keep = arr.map((item) => !(FORMULA.test((item as Typed | null)?._typename ?? '') && !((item as { fSave?: unknown[] }).fSave?.length)));
            if (keep.includes(false)) {
                list.arr = arr.filter((_item, i) => keep[i]);
                if (Array.isArray(list.opt)) list.opt = list.opt.filter((_o, i) => keep[i]);
                (node as { fSize?: number }).fSize = list.arr.length;
            }
        }
        for (const value of Object.values(node)) walk(value, depth + 1);
    };
    walk(object, 0);
    return object;
}

/** What a tree is made of, for the info pane. */
export function describeTree(tree: unknown): Array<[string, string]> {
    const t = tree as { fEntries?: number; fBranches?: { arr?: Array<{ fName?: string; fTitle?: string }> } };
    const branches = t.fBranches?.arr ?? [];
    const rows: Array<[string, string]> = [['entries', String(t.fEntries ?? 0)], ['branches', String(branches.length)]];
    for (const b of branches.slice(0, 200)) rows.push([`branch:${b.fName ?? ''}`, b.fTitle && b.fTitle !== b.fName ? b.fTitle : '']);
    return rows;
}

/** A readable dump of an object that is neither drawn nor a tree. Cycles, long arrays and deep members are cut. */
export function dumpObject(object: unknown): string {
    const seen = new WeakSet<object>();
    const text = JSON.stringify(object, (_key, value: unknown) => {
        if (typeof value === 'bigint') return value.toString();
        if (ArrayBuffer.isView(value)) return `<${(value as ArrayBufferView).byteLength} bytes>`;
        if (typeof value === 'object' && value !== null) {
            if (seen.has(value)) return '<repeat>';
            seen.add(value);
            if (Array.isArray(value) && value.length > 50) return [...value.slice(0, 50), `... ${value.length - 50} more`];
        }
        return value;
    }, 2);
    return (text ?? String(object)).slice(0, 40_000);
}
