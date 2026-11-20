/* The Furnace view with the real environment: the Worker Vite builds and the engine under /libs/fm-audio/ (the PMD one is pmdEngineView.ts).
   The registry row imports this; a test builds its own with `createFurView`. */

import { createFurEnvironment } from './furRuntime';
import { createFurView } from './furView';

const furEngineView = createFurView(createFurEnvironment);

export default furEngineView;
