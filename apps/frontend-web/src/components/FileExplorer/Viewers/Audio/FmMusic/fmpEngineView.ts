/* The FMP view with the real environment: the Worker Vite builds and the engine under /libs/fm-audio/ (the PMD one is pmdEngineView.ts).
   The registry row imports this; a test builds its own with `createFmpView`. */

import { createFmpEnvironment } from './fmpRuntime';
import { createFmpView } from './fmpView';
import { shippedRhythmRom } from './rhythmRom';

const fmpEngineView = createFmpView(createFmpEnvironment, () => shippedRhythmRom(window.location.origin));

export default fmpEngineView;
