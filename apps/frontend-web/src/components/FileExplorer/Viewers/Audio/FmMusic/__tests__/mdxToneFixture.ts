/* The VOPM text of a tone, for the tests of the MDX view (the form the viewer's copy button writes: fmToneFormats.ts). */
import { toneToVopm } from '../fmToneFormats';
import type { FmFourOpTone } from '../fmView';

export const fmToneToVopmFixture = (tone: FmFourOpTone): string => toneToVopm(tone, tone.number ?? 0, '');
