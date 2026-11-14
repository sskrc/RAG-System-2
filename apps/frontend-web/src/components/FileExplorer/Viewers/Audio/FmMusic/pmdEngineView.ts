/* The PMD view with the real environment: the Worker Vite builds and the engine under /libs/fm-audio/.
   The registry row (F2d) imports this; a test builds its own with `createPmdView`.

   A default export, as the registry's other pieces are (nothing else names it until that row exists). */

import { createFmEnvironment } from './fmRuntime';
import { shippedRhythmRom } from './rhythmRom';
import { createPmdView } from './pmdView';

const pmdEngineView = createPmdView(createFmEnvironment, () => shippedRhythmRom(window.location.origin));

export default pmdEngineView;
