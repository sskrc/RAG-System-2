// What the IFC and 3DM readers hand to Cad3dPreview: meshes and polylines
// that belong to a group, and the groups (3DM layers, IFC spatial containers)
// in a tree. Visibility is switched per group; a hidden group hides its children.

export interface Cad3dMesh {
    name: string;
    group: number;
    /** 0xRRGGBB; null when the file gives none (the viewer's default surface). */
    color: number | null;
    /** 0-1 per vertex, when the colours are per vertex (IFC). */
    colors: Float32Array | null;
    /** The surface is translucent (glass). */
    translucent: boolean;
    position: Float32Array;
    normal: Float32Array | null;
    index: Uint32Array;
}

export interface Cad3dLine {
    name: string;
    group: number;
    color: number | null;
    /** x y z of consecutive points. */
    positions: Float32Array;
}

export interface Cad3dGroup {
    id: number;
    name: string;
    /** What the group is: an IFC type name or "Layer". */
    kind: string;
    parent: number | null;
    /** Elements (objects) in the group itself, not its children. */
    count: number;
    visible: boolean;
}

export interface Cad3dModel {
    format: string;
    meshes: Cad3dMesh[];
    lines: Cad3dLine[];
    groups: Cad3dGroup[];
    info: [string, string][];
    /** Keys under `preview.geo3d.note.`. */
    notes: string[];
}

/** Ceilings a file may expand to. */
export const MAX_TRIANGLES = 8_000_000;
export const MAX_FILE_BYTES = 256 * 1024 * 1024;
