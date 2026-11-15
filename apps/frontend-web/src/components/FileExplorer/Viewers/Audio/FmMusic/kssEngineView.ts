/* The KSS view with the real environment: the Worker Vite builds and the engine under /libs/fm-audio/ (the PMD one is pmdEngineView.ts).
   The registry rows import these; a test builds its own with `createKssView`. */

import { createKssMbmEnvironment, createKssEnvironment } from './kssRuntime';
import { createKssView } from './kssView';

export const kssEngineView = createKssView(createKssEnvironment);
export const kssMbmEngineView = createKssView(createKssMbmEnvironment, 'kss-mbm');
