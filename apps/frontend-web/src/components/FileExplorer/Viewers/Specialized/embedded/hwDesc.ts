// Hardware descriptions the viewer shows as a tree: a CMSIS-SVD register map
// and a device tree (source or binary).

import { dtTree, parseDtb, parseDts, type DtDoc } from './deviceTree';
import { latin1Text } from './format';
import { parseSvd, svdTree, type SvdDoc, type SvdSelection } from './svd';
import type { TreeNode } from './TreeView';

export type HwDoc =
    | { kind: 'svd'; svd: SvdDoc; tree: TreeNode<SvdSelection>[] }
    | { kind: 'dt'; dt: DtDoc; tree: TreeNode[]; source: string; binary: boolean };

export function parseHwDesc(bytes: Uint8Array, filename: string): HwDoc {
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    if (ext === 'svd') {
        const svd = parseSvd(bytes);
        return { kind: 'svd', svd, tree: svdTree(svd) };
    }
    if (ext === 'dtb') {
        const dt = parseDtb(bytes);
        return { kind: 'dt', dt, tree: dtTree(dt.roots), source: dt.text ?? '', binary: true };
    }
    const dt = parseDts(bytes);
    return { kind: 'dt', dt, tree: dtTree(dt.roots), source: latin1Text(bytes), binary: false };
}
