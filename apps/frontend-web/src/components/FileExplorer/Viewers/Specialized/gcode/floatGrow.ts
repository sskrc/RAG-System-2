/** A growing Float32Array for vertex data (the two parsers fill it six floats at a time). */
export class FloatGrow {
    private buf = new Float32Array(4096);
    length = 0;

    push6(a: number, b: number, c: number, d: number, e: number, f: number) {
        if (this.length + 6 > this.buf.length) {
            const next = new Float32Array(this.buf.length * 2);
            next.set(this.buf);
            this.buf = next;
        }
        const buf = this.buf;
        const i = this.length;
        buf[i] = a; buf[i + 1] = b; buf[i + 2] = c;
        buf[i + 3] = d; buf[i + 4] = e; buf[i + 5] = f;
        this.length = i + 6;
    }

    /** Vertex count (three floats per vertex). */
    get vertices() {
        return this.length / 3;
    }

    finish() {
        return this.buf.slice(0, this.length);
    }
}
