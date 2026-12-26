/**
 * MAVLink telemetry log (.tlog): each record is an 8-byte big-endian time in
 * microseconds followed by one MAVLink v1 (0xFE) or v2 (0xFD) packet. Packets
 * are counted by message id; the position messages give a track. The CRC is
 * not checked and message fields are not decoded beyond the position ones.
 */

import { EmbeddedError } from './error';

export interface MavMessage {
    id: number;
    name: string;
    count: number;
    /** Seconds from the first packet. */
    first: number;
    last: number;
}

export interface MavDoc {
    messages: MavMessage[];
    packets: number;
    durationS: number;
    versions: string;
    systems: number[];
    /** Track points: seconds, longitude and latitude in degrees, altitude in metres. */
    track: { t: number; lon: number; lat: number; alt: number }[];
    trackFrom: string;
    notes: string[];
}

const NAMES: Record<number, string> = {
    0: 'HEARTBEAT', 1: 'SYS_STATUS', 2: 'SYSTEM_TIME', 4: 'PING', 20: 'PARAM_REQUEST_READ', 21: 'PARAM_REQUEST_LIST', 22: 'PARAM_VALUE', 23: 'PARAM_SET',
    24: 'GPS_RAW_INT', 25: 'GPS_STATUS', 26: 'SCALED_IMU', 27: 'RAW_IMU', 29: 'SCALED_PRESSURE', 30: 'ATTITUDE', 31: 'ATTITUDE_QUATERNION',
    32: 'LOCAL_POSITION_NED', 33: 'GLOBAL_POSITION_INT', 35: 'RC_CHANNELS_RAW', 36: 'SERVO_OUTPUT_RAW', 42: 'MISSION_CURRENT', 44: 'MISSION_COUNT',
    46: 'MISSION_ITEM_REACHED', 47: 'MISSION_ACK', 62: 'NAV_CONTROLLER_OUTPUT', 65: 'RC_CHANNELS', 73: 'MISSION_ITEM_INT', 74: 'VFR_HUD',
    76: 'COMMAND_LONG', 77: 'COMMAND_ACK', 83: 'ATTITUDE_TARGET', 85: 'POSITION_TARGET_LOCAL_NED', 87: 'POSITION_TARGET_GLOBAL_INT',
    105: 'HIGHRES_IMU', 109: 'RADIO_STATUS', 125: 'POWER_STATUS', 141: 'ALTITUDE', 147: 'BATTERY_STATUS', 230: 'ESTIMATOR_STATUS',
    241: 'VIBRATION', 242: 'HOME_POSITION', 245: 'EXTENDED_SYS_STATE', 253: 'STATUSTEXT',
};

const MAX_TRACK = 200_000;

export function parseTlog(bytes: Uint8Array, truncated: boolean): MavDoc {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const counts = new Map<number, { n: number; first: number; last: number }>();
    const systems = new Set<number>();
    const gpi: MavDoc['track'] = [];
    const raw: MavDoc['track'] = [];
    const notes: string[] = [];
    let p = 0, packets = 0, v1 = 0, v2 = 0;
    let t0 = 0, tEnd = 0;
    while (p + 8 + 8 <= bytes.length) {
        const ts = Number(dv.getBigUint64(p, false));
        const q = p + 8;
        const magic = bytes[q];
        let len: number, total: number, id: number, payload: number, sys: number;
        if (magic === 0xfe) { len = bytes[q + 1]; total = 6 + len + 2; id = bytes[q + 5]; payload = q + 6; sys = bytes[q + 3]; v1++; }
        else if (magic === 0xfd) {
            len = bytes[q + 1];
            total = 10 + len + 2 + (bytes[q + 2] & 1 ? 13 : 0);
            id = bytes[q + 7] | (bytes[q + 8] << 8) | (bytes[q + 9] << 16);
            payload = q + 10; sys = bytes[q + 5]; v2++;
        } else { if (packets === 0) throw new EmbeddedError('notTlog'); notes.push('tlogResync'); break; }
        if (q + total > bytes.length) break;
        if (packets === 0) t0 = ts;
        tEnd = ts;
        const t = (ts - t0) / 1e6;
        packets++;
        systems.add(sys);
        const c = counts.get(id);
        if (c) { c.n++; c.last = t; } else counts.set(id, { n: 1, first: t, last: t });
        // MAVLink 2 drops trailing zero bytes of a payload: read a short one as if zero-padded.
        const field = (o: number, size: number): number => {
            let v = 0;
            for (let i = size - 1; i >= 0; i--) v = v * 256 + (o + i < len ? bytes[payload + o + i] : 0);
            return v;
        };
        const i32 = (o: number): number => { const v = field(o, 4); return v > 0x7fffffff ? v - 0x100000000 : v; };
        if (id === 33 && gpi.length < MAX_TRACK) gpi.push({ t, lat: i32(4) / 1e7, lon: i32(8) / 1e7, alt: i32(12) / 1000 });
        else if (id === 24 && raw.length < MAX_TRACK && field(28, 1) >= 2) raw.push({ t, lat: i32(8) / 1e7, lon: i32(12) / 1e7, alt: i32(16) / 1000 });
        p = q + total;
    }
    if (packets === 0) throw new EmbeddedError('notTlog');
    if (truncated) notes.push('headOnly');
    const useGpi = gpi.length > 0;
    return {
        messages: [...counts].map(([id, c]) => ({ id, name: NAMES[id] ?? `#${id}`, count: c.n, first: c.first, last: c.last })).sort((a, b) => b.count - a.count),
        packets, durationS: (tEnd - t0) / 1e6, versions: [v1 ? `v1 ×${v1}` : '', v2 ? `v2 ×${v2}` : ''].filter(Boolean).join(', '),
        systems: [...systems].sort((a, b) => a - b), track: (useGpi ? gpi : raw).filter(pt => pt.lat !== 0 || pt.lon !== 0),
        trackFrom: useGpi ? 'GLOBAL_POSITION_INT' : raw.length ? 'GPS_RAW_INT' : '', notes,
    };
}
