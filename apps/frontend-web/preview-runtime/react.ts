// `export * from 'react'` expands to nothing: React ships CommonJS, and the
// bundler cannot enumerate a CJS namespace statically. Named re-exports do
// work (the interop synthesizes them), so they are listed out here.
//
// `preview-runtime/__tests__/reactEntry.test.ts` fails if React gains or drops
// a public export, so this list cannot silently fall behind an upgrade.
import React from 'react';

export {
    Activity,
    Children,
    Component,
    Fragment,
    Profiler,
    PureComponent,
    StrictMode,
    Suspense,
    act,
    cache,
    cacheSignal,
    captureOwnerStack,
    cloneElement,
    createContext,
    createElement,
    createRef,
    forwardRef,
    isValidElement,
    lazy,
    memo,
    startTransition,
    unstable_useCacheRefresh,
    use,
    useActionState,
    useCallback,
    useContext,
    useDebugValue,
    useDeferredValue,
    useEffect,
    useEffectEvent,
    useId,
    useImperativeHandle,
    useInsertionEffect,
    useLayoutEffect,
    useMemo,
    useOptimistic,
    useReducer,
    useRef,
    useState,
    useSyncExternalStore,
    useTransition,
    version,
} from 'react';

export default React;
