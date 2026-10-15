// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPhotoEventBatch, PhotoEventHub, PhotoEventsContext, usePhotoEvents, type PhotoEventBatch } from '../photoEvents';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const batch = (): PhotoEventBatch => createPhotoEventBatch([{ type: 'similarity_changed', reason: 'x' }], async () => null);

let host: HTMLElement;
let root: Root;

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

describe('usePhotoEvents', () => {
    it('subscribes a part drawn inside the view through the context', () => {
        const hub = new PhotoEventHub();
        const seen: string[] = [];
        const Part = () => {
            usePhotoEvents(() => seen.push('part'));
            return null;
        };
        act(() => root.render(<PhotoEventsContext.Provider value={hub}><Part /></PhotoEventsContext.Provider>));
        act(() => hub.publish(batch()));
        expect(seen).toEqual(['part']);
    });

    it('subscribes the view that renders the context to its own stream', () => {
        // The view is above its own provider: the context there is empty.
        const hub = new PhotoEventHub();
        const seen: string[] = [];
        const View = () => {
            usePhotoEvents(() => seen.push('view'), hub);
            return <PhotoEventsContext.Provider value={hub}>{null}</PhotoEventsContext.Provider>;
        };
        act(() => root.render(<View />));
        act(() => hub.publish(batch()));
        expect(seen).toEqual(['view']);
    });

    it('stops receiving when unmounted', () => {
        const hub = new PhotoEventHub();
        const seen: string[] = [];
        const Part = () => {
            usePhotoEvents(() => seen.push('part'), hub);
            return null;
        };
        act(() => root.render(<Part />));
        act(() => root.render(null));
        act(() => hub.publish(batch()));
        expect(seen).toEqual([]);
    });
});
