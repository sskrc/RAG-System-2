/** Graphviz DOT text helpers: every label goes through `q`, so a file's names cannot break out of the string. */

export const q = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n')}"`;

/** Graph attributes shared by every drawing here. */
export const DOT_HEAD = 'rankdir=LR; nodesep=0.3; ranksep=0.5; node [fontname="Helvetica", fontsize=11]; edge [fontname="Helvetica", fontsize=9];';

/** Graphs past this many nodes are not drawn (the layout would take minutes). */
export const MAX_GRAPH_NODES = 400;
