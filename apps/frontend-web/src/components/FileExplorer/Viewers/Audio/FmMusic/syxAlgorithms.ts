/* The DX7's 32 algorithms: which operators are heard (carriers), which feed which (edges, from the modulator to the operator it modulates), and the
   operator whose output is fed back (feedback: [from, to]; the same operator twice is the usual one-operator loop).

   Worked out from the routing table of msfa's fm_core.cc (the pinned commit: `algorithms[32]`, the operators from OP6 to OP1, each with the bus it reads, the bus it
   writes, whether it adds to the output and its feedback flags) by following the buses in order: an operator that reads a bus is modulated by whatever wrote
   it. Numbers are the operators' (6 to 1); the algorithm's own number is its index + 1. */

export interface Dx7Algorithm {
    carriers: readonly number[];
    edges: readonly (readonly [number, number])[];
    feedback: readonly [number, number];
}

export const DX7_ALGORITHMS: readonly Dx7Algorithm[] = [
    { carriers: [3, 1], edges: [[6, 5], [5, 4], [4, 3], [2, 1]], feedback: [6, 6] },
    { carriers: [3, 1], edges: [[6, 5], [5, 4], [4, 3], [2, 1]], feedback: [2, 2] },
    { carriers: [4, 1], edges: [[6, 5], [5, 4], [3, 2], [2, 1]], feedback: [6, 6] },
    { carriers: [4, 1], edges: [[6, 5], [5, 4], [3, 2], [2, 1]], feedback: [4, 6] },
    { carriers: [5, 3, 1], edges: [[6, 5], [4, 3], [2, 1]], feedback: [6, 6] },
    { carriers: [5, 3, 1], edges: [[6, 5], [4, 3], [2, 1]], feedback: [5, 6] },
    { carriers: [3, 1], edges: [[6, 5], [5, 3], [4, 3], [2, 1]], feedback: [6, 6] },
    { carriers: [3, 1], edges: [[6, 5], [5, 3], [4, 3], [2, 1]], feedback: [4, 4] },
    { carriers: [3, 1], edges: [[6, 5], [5, 3], [4, 3], [2, 1]], feedback: [2, 2] },
    { carriers: [4, 1], edges: [[6, 4], [5, 4], [3, 2], [2, 1]], feedback: [3, 3] },
    { carriers: [4, 1], edges: [[6, 4], [5, 4], [3, 2], [2, 1]], feedback: [6, 6] },
    { carriers: [3, 1], edges: [[6, 3], [5, 3], [4, 3], [2, 1]], feedback: [2, 2] },
    { carriers: [3, 1], edges: [[6, 3], [5, 3], [4, 3], [2, 1]], feedback: [6, 6] },
    { carriers: [3, 1], edges: [[6, 4], [5, 4], [4, 3], [2, 1]], feedback: [6, 6] },
    { carriers: [3, 1], edges: [[6, 4], [5, 4], [4, 3], [2, 1]], feedback: [2, 2] },
    { carriers: [1], edges: [[6, 5], [4, 3], [5, 1], [3, 1], [2, 1]], feedback: [6, 6] },
    { carriers: [1], edges: [[6, 5], [4, 3], [5, 1], [3, 1], [2, 1]], feedback: [2, 2] },
    { carriers: [1], edges: [[6, 5], [5, 4], [4, 1], [3, 1], [2, 1]], feedback: [3, 3] },
    { carriers: [5, 4, 1], edges: [[6, 5], [6, 4], [3, 2], [2, 1]], feedback: [6, 6] },
    { carriers: [4, 2, 1], edges: [[6, 4], [5, 4], [3, 2], [3, 1]], feedback: [3, 3] },
    { carriers: [5, 4, 2, 1], edges: [[6, 5], [6, 4], [3, 2], [3, 1]], feedback: [3, 3] },
    { carriers: [5, 4, 3, 1], edges: [[6, 5], [6, 4], [6, 3], [2, 1]], feedback: [6, 6] },
    { carriers: [5, 4, 2, 1], edges: [[6, 5], [6, 4], [3, 2]], feedback: [6, 6] },
    { carriers: [5, 4, 3, 2, 1], edges: [[6, 5], [6, 4], [6, 3]], feedback: [6, 6] },
    { carriers: [5, 4, 3, 2, 1], edges: [[6, 5], [6, 4]], feedback: [6, 6] },
    { carriers: [4, 2, 1], edges: [[6, 4], [5, 4], [3, 2]], feedback: [6, 6] },
    { carriers: [4, 2, 1], edges: [[6, 4], [5, 4], [3, 2]], feedback: [3, 3] },
    { carriers: [6, 3, 1], edges: [[5, 4], [4, 3], [2, 1]], feedback: [5, 5] },
    { carriers: [5, 3, 2, 1], edges: [[6, 5], [4, 3]], feedback: [6, 6] },
    { carriers: [6, 3, 2, 1], edges: [[5, 4], [4, 3]], feedback: [5, 5] },
    { carriers: [5, 4, 3, 2, 1], edges: [[6, 5]], feedback: [6, 6] },
    { carriers: [6, 5, 4, 3, 2, 1], edges: [], feedback: [6, 6] },
];
