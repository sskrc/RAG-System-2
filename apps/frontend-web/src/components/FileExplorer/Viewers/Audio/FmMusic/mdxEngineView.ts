/* The MDX view with the real environment: the Worker Vite builds and the engine under /libs/fm-audio/ (the PMD one is pmdEngineView.ts).
   The registry row imports this; a test builds its own with `createMdxView`. */

import { createMdxEnvironment } from './mdxRuntime';
import { createMdxView } from './mdxView';

const mdxEngineView = createMdxView(createMdxEnvironment);

export default mdxEngineView;
