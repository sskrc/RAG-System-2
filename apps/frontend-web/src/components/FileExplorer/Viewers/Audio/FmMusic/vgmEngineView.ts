/* The register-log view with the real environment: the Worker Vite builds and the engine under /libs/fm-audio/ (the GME one is gmeEngineView.ts).
   The registry row imports this; a test builds its own with `createVgmView`. */

import { shippedRhythmRom } from './rhythmRom';
import { createVgmEnvironment } from './vgmRuntime';
import { createVgmView } from './vgmView';

const vgmEngineView = createVgmView(createVgmEnvironment, () => shippedRhythmRom(window.location.origin));

export default vgmEngineView;
