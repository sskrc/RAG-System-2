/* The SysEx voices' views with the real environments: the Workers Vite builds and the engine under /libs/fm-audio/ (the KSS ones are kssEngineView.ts).
   The registry rows import these; a test builds its own with `createSyxView`. */

import { createDx7Environment, createTx81zEnvironment } from './syxRuntime';
import { createSyxView } from './syxView';

export const dx7EngineView = createSyxView('dx7', createDx7Environment);
export const tx81zEngineView = createSyxView('tx81z', createTx81zEnvironment);
