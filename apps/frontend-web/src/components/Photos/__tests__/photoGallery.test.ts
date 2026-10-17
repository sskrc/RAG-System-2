import { describe, expect, it } from 'vitest';
import {
    PHOTO_PAGE_SIZE,
    addCalendarMonths,
    assetMatchesLocalFilters,
    assetTime,
    buildGalleryColumns,
    buildPhotoSearchPayload,
    buildZoomedWidth,
    calendarDaysForMonth,
    clamp,
    dateToInputValue,
    matchFrameMs,
    parseDateInputValue,
    sortPhotoAssets,
    timecodeLabel,
    upsertPhotoAsset,
    type AssetFilterSnapshot,
    type PhotoSearchFilters,
} from '../photoGallery';
import type { PhotoAsset } from '../photoShared';

const asset = (over: Partial<PhotoAsset> & { id: number }): PhotoAsset =>
    ({
        filename: `photo-${over.id}.jpg`,
        virtual_path: `/photos/photo-${over.id}.jpg`,
        media_type: 'image',
        ...over,
    }) as PhotoAsset;

const NO_FILTERS: AssetFilterSnapshot = {
    query: '',
    camera: '',
    gpsBounds: null,
    dateFrom: '',
    dateTo: '',
    selectedClusterId: '',
    mediaType: '',
};

describe('date parsing', () => {
    it('round-trips a local date through the input value', () => {
        const date = new Date(2026, 8, 10);
        expect(dateToInputValue(date)).toBe('2026-09-10');
        expect(parseDateInputValue('2026-09-10')?.getTime()).toBe(date.getTime());
    });

    it('rejects a date that does not exist', () => {
        // `new Date(2026, 1, 30)` silently rolls into March, which would let
        // the picker filter on a day the user never chose.
        expect(parseDateInputValue('2026-02-30')).toBeNull();
        expect(parseDateInputValue('2026-13-01')).toBeNull();
    });

    it('rejects anything that is not YYYY-MM-DD', () => {
        for (const bad of ['', '2026-9-10', '10/09/2026', 'yesterday', '2026-09-10T00:00']) {
            expect(parseDateInputValue(bad), bad).toBeNull();
        }
    });
});

describe('timecodeLabel', () => {
    it('writes the minute in two digits so the badge never changes width', () => {
        expect(timecodeLabel(0)).toBe('00:00');
        expect(timecodeLabel(7_000)).toBe('00:07');
        expect(timecodeLabel(61_000)).toBe('01:01');
        expect(timecodeLabel(261_000)).toBe('04:21');
    });

    it('truncates rather than rounds, so the label names a frame that exists', () => {
        // 9,999ms is still inside the 9th second; rounding up would point at
        // a moment the player has not reached.
        expect(timecodeLabel(9_999)).toBe('00:09');
        expect(timecodeLabel(59_999)).toBe('00:59');
    });

    it('grows an hour field only once there is an hour to show', () => {
        expect(timecodeLabel(3_599_000)).toBe('59:59');
        expect(timecodeLabel(3_600_000)).toBe('1:00:00');
        expect(timecodeLabel(7_384_000)).toBe('2:03:04');
    });

    it('falls back to the head of the file for a value it cannot use', () => {
        // The field comes from the search response, so a missing or broken
        // number has to read as "start here", not as `NaN:NaN`.
        for (const bad of [undefined, null, NaN, -1, -60_000, Infinity, -Infinity]) {
            expect(timecodeLabel(bad), String(bad)).toBe('00:00');
        }
    });
});

describe('matchFrameMs', () => {
    it('keeps the first keyframe, which is a real hit at 0ms', () => {
        expect(matchFrameMs(asset({ id: 1, media_type: 'video', match_frame_ms: 0 }))).toBe(0);
        expect(matchFrameMs(asset({ id: 2, media_type: 'video', match_frame_ms: 261_000 }))).toBe(261_000);
    });

    it('ignores the field on anything the server does not put it on', () => {
        // Stills, and videos the text retriever matched, arrive without it;
        // the timeline and album pages reuse the same type entirely.
        expect(matchFrameMs(asset({ id: 3, media_type: 'video' }))).toBeNull();
        expect(matchFrameMs(asset({ id: 4, media_type: 'image', match_frame_ms: 5_000 }))).toBeNull();
        expect(matchFrameMs(asset({ id: 5, media_type: 'video', match_frame_ms: NaN }))).toBeNull();
    });
});

describe('calendar layout', () => {
    it('always lays out six weeks, so the grid never reflows between months', () => {
        for (const month of [0, 1, 5, 11]) {
            expect(calendarDaysForMonth(new Date(2026, month, 1))).toHaveLength(42);
        }
    });

    it('starts on the Sunday on or before the first of the month', () => {
        // 2026-09-01 is a Tuesday, so the grid opens on Sunday 2026-08-30.
        const days = calendarDaysForMonth(new Date(2026, 8, 1));
        expect(days[0].key).toBe('2026-08-30');
        expect(days[0].inMonth).toBe(false);
        expect(days[2].key).toBe('2026-09-01');
        expect(days[2].inMonth).toBe(true);
    });

    it('steps months without drifting across a year boundary', () => {
        expect(dateToInputValue(addCalendarMonths(new Date(2026, 11, 31), 1))).toBe('2027-01-01');
        expect(dateToInputValue(addCalendarMonths(new Date(2026, 0, 15), -1))).toBe('2025-12-01');
    });
});

describe('zoom', () => {
    it('clamps to the tile size bounds', () => {
        expect(clamp(5, 10, 20)).toBe(10);
        expect(clamp(25, 10, 20)).toBe(20);
        expect(clamp(15, 10, 20)).toBe(15);
    });

    it('rounds the zoomed tile width and keeps it in range', () => {
        expect(buildZoomedWidth(200, 1.5, 120, 260)).toBe(260);
        expect(buildZoomedWidth(200, 0.1, 120, 260)).toBe(120);
        expect(buildZoomedWidth(200, 1.001, 120, 260)).toBe(200);
    });

    it('caps the track width at the container so zooming never scrolls sideways', () => {
        expect(buildGalleryColumns(200, 2, 120, 260))
            .toBe('repeat(auto-fill, minmax(min(260px, 100%), 1fr))');
    });
});

describe('ordering', () => {
    it('prefers the capture time over the file mtime', () => {
        expect(assetTime(asset({ id: 1, captured_at: '2020-01-01T00:00:00Z', modified_at: 2_000_000_000 })))
            .toBe(Date.parse('2020-01-01T00:00:00Z'));
    });

    it('falls back to the mtime when there is no capture time', () => {
        expect(assetTime(asset({ id: 1, modified_at: 1_700_000_000 }))).toBe(1_700_000_000_000);
        expect(assetTime(asset({ id: 1 }))).toBe(0);
    });

    it('ignores an unparseable capture time rather than sorting to NaN', () => {
        expect(assetTime(asset({ id: 1, captured_at: 'not a date', modified_at: 1_700_000_000 })))
            .toBe(1_700_000_000_000);
    });

    it('sorts newest first, breaking ties by id', () => {
        const items = [
            asset({ id: 1, captured_at: '2020-01-01T00:00:00Z' }),
            asset({ id: 3, captured_at: '2026-01-01T00:00:00Z' }),
            asset({ id: 2, captured_at: '2026-01-01T00:00:00Z' }),
        ];
        expect(sortPhotoAssets(items).map((a) => a.id)).toEqual([3, 2, 1]);
    });

    it('does not mutate its input', () => {
        const items = [asset({ id: 1 }), asset({ id: 2 })];
        sortPhotoAssets(items);
        expect(items.map((a) => a.id)).toEqual([1, 2]);
    });
});

describe('local filters', () => {
    it('matches the text query against every searchable field', () => {
        const item = asset({ id: 1, camera_model: 'X-T5', place_label: 'Chiba' });
        for (const query of ['photo-1', 'x-t5', 'CHIBA', '/photos/']) {
            expect(assetMatchesLocalFilters(item, { ...NO_FILTERS, query }), query).toBe(true);
        }
        expect(assetMatchesLocalFilters(item, { ...NO_FILTERS, query: 'nikon' })).toBe(false);
    });

    it('keeps a pushed asset of the other kind out of a "videos only" search', () => {
        // SSE で届いた静止画を、動画だけの検索結果に差し込まない。
        const still = asset({ id: 1, media_type: 'image' });
        const clip = asset({ id: 2, media_type: 'video' });
        expect(assetMatchesLocalFilters(still, { ...NO_FILTERS, mediaType: 'video' })).toBe(false);
        expect(assetMatchesLocalFilters(clip, { ...NO_FILTERS, mediaType: 'video' })).toBe(true);
        expect(assetMatchesLocalFilters(still, NO_FILTERS)).toBe(true);
    });

    it('excludes an asset with no capture date from a date range', () => {
        const undated = asset({ id: 1 });
        expect(assetMatchesLocalFilters(undated, { ...NO_FILTERS, dateFrom: '2020-01-01' })).toBe(false);
        expect(assetMatchesLocalFilters(undated, { ...NO_FILTERS, dateTo: '2030-01-01' })).toBe(false);
    });

    it('handles a bounding box that crosses the antimeridian', () => {
        const filters = {
            ...NO_FILTERS,
            gpsBounds: { min_lat: 0, max_lat: 60, min_lon: 170, max_lon: -170 },
        };
        expect(assetMatchesLocalFilters(asset({ id: 1, gps_lat: 30, gps_lon: 179 }), filters)).toBe(true);
        expect(assetMatchesLocalFilters(asset({ id: 2, gps_lat: 30, gps_lon: -179 }), filters)).toBe(true);
        expect(assetMatchesLocalFilters(asset({ id: 3, gps_lat: 30, gps_lon: 0 }), filters)).toBe(false);
    });

    it('excludes an asset with no coordinates from a map filter', () => {
        const filters = {
            ...NO_FILTERS,
            gpsBounds: { min_lat: 0, max_lat: 60, min_lon: 130, max_lon: 150 },
        };
        expect(assetMatchesLocalFilters(asset({ id: 1 }), filters)).toBe(false);
    });
});

describe('upsertPhotoAsset', () => {
    const existing = [
        asset({ id: 1, captured_at: '2026-01-02T00:00:00Z' }),
        asset({ id: 2, captured_at: '2026-01-01T00:00:00Z' }),
    ];

    it('replaces an asset in place and re-sorts', () => {
        const updated = asset({ id: 2, captured_at: '2026-01-03T00:00:00Z' });
        expect(upsertPhotoAsset(existing, updated).map((a) => a.id)).toEqual([2, 1]);
    });

    it('drops an asset that the current filters no longer match', () => {
        // Editing a photo out of the filtered set should remove it from the
        // grid, not leave a stale tile behind.
        const filters = { ...NO_FILTERS, query: 'photo-1' };
        expect(upsertPhotoAsset(existing, asset({ id: 2 }), filters).map((a) => a.id)).toEqual([1]);
    });

    it('keeps a non-matching asset when the caller insists', () => {
        const filters = { ...NO_FILTERS, query: 'photo-1' };
        expect(upsertPhotoAsset(existing, asset({ id: 2 }), filters, true).map((a) => a.id).sort())
            .toEqual([1, 2]);
    });
});

/**
 * 検索ペイロード。入口が 1 本になったので (`POST {apiBase}/search`)、
 * 「AI 検索かどうか」で宛先も形も変わらない — 空でない項目だけを載せる
 * 1 つの純関数が全部を決める。
 */
describe('buildPhotoSearchPayload', () => {
    const EMPTY: PhotoSearchFilters = {
        query: '',
        camera: '',
        dateFrom: '',
        dateTo: '',
        gpsBounds: null,
        selectedPersonIds: [],
        personMatch: 'any',
        selectedClusterId: '',
        mediaType: '',
    };

    it('sends only the page for a tab with no filters', () => {
        expect(buildPhotoSearchPayload(null)).toEqual({ limit: PHOTO_PAGE_SIZE });
    });

    it('leaves an empty filter out rather than sending a blank one', () => {
        // 空文字を送るとサーバー側で「空クエリ」と「クエリ無し」の区別が
        // 消え、時系列経路に落ちない。
        expect(buildPhotoSearchPayload(EMPTY)).toEqual({ limit: PHOTO_PAGE_SIZE });
    });

    it('trims the query and the camera', () => {
        expect(buildPhotoSearchPayload({ ...EMPTY, query: '  海  ', camera: ' EOS R6 ' }))
            .toEqual({ limit: PHOTO_PAGE_SIZE, query: '海', cameras: ['EOS R6'] });
    });

    it('carries every filter the search tab can set', () => {
        expect(buildPhotoSearchPayload({
            query: '猫',
            camera: 'EOS',
            dateFrom: '2026-01-01',
            dateTo: '2026-02-01',
            gpsBounds: { min_lat: 1, max_lat: 2, min_lon: 3, max_lon: 4 },
            selectedPersonIds: [7, 9],
            personMatch: 'all',
            selectedClusterId: 3,
            mediaType: 'video',
        })).toEqual({
            limit: PHOTO_PAGE_SIZE,
            query: '猫',
            cameras: ['EOS'],
            date_from: '2026-01-01',
            date_to: '2026-02-01',
            gps_bounds: { min_lat: 1, max_lat: 2, min_lon: 3, max_lon: 4 },
            person_groups: [[7], [9]],
            cluster_ids: [3],
            media_type: 'video',
        });
    });

    it('sends no people when none is chosen, whatever the match', () => {
        expect(buildPhotoSearchPayload({ ...EMPTY, personMatch: 'all' }))
            .toEqual({ limit: PHOTO_PAGE_SIZE });
    });

    it('sends any of the chosen people as one group', () => {
        expect(buildPhotoSearchPayload({ ...EMPTY, selectedPersonIds: [7, 9], personMatch: 'any' }))
            .toEqual({ limit: PHOTO_PAGE_SIZE, person_groups: [[7, 9]] });
    });

    it('pages from the offset the previous response reported', () => {
        expect(buildPhotoSearchPayload({ ...EMPTY, query: '海' }, 200))
            .toEqual({ limit: PHOTO_PAGE_SIZE, offset: 200, query: '海' });
    });

    it('omits offset on the first page', () => {
        expect(buildPhotoSearchPayload(EMPTY, 0)).not.toHaveProperty('offset');
    });
});
