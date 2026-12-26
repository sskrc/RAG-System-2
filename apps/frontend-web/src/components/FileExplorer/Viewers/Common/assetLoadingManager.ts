import { LoadingManager } from 'three';

/**
 * The manager a viewer hands its three.js loaders. Every reference the model
 * names (a texture, a glTF's `.bin`) goes through `resolve`, and what is still
 * being read stops when `signal` does: a closed preview does not go on
 * downloading the rest of the model.
 *
 * It is the viewer's own. A loader made without one shares
 * `DefaultLoadingManager`, where a URL modifier set for one model stays for
 * every loader of the page after it.
 */
export const assetLoadingManager = (signal: AbortSignal, resolve: (requested: string) => string): LoadingManager => {
    const manager = new LoadingManager();
    manager.setURLModifier((requested) => {
        // `abort()` stops what has started; a loader still working through its
        // list asks for the next reference after it.
        signal.throwIfAborted();
        return resolve(requested);
    });
    signal.addEventListener('abort', () => manager.abort(), { once: true });
    return manager;
};
