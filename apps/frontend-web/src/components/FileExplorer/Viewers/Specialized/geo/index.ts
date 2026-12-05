// The extra geo readers behind GeoMapPreview: one entry (`readGeoExtra`) that
// picks a reader by the file's extension, and the sniffs for the extensions
// other formats share (.gml, .obs, .nav, .sim, .crs, .apa).
import { type GeoExtra, utf8 } from './types';
import { looksLikeIgc, readIgc } from './igc';
import { readHrm, readPwx, readTcx } from './sportsLog';
import { looksLikeNmea, readNmea, readUbx } from './nmea';
import { readAis } from './ais';
import { readWkbFile, readWkt } from './wkt';
import { looksLikeCityGml, readCityGml, readCityJson } from './cityModel';
import { readSima } from './sima';
import { looksLikeFgb, readFgb } from './flatgeobuf';
import { readOem, readOmm, readTle } from './orbit';
import { readRinex } from './rinex';

type GeoExtraKind =
    | 'igc' | 'tcx' | 'crs' | 'pwx' | 'hrm' | 'nmea' | 'ubx' | 'ais' | 'wkt' | 'wkb' | 'ewkb'
    | 'cityjson' | 'citygml' | 'gml' | 'sima' | 'fgb' | 'tle' | '3le' | 'omm' | 'oem' | 'rinex';

const BY_EXTENSION: Record<string, GeoExtraKind> = {
    igc: 'igc', tcx: 'tcx', crs: 'crs', pwx: 'pwx', hrm: 'hrm',
    nmea: 'nmea', nmea0183: 'nmea', ubx: 'ubx', ais: 'ais',
    wkt: 'wkt', wkb: 'wkb', ewkb: 'ewkb', citygml: 'citygml', gml: 'gml',
    sim: 'sima', sima: 'sima', apa: 'sima', fgb: 'fgb',
    tle: 'tle', '3le': '3le', omm: 'omm', oem: 'oem',
    rinex: 'rinex', rnx: 'rinex', obs: 'rinex', nav: 'rinex', sp3: 'rinex',
};

const geoExtraKindOf = (filename: string): GeoExtraKind | null => {
    const lower = filename.toLowerCase();
    if (lower.endsWith('.city.json')) return 'cityjson';
    const ext = lower.slice(lower.lastIndexOf('.') + 1);
    return BY_EXTENSION[ext] ?? null;
};

export const isGeoExtraFile = (filename: string): boolean => geoExtraKindOf(filename) !== null;

export const readGeoExtra = (filename: string, bytes: Uint8Array): GeoExtra => {
    const kind = geoExtraKindOf(filename);
    switch (kind) {
        case 'igc': return readIgc(bytes);
        case 'tcx': return readTcx(bytes, 'TCX');
        case 'crs': return readTcx(bytes, 'CRS');
        case 'pwx': return readPwx(bytes);
        case 'hrm': return readHrm(bytes);
        case 'nmea': return readNmea(bytes);
        case 'ubx': return readUbx(bytes);
        case 'ais': return readAis(bytes);
        case 'wkt': return readWkt(bytes);
        case 'wkb': return readWkbFile(bytes, 'WKB');
        case 'ewkb': return readWkbFile(bytes, 'EWKB');
        case 'cityjson': return readCityJson(bytes);
        case 'citygml': return readCityGml(bytes, 'CityGML');
        case 'gml': return readCityGml(bytes, 'GML');
        case 'sima': return readSima(bytes);
        case 'fgb': return readFgb(bytes);
        case 'tle': return readTle(bytes, 'TLE');
        case '3le': return readTle(bytes, '3LE');
        case 'omm': return readOmm(bytes);
        case 'oem': return readOem(bytes);
        case 'rinex': return readRinex(bytes, filename.toLowerCase().endsWith('.sp3') ? 'SP3' : 'RINEX');
        default: throw new Error('not a geo file');
    }
};

const headText = (head: Uint8Array) => utf8(head.subarray(0, 4096));

/**
 * For the extensions other formats share: whether the head of the file is
 * one of ours (`.gml` is also a graph format, `.obs` / `.nav` / `.sim` /
 * `.crs` / `.apa` are used by other tools).
 */
export const sniffGeoExtra = (head: Uint8Array, filename: string): boolean => {
    const kind = geoExtraKindOf(filename);
    switch (kind) {
        case 'gml': case 'citygml': return looksLikeCityGml(head);
        case 'rinex': return /RINEX VERSION \/ TYPE/.test(headText(head)) || /^#[a-dA-D][PV]/.test(headText(head));
        case 'sima': return /^\s*G00,/m.test(headText(head)) || /^\s*[AZ]\d\d,/m.test(headText(head));
        case 'crs': return /TrainingCenterDatabase|<Course\b/.test(headText(head));
        case 'igc': return looksLikeIgc(head);
        case 'nmea': return looksLikeNmea(head);
        case 'fgb': return looksLikeFgb(head);
        default: return kind !== null;
    }
};

export type { GeoExtra } from './types';
