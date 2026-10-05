import { describe, expect, it } from 'vitest';
import { parseWafPreset } from '../wafPreset';

// The shape of a webaudiofontdata preset file (written here, not copied):
// a console.log, then one `var` with leading-comma fields, a base64 sample,
// and `//` comments after each zone - one of them holding a quote.
const PRESET = `console.log('load _drum_35_0_Test_sf2_file');
var _drum_35_0_Test_sf2_file={
	zones:[
		{
			midi:128
			,originalPitch:3500
			,keyRangeLow:35
			,keyRangeHigh:35
			,loopStart:0
			,loopEnd:0
			,coarseTune:0
			,fineTune:-12
			,sampleRate:22050
			,ahdsr:[{duration:0,volume:1},{duration:0.5,volume:0.25e0}]
			,file:'SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU2LjQwLjEwMQ=='
		}
			//'b02 Dry Medium Kick
		,{
			midi:128, /* inline */ anchor:0.006, ahdsr:true
			,sample:'AAAB/w+='
		}
			//_tone.kick2
	]
};
`;

describe('parseWafPreset', () => {
    it('reads the assigned literal as data', () => {
        const preset = parseWafPreset(PRESET, '_drum_35_0_Test_sf2_file');
        expect(preset).not.toBeNull();
        expect(preset!.zones).toHaveLength(2);
        expect(preset!.zones[0]).toEqual({
            midi: 128,
            originalPitch: 3500,
            keyRangeLow: 35,
            keyRangeHigh: 35,
            loopStart: 0,
            loopEnd: 0,
            coarseTune: 0,
            fineTune: -12,
            sampleRate: 22050,
            ahdsr: [{ duration: 0, volume: 1 }, { duration: 0.5, volume: 0.25 }],
            file: 'SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU2LjQwLjEwMQ==',
        });
        expect(preset!.zones[1]).toEqual({ midi: 128, anchor: 0.006, ahdsr: true, sample: 'AAAB/w+=' });
    });

    it('accepts the other assignment forms and string escapes', () => {
        const source = `window.X = { "zones": [ { 'name': 'it\\'s \\u0041\\n', n: .5, t: null } ], };`;
        expect(parseWafPreset(source, 'X')).toEqual({ zones: [{ name: "it's A\n", n: 0.5, t: null }] });
        expect(parseWafPreset(`X={zones:[]}`, 'X')).toEqual({ zones: [] });
    });

    it('is null for a file that is not the plain literal', () => {
        // Another variable, a call, a reference, no zones, broken syntax.
        expect(parseWafPreset(PRESET, '_drum_36_0_Test_sf2_file')).toBeNull();
        expect(parseWafPreset(`var X = { zones: [ fetch('/x') ] };`, 'X')).toBeNull();
        expect(parseWafPreset(`var X = { zones: other };`, 'X')).toBeNull();
        expect(parseWafPreset(`var X = { files: [] };`, 'X')).toBeNull();
        expect(parseWafPreset(`var X = { zones: [ { midi: 1 }`, 'X')).toBeNull();
        expect(parseWafPreset(`var X = { zones: [ 'unterminated ] };`, 'X')).toBeNull();
    });

    it('does not let a key reach the prototype', () => {
        const preset = parseWafPreset(`var X = { zones: [ { __proto__: { polluted: 1 }, midi: 2 } ] };`, 'X');
        const zone = preset!.zones[0] as Record<string, unknown>;
        expect(zone.midi).toBe(2);
        expect(zone.polluted).toBeUndefined();
        expect(Object.getPrototypeOf(zone)).toBe(Object.prototype);
    });

    it('reads a megabyte-sized sample without trouble', () => {
        const big = `var X={zones:[{file:'${'A'.repeat(1_500_000)}'}]};`;
        const preset = parseWafPreset(big, 'X');
        expect((preset!.zones[0] as { file: string }).file).toHaveLength(1_500_000);
    });
});
