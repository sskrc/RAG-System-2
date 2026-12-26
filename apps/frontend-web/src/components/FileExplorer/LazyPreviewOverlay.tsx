import React from 'react';
import { usePart } from '../../utils/lazyPart';
import { previewPart as FullPreviewOverlay } from './previewPart';

/**
 * The file viewer, its code and its words read when a file is first opened: the one way in for every page that opens
 * files. It comes with the viewers' table and what tells one format from another, which a page is not made to read
 * before that (project-review-fixes-2026-12-26.md). `lazyPreview.test.ts` keeps the pages from importing it outright,
 * and `viewerWords.test.ts` from reaching it without its words.
 */
const LazyPreviewOverlay: React.FC<React.ComponentProps<typeof FullPreviewOverlay> & { loading?: React.ReactNode }> = ({ loading = null, ...props }) => (
    usePart(FullPreviewOverlay) ? (
        <React.Suspense fallback={loading}>
            <FullPreviewOverlay {...props} />
        </React.Suspense>
    ) : loading
);

export default LazyPreviewOverlay;
