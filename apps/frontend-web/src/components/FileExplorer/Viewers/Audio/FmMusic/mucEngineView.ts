/* The MUCOM88 MML view with the real environment: the Worker Vite builds and the engine under /libs/fm-audio/ (the FMP one is fmpEngineView.ts).
   The registry row imports this; a test builds its own with `createMucView`. */

import { createMucEnvironment } from './mucRuntime';
import { createMucView } from './mucView';
import { shippedRhythmRom } from './rhythmRom';

const mucEngineView = createMucView(createMucEnvironment, () => shippedRhythmRom(window.location.origin));

export default mucEngineView;
