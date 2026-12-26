import React from 'react';

const FullPreviewOverlay = React.lazy(() => import('./FullPreviewOverlay'));

/**
 * `FullPreviewOverlay` for a page that opens a file only now and then (the photos, the chat): it comes with the
 * viewers' table and what tells one format from another, which a page is not made to read before a file is opened
 * (project-review-fixes-2026-12-26.md). `lazyPreview.test.ts` keeps those pages from importing it outright.
 */
const LazyPreviewOverlay: React.FC<React.ComponentProps<typeof FullPreviewOverlay>> = (props) => (
    <React.Suspense fallback={null}>
        <FullPreviewOverlay {...props} />
    </React.Suspense>
);

export default LazyPreviewOverlay;
