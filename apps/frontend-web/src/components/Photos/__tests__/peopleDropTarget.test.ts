import { describe, expect, it } from 'vitest';
import {
    bestOverlapTarget,
    canUseDropTarget,
    dragFootprint,
    type PersonDragSource,
} from '../utils/peopleDropTarget';
import { personFaceIdLookup } from '../photoTypes';

const rootPerson: PersonDragSource = { personId: 7, sourceGroupId: null, sourceClusterId: null };
const fromFolder: PersonDragSource = { personId: 7, sourceGroupId: 3, sourceClusterId: null };
const cluster: PersonDragSource = { personId: -12, sourceGroupId: null, sourceClusterId: 12 };

describe('canUseDropTarget', () => {
    it('lets a root person drop on another person, a cluster or a folder', () => {
        expect(canUseDropTarget(rootPerson, { kind: 'person', id: 8 })).toBe(true);
        expect(canUseDropTarget(rootPerson, { kind: 'cluster', id: 12 })).toBe(true);
        expect(canUseDropTarget(rootPerson, { kind: 'group', id: 3 })).toBe(true);
    });

    it('never drops a tile onto itself', () => {
        expect(canUseDropTarget(rootPerson, { kind: 'person', id: 7 })).toBe(false);
        expect(canUseDropTarget(cluster, { kind: 'cluster', id: 12 })).toBe(false);
    });

    it('takes a cluster onto a person whose id is the cluster id', () => {
        // A cluster drags as person -12; person 12 is somebody else.
        expect(canUseDropTarget(cluster, { kind: 'person', id: 12 })).toBe(true);
    });

    it('only lets a person out of a folder into another folder', () => {
        expect(canUseDropTarget(fromFolder, { kind: 'person', id: 8 })).toBe(false);
        expect(canUseDropTarget(fromFolder, { kind: 'cluster', id: 12 })).toBe(false);
        expect(canUseDropTarget(fromFolder, { kind: 'group', id: 4 })).toBe(true);
    });

    it('refuses no target', () => {
        expect(canUseDropTarget(rootPerson, null)).toBe(false);
    });
});

describe('dragFootprint', () => {
    it('is the tile at 78%, clamped to 64–96 px, centred on the pointer', () => {
        expect(dragFootprint(100, 200, 100, 100)).toEqual({ left: 61, right: 139, top: 161, bottom: 239 });
        expect(dragFootprint(0, 0, 40, 400)).toEqual({ left: -32, right: 32, top: -48, bottom: 48 });
    });
});

describe('bestOverlapTarget', () => {
    const footprint = { left: 0, right: 80, top: 0, bottom: 80 };
    const box = (left: number, top: number, size = 80) => ({ left, right: left + size, top, bottom: top + size });

    it('takes the candidate covered the most', () => {
        const target = bestOverlapTarget(footprint, [
            { target: { kind: 'person', id: 1 }, bounds: box(60, 0) },
            { target: { kind: 'person', id: 2 }, bounds: box(20, 20) },
        ]);
        expect(target).toEqual({ kind: 'person', id: 2 });
    });

    it('needs at least 28% of the smaller area', () => {
        // 22 × 80 of an 80 × 80 tile: 27.5%.
        expect(bestOverlapTarget(footprint, [{ target: { kind: 'group', id: 1 }, bounds: box(58, 0) }])).toBeNull();
        // 23 × 80: 28.75%.
        expect(bestOverlapTarget(footprint, [{ target: { kind: 'group', id: 1 }, bounds: box(57, 0) }])).toEqual({ kind: 'group', id: 1 });
    });

    it('measures a small target against its own area', () => {
        // A 20 × 20 tile wholly inside the footprint is 100% covered.
        expect(bestOverlapTarget(footprint, [{ target: { kind: 'cluster', id: 5 }, bounds: box(30, 30, 20) }])).toEqual({ kind: 'cluster', id: 5 });
    });

    it('finds nothing among no candidates', () => {
        expect(bestOverlapTarget(footprint, [])).toBeNull();
    });
});

describe('personFaceIdLookup', () => {
    const clusters = [
        { id: 1, person_id: 9, representative_face_id: 101 },
        { id: 2, person_id: 9, representative_face_id: 102 },
        { id: 3, person_id: 9, representative_face_id: null },
        { id: 4, person_id: 10, representative_face_id: 104 },
    ];
    const faceOf = personFaceIdLookup(clusters);

    it("uses the person's own pick first", () => {
        expect(faceOf({ id: 9, representative_face_id: 900, primary_cluster_id: 2, cluster_ids: [1, 2] })).toBe(900);
    });

    it('then the primary cluster, then the other clusters in order', () => {
        expect(faceOf({ id: 9, primary_cluster_id: 2, cluster_ids: [1, 2] })).toBe(102);
        expect(faceOf({ id: 9, primary_cluster_id: 3, cluster_ids: [3, 1] })).toBe(101);
    });

    it('then any cluster that points at the person', () => {
        expect(faceOf({ id: 10, cluster_ids: [] })).toBe(104);
        expect(faceOf({ id: 11, cluster_ids: [3] })).toBeNull();
    });
});
