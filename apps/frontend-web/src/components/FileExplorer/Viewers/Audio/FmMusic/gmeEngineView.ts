/* The GME view with the real environment: the Worker Vite builds and the engine under /libs/fm-audio/ (the PMD one is pmdEngineView.ts).
   The registry row imports this; a test builds its own with `createGmeView`. */

import { createGmeEnvironment } from './gmeRuntime';
import { createGmeView } from './gmeView';

const gmeEngineView = createGmeView(createGmeEnvironment);

export default gmeEngineView;
