import { describe, expect, it } from 'vitest';
import { looksLikeVensimMdl } from '../mdlSniff';

const bytes = (text: string) => new TextEncoder().encode(text);

describe('looksLikeVensimMdl', () => {
    it('takes a Vensim model by its mark, an equation or its sketch', () => {
        expect(looksLikeVensimMdl(bytes('\uFEFF{UTF-8}\nPopulation = INTEG(births, 100)\n\t~\tpeople\n\t~\t|'))).toBe(true);
        expect(looksLikeVensimMdl(bytes('birth rate = 0.03\n\t~\t1/Year\n\t~\tper year\n\t|\n'))).toBe(true);
        expect(looksLikeVensimMdl(bytes('\\\\\\---/// Sketch information - do not modify anything except names\n'))).toBe(true);
    });

    it('takes a Shift_JIS model by its ASCII structure', () => {
        // 人口 = 100 ~ 人 ~ |  in Shift_JIS
        const sjis = new Uint8Array([0x90, 0x6c, 0x8c, 0xfb, 0x20, 0x3d, 0x20, 0x31, 0x30, 0x30, 0x0a, 0x7e, 0x90, 0x6c, 0x0a, 0x7e, 0x0a, 0x7c]);
        expect(looksLikeVensimMdl(sjis)).toBe(true);
    });

    it('leaves a Simulink model to the text view', () => {
        expect(looksLikeVensimMdl(bytes('Model {\n  Name\t\t\t  "untitled"\n  Version\t\t  7.4\n  System {\n    Name "untitled"\n  }\n}\n'))).toBe(false);
    });
});
