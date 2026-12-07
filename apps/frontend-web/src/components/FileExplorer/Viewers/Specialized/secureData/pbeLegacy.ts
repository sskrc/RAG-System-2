/**
 * The legacy PKCS#12 password-based encryption of old OpenSSL, Windows and Java
 * exports (RFC 7292 appendix B and C): pbeWithSHAAnd3-KeyTripleDES-CBC,
 * pbeWithSHAAnd2-KeyTripleDES-CBC, pbeWithSHAAnd128BitRC2-CBC,
 * pbeWithSHAAnd40BitRC2-CBC, and the two RC4 forms. WebCrypto has none of the
 * ciphers (and none at all on a plain-HTTP page), so SHA-1, the PKCS#12 key
 * derivation, DES / triple DES, RC2 (RFC 2268) and RC4 are written out here.
 * Everything runs on the bytes in hand; the password is not kept.
 */

// ---------------------------------------------------------------- SHA-1

const rol = (x: number, n: number): number => (x << n) | (x >>> (32 - n));

function sha1(data: Uint8Array): Uint8Array {
    const n = data.length;
    const total = (((n + 8) >> 6) + 1) << 6;
    const m = new Uint8Array(total);
    m.set(data);
    m[n] = 0x80;
    const dv = new DataView(m.buffer);
    dv.setUint32(total - 8, Math.floor((n * 8) / 4294967296));
    dv.setUint32(total - 4, (n * 8) >>> 0);
    let h0 = 0x67452301;
    let h1 = 0xefcdab89 | 0;
    let h2 = 0x98badcfe | 0;
    let h3 = 0x10325476;
    let h4 = 0xc3d2e1f0 | 0;
    const w = new Int32Array(80);
    for (let off = 0; off < total; off += 64) {
        for (let i = 0; i < 16; i++) w[i] = dv.getInt32(off + i * 4);
        for (let i = 16; i < 80; i++) w[i] = rol(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
        let a = h0, b = h1, c = h2, d = h3, e = h4;
        for (let i = 0; i < 80; i++) {
            let f: number;
            let k: number;
            if (i < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
            else if (i < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
            else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc | 0; }
            else { f = b ^ c ^ d; k = 0xca62c1d6 | 0; }
            const t = (rol(a, 5) + f + e + k + w[i]) | 0;
            e = d; d = c; c = rol(b, 30); b = a; a = t;
        }
        h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
    }
    const out = new Uint8Array(20);
    const ov = new DataView(out.buffer);
    [h0, h1, h2, h3, h4].forEach((x, i) => ov.setInt32(i * 4, x));
    return out;
}

// ---------------------------------------------------------------- key derivation (RFC 7292 B.2)

const V = 64;
const U = 20;

/** `len` bytes of key material for `id` (1 key, 2 IV, 3 MAC) from a BMPString password and the salt. */
function pkcs12Kdf(password: Uint8Array, salt: Uint8Array, iterations: number, id: number, len: number): Uint8Array {
    const fill = (src: Uint8Array): Uint8Array => {
        if (src.length === 0) return new Uint8Array(0);
        const out = new Uint8Array(V * Math.ceil(src.length / V));
        for (let i = 0; i < out.length; i++) out[i] = src[i % src.length];
        return out;
    };
    const s = fill(salt);
    const p = fill(password);
    const inp = new Uint8Array(s.length + p.length);
    inp.set(s);
    inp.set(p, s.length);
    const out = new Uint8Array(Math.ceil(len / U) * U);
    const d = new Uint8Array(V).fill(id);
    let a: Uint8Array = new Uint8Array(0);
    for (let at = 0; at < out.length; at += U) {
        const first = new Uint8Array(V + inp.length);
        first.set(d);
        first.set(inp, V);
        a = sha1(first);
        for (let r = 1; r < iterations; r++) a = sha1(a);
        out.set(a, at);
        if (at + U >= out.length) break;
        // I_j = (I_j + B + 1) mod 2^(8V) for every V-byte chunk, with B = A repeated to V bytes
        for (let j = 0; j < inp.length; j += V) {
            let carry = 1;
            for (let k = V - 1; k >= 0; k--) {
                const sum = inp[j + k] + a[k % U] + carry;
                inp[j + k] = sum & 255;
                carry = sum >> 8;
            }
        }
    }
    return out.subarray(0, len);
}

/** The password as the PKCS#12 BMPString: UTF-16 big endian plus a 16-bit zero. */
function bmpPassword(password: string): Uint8Array {
    const out = new Uint8Array(password.length * 2 + 2);
    for (let i = 0; i < password.length; i++) {
        const c = password.charCodeAt(i);
        out[i * 2] = c >> 8;
        out[i * 2 + 1] = c & 255;
    }
    return out;
}

// ---------------------------------------------------------------- DES

const IP = [58, 50, 42, 34, 26, 18, 10, 2, 60, 52, 44, 36, 28, 20, 12, 4, 62, 54, 46, 38, 30, 22, 14, 6, 64, 56, 48, 40, 32, 24, 16, 8,
    57, 49, 41, 33, 25, 17, 9, 1, 59, 51, 43, 35, 27, 19, 11, 3, 61, 53, 45, 37, 29, 21, 13, 5, 63, 55, 47, 39, 31, 23, 15, 7];
const FP = [40, 8, 48, 16, 56, 24, 64, 32, 39, 7, 47, 15, 55, 23, 63, 31, 38, 6, 46, 14, 54, 22, 62, 30, 37, 5, 45, 13, 53, 21, 61, 29,
    36, 4, 44, 12, 52, 20, 60, 28, 35, 3, 43, 11, 51, 19, 59, 27, 34, 2, 42, 10, 50, 18, 58, 26, 33, 1, 41, 9, 49, 17, 57, 25];
const EXP = [32, 1, 2, 3, 4, 5, 4, 5, 6, 7, 8, 9, 8, 9, 10, 11, 12, 13, 12, 13, 14, 15, 16, 17,
    16, 17, 18, 19, 20, 21, 20, 21, 22, 23, 24, 25, 24, 25, 26, 27, 28, 29, 28, 29, 30, 31, 32, 1];
const PERM = [16, 7, 20, 21, 29, 12, 28, 17, 1, 15, 23, 26, 5, 18, 31, 10, 2, 8, 24, 14, 32, 27, 3, 9, 19, 13, 30, 6, 22, 11, 4, 25];
const PC1 = [57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18, 10, 2, 59, 51, 43, 35, 27, 19, 11, 3, 60, 52, 44, 36,
    63, 55, 47, 39, 31, 23, 15, 7, 62, 54, 46, 38, 30, 22, 14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 28, 20, 12, 4];
const PC2 = [14, 17, 11, 24, 1, 5, 3, 28, 15, 6, 21, 10, 23, 19, 12, 4, 26, 8, 16, 7, 27, 20, 13, 2,
    41, 52, 31, 37, 47, 55, 30, 40, 51, 45, 33, 48, 44, 49, 39, 56, 34, 53, 46, 42, 50, 36, 29, 32];
const SHIFTS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];
const SBOX = [
    [14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7, 0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11, 9, 5, 3, 8,
        4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7, 3, 10, 5, 0, 15, 12, 8, 2, 4, 9, 1, 7, 5, 11, 3, 14, 10, 0, 6, 13],
    [15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10, 3, 13, 4, 7, 15, 2, 8, 14, 12, 0, 1, 10, 6, 9, 11, 5,
        0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9, 3, 2, 15, 13, 8, 10, 1, 3, 15, 4, 2, 11, 6, 7, 12, 0, 5, 14, 9],
    [10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8, 13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12, 11, 15, 1,
        13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5, 10, 14, 7, 1, 10, 13, 0, 6, 9, 8, 7, 4, 15, 14, 3, 11, 5, 2, 12],
    [7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15, 13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1, 10, 14, 9,
        10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14, 5, 2, 8, 4, 3, 15, 0, 6, 10, 1, 13, 8, 9, 4, 5, 11, 12, 7, 2, 14],
    [2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9, 14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10, 3, 9, 8, 6,
        4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6, 3, 0, 14, 11, 8, 12, 7, 1, 14, 2, 13, 6, 15, 0, 9, 10, 4, 5, 3],
    [12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11, 10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14, 0, 11, 3, 8,
        9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1, 13, 11, 6, 4, 3, 2, 12, 9, 5, 15, 10, 11, 14, 1, 7, 6, 0, 8, 13],
    [4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1, 13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12, 2, 15, 8, 6,
        1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0, 5, 9, 2, 6, 11, 13, 8, 1, 4, 10, 7, 9, 5, 0, 15, 14, 2, 3, 12],
    [13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7, 1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11, 0, 14, 9, 2,
        7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13, 15, 3, 5, 8, 2, 1, 14, 7, 4, 10, 8, 13, 15, 12, 9, 0, 3, 5, 6, 11],
];

const bitsOf = (b: Uint8Array, at: number, n: number): Uint8Array => {
    const out = new Uint8Array(n * 8);
    for (let i = 0; i < n * 8; i++) out[i] = (b[at + (i >> 3)] >> (7 - (i & 7))) & 1;
    return out;
};

/** The 16 round keys (48 bits each) of an 8-byte DES key. */
function desSchedule(key: Uint8Array, at: number): Uint8Array[] {
    const kb = bitsOf(key, at, 8);
    const cd = new Uint8Array(56);
    for (let i = 0; i < 56; i++) cd[i] = kb[PC1[i] - 1];
    const keys: Uint8Array[] = [];
    for (let r = 0; r < 16; r++) {
        for (let s = 0; s < SHIFTS[r]; s++) {
            const c0 = cd[0];
            const d0 = cd[28];
            cd.copyWithin(0, 1, 28);
            cd[27] = c0;
            cd.copyWithin(28, 29, 56);
            cd[55] = d0;
        }
        const k = new Uint8Array(48);
        for (let i = 0; i < 48; i++) k[i] = cd[PC2[i] - 1];
        keys.push(k);
    }
    return keys;
}

/** One block through DES with `keys` (reversed for decryption). Works on 64 bit-arrays. */
function desBlock(block: Uint8Array, keys: Uint8Array[], decrypt: boolean): Uint8Array {
    const ip = new Uint8Array(64);
    for (let i = 0; i < 64; i++) ip[i] = block[IP[i] - 1];
    let l = ip.slice(0, 32);
    let r = ip.slice(32);
    const x = new Uint8Array(48);
    const f = new Uint8Array(32);
    for (let round = 0; round < 16; round++) {
        const k = keys[decrypt ? 15 - round : round];
        for (let i = 0; i < 48; i++) x[i] = r[EXP[i] - 1] ^ k[i];
        for (let s = 0; s < 8; s++) {
            const o = s * 6;
            const row = (x[o] << 1) | x[o + 5];
            const col = (x[o + 1] << 3) | (x[o + 2] << 2) | (x[o + 3] << 1) | x[o + 4];
            const v = SBOX[s][row * 16 + col];
            f[s * 4] = (v >> 3) & 1;
            f[s * 4 + 1] = (v >> 2) & 1;
            f[s * 4 + 2] = (v >> 1) & 1;
            f[s * 4 + 3] = v & 1;
        }
        const nr = new Uint8Array(32);
        for (let i = 0; i < 32; i++) nr[i] = l[i] ^ f[PERM[i] - 1];
        l = r;
        r = nr;
    }
    const pre = new Uint8Array(64);
    pre.set(r);
    pre.set(l, 32);
    const out = new Uint8Array(64);
    for (let i = 0; i < 64; i++) out[i] = pre[FP[i] - 1];
    return out;
}

const packBits = (bits: Uint8Array, out: Uint8Array, at: number): void => {
    for (let i = 0; i < 8; i++) {
        let v = 0;
        for (let j = 0; j < 8; j++) v = (v << 1) | bits[i * 8 + j];
        out[at + i] = v;
    }
};

/** Triple DES (EDE, 3 independent keys) in CBC mode, decrypting. */
function des3CbcDecrypt(data: Uint8Array, key: Uint8Array, iv: Uint8Array): Uint8Array {
    if (data.length % 8 !== 0) throw new Error('length');
    const k1 = desSchedule(key, 0);
    const k2 = desSchedule(key, 8);
    const k3 = desSchedule(key, 16);
    const out = new Uint8Array(data.length);
    let prev = iv;
    for (let at = 0; at < data.length; at += 8) {
        let b = bitsOf(data, at, 8);
        b = desBlock(b, k3, true);
        b = desBlock(b, k2, false);
        b = desBlock(b, k1, true);
        packBits(b, out, at);
        for (let i = 0; i < 8; i++) out[at + i] ^= prev[i];
        prev = data.subarray(at, at + 8);
    }
    return out;
}

// ---------------------------------------------------------------- RC2 (RFC 2268)

const PITABLE = new Uint8Array([
    0xd9, 0x78, 0xf9, 0xc4, 0x19, 0xdd, 0xb5, 0xed, 0x28, 0xe9, 0xfd, 0x79, 0x4a, 0xa0, 0xd8, 0x9d,
    0xc6, 0x7e, 0x37, 0x83, 0x2b, 0x76, 0x53, 0x8e, 0x62, 0x4c, 0x64, 0x88, 0x44, 0x8b, 0xfb, 0xa2,
    0x17, 0x9a, 0x59, 0xf5, 0x87, 0xb3, 0x4f, 0x13, 0x61, 0x45, 0x6d, 0x8d, 0x09, 0x81, 0x7d, 0x32,
    0xbd, 0x8f, 0x40, 0xeb, 0x86, 0xb7, 0x7b, 0x0b, 0xf0, 0x95, 0x21, 0x22, 0x5c, 0x6b, 0x4e, 0x82,
    0x54, 0xd6, 0x65, 0x93, 0xce, 0x60, 0xb2, 0x1c, 0x73, 0x56, 0xc0, 0x14, 0xa7, 0x8c, 0xf1, 0xdc,
    0x12, 0x75, 0xca, 0x1f, 0x3b, 0xbe, 0xe4, 0xd1, 0x42, 0x3d, 0xd4, 0x30, 0xa3, 0x3c, 0xb6, 0x26,
    0x6f, 0xbf, 0x0e, 0xda, 0x46, 0x69, 0x07, 0x57, 0x27, 0xf2, 0x1d, 0x9b, 0xbc, 0x94, 0x43, 0x03,
    0xf8, 0x11, 0xc7, 0xf6, 0x90, 0xef, 0x3e, 0xe7, 0x06, 0xc3, 0xd5, 0x2f, 0xc8, 0x66, 0x1e, 0xd7,
    0x08, 0xe8, 0xea, 0xde, 0x80, 0x52, 0xee, 0xf7, 0x84, 0xaa, 0x72, 0xac, 0x35, 0x4d, 0x6a, 0x2a,
    0x96, 0x1a, 0xd2, 0x71, 0x5a, 0x15, 0x49, 0x74, 0x4b, 0x9f, 0xd0, 0x5e, 0x04, 0x18, 0xa4, 0xec,
    0xc2, 0xe0, 0x41, 0x6e, 0x0f, 0x51, 0xcb, 0xcc, 0x24, 0x91, 0xaf, 0x50, 0xa1, 0xf4, 0x70, 0x39,
    0x99, 0x7c, 0x3a, 0x85, 0x23, 0xb8, 0xb4, 0x7a, 0xfc, 0x02, 0x36, 0x5b, 0x25, 0x55, 0x97, 0x31,
    0x2d, 0x5d, 0xfa, 0x98, 0xe3, 0x8a, 0x92, 0xae, 0x05, 0xdf, 0x29, 0x10, 0x67, 0x6c, 0xba, 0xc9,
    0xd3, 0x00, 0xe6, 0xcf, 0xe1, 0x9e, 0xa8, 0x2c, 0x63, 0x16, 0x01, 0x3f, 0x58, 0xe2, 0x89, 0xa9,
    0x0d, 0x38, 0x34, 0x1b, 0xab, 0x33, 0xff, 0xb0, 0xbb, 0x48, 0x0c, 0x5f, 0xb9, 0xb1, 0xcd, 0x2e,
    0xc5, 0xf3, 0xdb, 0x47, 0xe5, 0xa5, 0x9c, 0x77, 0x0a, 0xa6, 0x20, 0x68, 0xfe, 0x7f, 0xc1, 0xad,
]);

/** The 64 expanded key words of a key of any length for an effective length of `bits`. */
function rc2Expand(key: Uint8Array, bits: number): Uint16Array {
    const t = key.length;
    const t8 = (bits + 7) >> 3;
    const tm = 255 >> (8 * t8 - bits);
    const l = new Uint8Array(128);
    l.set(key);
    for (let i = t; i < 128; i++) l[i] = PITABLE[(l[i - 1] + l[i - t]) & 255];
    l[128 - t8] = PITABLE[l[128 - t8] & tm];
    for (let i = 127 - t8; i >= 0; i--) l[i] = PITABLE[l[i + 1] ^ l[i + t8]];
    const k = new Uint16Array(64);
    for (let i = 0; i < 64; i++) k[i] = l[2 * i] | (l[2 * i + 1] << 8);
    return k;
}

const ror16 = (x: number, n: number): number => ((x >>> n) | (x << (16 - n))) & 0xffff;

function rc2CbcDecrypt(data: Uint8Array, key: Uint8Array, bits: number, iv: Uint8Array): Uint8Array {
    if (data.length % 8 !== 0) throw new Error('length');
    const k = rc2Expand(key, bits);
    const out = new Uint8Array(data.length);
    const r = new Uint16Array(4);
    const s = [1, 2, 3, 5];
    let prev = iv;
    for (let at = 0; at < data.length; at += 8) {
        for (let i = 0; i < 4; i++) r[i] = data[at + 2 * i] | (data[at + 2 * i + 1] << 8);
        let j = 63;
        const rmix = () => {
            for (let i = 3; i >= 0; i--) {
                r[i] = ror16(r[i], s[i]);
                r[i] = (r[i] - k[j] - (r[(i + 3) & 3] & r[(i + 2) & 3]) - (~r[(i + 3) & 3] & r[(i + 1) & 3])) & 0xffff;
                j--;
            }
        };
        const rmash = () => {
            for (let i = 3; i >= 0; i--) r[i] = (r[i] - k[r[(i + 3) & 3] & 63]) & 0xffff;
        };
        for (let n = 0; n < 5; n++) rmix();
        rmash();
        for (let n = 0; n < 6; n++) rmix();
        rmash();
        for (let n = 0; n < 5; n++) rmix();
        for (let i = 0; i < 4; i++) {
            out[at + 2 * i] = (r[i] & 255) ^ prev[2 * i];
            out[at + 2 * i + 1] = (r[i] >> 8) ^ prev[2 * i + 1];
        }
        prev = data.subarray(at, at + 8);
    }
    return out;
}

// ---------------------------------------------------------------- RC4

function rc4(data: Uint8Array, key: Uint8Array): Uint8Array {
    const s = new Uint8Array(256);
    for (let i = 0; i < 256; i++) s[i] = i;
    for (let i = 0, j = 0; i < 256; i++) {
        j = (j + s[i] + key[i % key.length]) & 255;
        [s[i], s[j]] = [s[j], s[i]];
    }
    const out = new Uint8Array(data.length);
    for (let n = 0, i = 0, j = 0; n < data.length; n++) {
        i = (i + 1) & 255;
        j = (j + s[i]) & 255;
        [s[i], s[j]] = [s[j], s[i]];
        out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
    }
    return out;
}

// ---------------------------------------------------------------- the PBE schemes

interface Scheme {
    name: string;
    cipher: '3des' | 'rc2' | 'rc4';
    keyLen: number;
    /** RC2 effective key length in bits. */
    bits?: number;
}

const SCHEMES: Record<string, Scheme> = {
    '1.2.840.113549.1.12.1.1': { name: 'pbeWithSHAAnd128BitRC4', cipher: 'rc4', keyLen: 16 },
    '1.2.840.113549.1.12.1.2': { name: 'pbeWithSHAAnd40BitRC4', cipher: 'rc4', keyLen: 5 },
    '1.2.840.113549.1.12.1.3': { name: 'pbeWithSHAAnd3-KeyTripleDES-CBC', cipher: '3des', keyLen: 24 },
    '1.2.840.113549.1.12.1.4': { name: 'pbeWithSHAAnd2-KeyTripleDES-CBC', cipher: '3des', keyLen: 16 },
    '1.2.840.113549.1.12.1.5': { name: 'pbeWithSHAAnd128BitRC2-CBC', cipher: 'rc2', keyLen: 16, bits: 128 },
    '1.2.840.113549.1.12.1.6': { name: 'pbeWithSHAAnd40BitRC2-CBC', cipher: 'rc2', keyLen: 5, bits: 40 },
};

/** True when `oid` is one of the legacy PKCS#12 schemes read here. */
export const isLegacyPbe = (oid: string): boolean => oid in SCHEMES;

const MAX_ITERATIONS = 5_000_000;

/** PKCS#7 padding removed, or null when the padding is not valid (the usual sign of a wrong password). */
function unpad(b: Uint8Array): Uint8Array | null {
    const n = b[b.length - 1];
    if (!n || n > 8 || n > b.length) return null;
    for (let i = b.length - n; i < b.length; i++) if (b[i] !== n) return null;
    return b.subarray(0, b.length - n);
}

/**
 * Decrypt `data` with the scheme `oid`, a salt and an iteration count, or null when the
 * result does not look like a successful decryption (bad padding, or `accept` refuses it).
 * An empty password is tried both as nothing and as the two zero bytes.
 */
export function decryptLegacyPbe(
    oid: string, salt: Uint8Array, iterations: number, data: Uint8Array, password: string,
    accept: (plain: Uint8Array) => boolean,
): Uint8Array | null {
    const scheme = SCHEMES[oid];
    if (!scheme || iterations < 1 || iterations > MAX_ITERATIONS) return null;
    const passwords = [bmpPassword(password)];
    if (password === '') passwords.push(new Uint8Array(0));
    for (const pw of passwords) {
        const key = pkcs12Kdf(pw, salt, iterations, 1, scheme.keyLen);
        let plain: Uint8Array | null;
        try {
            if (scheme.cipher === 'rc4') plain = rc4(data, key);
            else {
                const iv = pkcs12Kdf(pw, salt, iterations, 2, 8);
                const raw = scheme.cipher === '3des'
                    ? des3CbcDecrypt(data, scheme.keyLen === 16 ? new Uint8Array([...key, ...key.subarray(0, 8)]) : key, iv)
                    : rc2CbcDecrypt(data, key, scheme.bits ?? 128, iv);
                plain = unpad(raw);
            }
        } catch {
            plain = null;
        }
        if (plain && accept(plain)) return plain;
    }
    return null;
}
