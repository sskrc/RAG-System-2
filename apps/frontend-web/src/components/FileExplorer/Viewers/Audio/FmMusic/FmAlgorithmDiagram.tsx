import React, { useId } from 'react';
import { algorithmOf, type AlgorithmNode } from './fmAlgorithms';
import styles from './FmAlgorithmDiagram.module.css';

// The eight ways four operators can be joined (algorithm 0 to 7 of the OPN family), drawn as boxes and arrows.
// A carrier is an operator whose sound is heard; a modulator only shapes another's. Colours are the chrome's
// (tokens in the module): the diagram is part of the panel, not of the lit display.

const BOX_W = 34;
const BOX_H = 16;
const COL_X = (col: number) => 4 + col * 44;
const ROW_Y = (row: number) => 18 + row * 20;
const BUS_X = 180;
const WIDTH = 200;
const HEIGHT = 100;

const box = (node: AlgorithmNode) => ({ x: COL_X(node.col), y: ROW_Y(node.row) });

interface FmAlgorithmDiagramProps {
    alg: number;
    fb: number;
    /** What a screen reader says: the algorithm and which operators are heard. */
    label: string;
}

const FmAlgorithmDiagram: React.FC<FmAlgorithmDiagramProps> = ({ alg, fb, label }) => {
    const shape = algorithmOf(alg);
    const arrowId = `fm-arrow-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const mids = shape.carriers.map((op) => box(shape.nodes[op - 1]).y + BOX_H / 2);
    const first = shape.nodes[0];
    const fbX = box(first).x;
    const fbY = box(first).y;
    return (
        <svg className={styles.diagram} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={label}>
            <defs>
                <marker id={arrowId} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M0,0 L8,4 L0,8 z" className={styles.arrow} />
                </marker>
            </defs>
            {shape.edges.map(([from, to]) => {
                const a = box(shape.nodes[from - 1]);
                const b = box(shape.nodes[to - 1]);
                const x1 = a.x + BOX_W;
                const y1 = a.y + BOX_H / 2;
                const x2 = b.x;
                const y2 = b.y + BOX_H / 2;
                const mid = (x1 + x2) / 2;
                return <path key={`${from}-${to}`} d={`M${x1},${y1} H${mid} V${y2} H${x2}`} className={styles.edge} markerEnd={`url(#${arrowId})`} />;
            })}
            {shape.carriers.map((op) => {
                const b = box(shape.nodes[op - 1]);
                return <path key={`out-${op}`} d={`M${b.x + BOX_W},${b.y + BOX_H / 2} H${BUS_X}`} className={styles.edge} />;
            })}
            <path d={`M${BUS_X},${Math.min(...mids)} V${Math.max(...mids)}`} className={styles.edge} />
            <path d={`M${BUS_X},${(Math.min(...mids) + Math.max(...mids)) / 2} H${WIDTH - 2}`} className={styles.edge} markerEnd={`url(#${arrowId})`} />
            {/* feedback: the first operator listens to itself */}
            <path d={`M${fbX + 8},${fbY} C${fbX + 8},${fbY - 10} ${fbX + BOX_W - 8},${fbY - 10} ${fbX + BOX_W - 8},${fbY - 1}`} className={styles.edge} markerEnd={`url(#${arrowId})`} />
            <text x={fbX + BOX_W / 2} y={fbY - 10} className={styles.fb} textAnchor="middle">{`FB ${fb}`}</text>
            {shape.nodes.map((node, i) => {
                const b = box(node);
                const carrier = shape.carriers.includes(i + 1);
                return (
                    <g key={i}>
                        <rect x={b.x} y={b.y} width={BOX_W} height={BOX_H} rx={3} className={carrier ? styles.carrier : styles.modulator} />
                        <text x={b.x + BOX_W / 2} y={b.y + BOX_H / 2 + 4} textAnchor="middle" className={styles.opText}>{`OP${i + 1}`}</text>
                    </g>
                );
            })}
        </svg>
    );
};

export default FmAlgorithmDiagram;
