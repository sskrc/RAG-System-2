import { BaseClient, BaseResponse } from 'geotiff';
import type { ByteSource } from '../microscopy/types';

// geotiff reads a remote file through a client that answers `Range` requests;
// this one answers them from a ByteSource (a Range request per read for a
// file on the server, memory for a file in hand).

class RangeResponse extends BaseResponse {
    constructor(private readonly data: Uint8Array, private readonly start: number, private readonly total: number) { super(); }
    get status() { return 206; }
    get ok() { return true; }
    getHeader(name: string) {
        const n = name.toLowerCase();
        if (n === 'content-range') return `bytes ${this.start}-${this.start + this.data.length - 1}/${this.total}`;
        if (n === 'content-type') return 'application/octet-stream';
        return undefined;
    }
    async getData() { return this.data.buffer.slice(this.data.byteOffset, this.data.byteOffset + this.data.byteLength) as ArrayBuffer; }
}

/** geotiff's HTTP client over a ByteSource: each `Range: bytes=a-b` is one read. */
export class ByteSourceClient extends BaseClient {
    constructor(private readonly src: ByteSource) { super('byte-source://'); }
    async request(options: RequestInit = {}): Promise<BaseResponse> {
        const headers = new Headers(options.headers);
        const m = /bytes=(\d+)-(\d+)/.exec(headers.get('Range') ?? '');
        const start = m ? Number(m[1]) : 0;
        const end = Math.min(this.src.size - 1, m ? Number(m[2]) : this.src.size - 1);
        return new RangeResponse(await this.src.read(start, Math.max(0, end - start + 1)), start, this.src.size);
    }
}
