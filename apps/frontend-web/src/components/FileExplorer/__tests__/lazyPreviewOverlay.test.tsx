// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import LazyPreviewOverlay from '../LazyPreviewOverlay';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../FullPreviewOverlay', () => ({
    default: ({ file }: { file: { name: string } }) => <p>{file.name}</p>,
}));

it('draws the preview once its code is in, with the page around it kept', async () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    const props = { file: { name: 'a.png' } } as ComponentProps<typeof LazyPreviewOverlay>;
    act(() => root.render(<main>page<LazyPreviewOverlay {...props} /></main>));
    expect(container.textContent).toBe('page');
    await act(() => vi.dynamicImportSettled());
    expect(container.textContent).toBe('pagea.png');
    act(() => root.unmount());
});
