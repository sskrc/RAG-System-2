/* The eight ways four operators are joined (algorithm 0 to 7 of the OPN family), as where each operator is drawn
   and which operators feed which. The diagram (FmAlgorithmDiagram.tsx) draws them; a test checks the table
   against the chip's own wiring, which is the part that must not be wrong. */

export interface AlgorithmNode {
    col: number;
    row: number;
}

export interface Algorithm {
    /** OP1 to OP4. */
    nodes: [AlgorithmNode, AlgorithmNode, AlgorithmNode, AlgorithmNode];
    /** [from, to] by operator number (1 to 4): `from` modulates `to`. Every edge goes to the next column. */
    edges: [number, number][];
    /** The operators whose sound is heard. */
    carriers: number[];
}

const n = (col: number, row: number): AlgorithmNode => ({ col, row });

export const ALGORITHMS: readonly Algorithm[] = [
    { nodes: [n(0, 1.5), n(1, 1.5), n(2, 1.5), n(3, 1.5)], edges: [[1, 2], [2, 3], [3, 4]], carriers: [4] },
    { nodes: [n(1, 0.5), n(1, 2.5), n(2, 1.5), n(3, 1.5)], edges: [[1, 3], [2, 3], [3, 4]], carriers: [4] },
    { nodes: [n(2, 0.5), n(1, 2.5), n(2, 2.5), n(3, 1.5)], edges: [[1, 4], [2, 3], [3, 4]], carriers: [4] },
    { nodes: [n(1, 0.5), n(2, 0.5), n(2, 2.5), n(3, 1.5)], edges: [[1, 2], [2, 4], [3, 4]], carriers: [4] },
    { nodes: [n(2, 0.5), n(3, 0.5), n(2, 2.5), n(3, 2.5)], edges: [[1, 2], [3, 4]], carriers: [2, 4] },
    { nodes: [n(2, 1.5), n(3, 0.5), n(3, 1.5), n(3, 2.5)], edges: [[1, 2], [1, 3], [1, 4]], carriers: [2, 3, 4] },
    { nodes: [n(2, 0.5), n(3, 0.5), n(3, 1.5), n(3, 2.5)], edges: [[1, 2]], carriers: [2, 3, 4] },
    { nodes: [n(3, 0), n(3, 1), n(3, 2), n(3, 3)], edges: [], carriers: [1, 2, 3, 4] },
];

/** The algorithm for a number from the chip (0 to 7; anything else is clamped, a damaged tone still draws). */
export function algorithmOf(alg: number): Algorithm {
    return ALGORITHMS[Math.min(7, Math.max(0, Math.trunc(alg) || 0))];
}
