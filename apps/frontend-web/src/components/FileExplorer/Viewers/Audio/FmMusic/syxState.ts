/* The state words of the SysEx voice engine (apps/fm-audio/syx/wrapper.cpp): which keys are held and how loud the last block was.

   [0] the loop count (a keyboard has none: always 0), [1..4] the keys held (bit n of the 128 MIDI notes, 32 to a word), [5] how many keys are held,
   [6] and [7] the peak of the left and the right channel (0 to 32768) of what was made since the words were last read. */

export const SYX_STATE_WORDS = 8;

export interface SyxState {
    /** The MIDI notes of the keys held, in order. */
    held: number[];
    peakLeft: number;
    peakRight: number;
}

export function decodeSyxState(words: Uint32Array): SyxState {
    const held: number[] = [];
    for (let word = 0; word < 4; word++) {
        const bits = words[1 + word] ?? 0;
        for (let bit = 0; bit < 32; bit++) if ((bits >>> bit) & 1) held.push(word * 32 + bit);
    }
    return { held, peakLeft: words[6] ?? 0, peakRight: words[7] ?? 0 };
}
