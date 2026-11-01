import React from 'react';
import GrowiMarkdownPreview from '@rag-system/ui-kit/markdown/GrowiMarkdownPreview';
import type { EditorPreviewProps } from './editorPreviews';
import styles from './PaperMarkdownPreview.module.css';

/**
 * A rendered markdown document, or a standalone mermaid / PlantUML source
 * drawn through the markdown pipeline's fence renderers. Either is a page we
 * lay out ourselves (PAPER): instead of a second hand-written light palette,
 * the wrapper pins the subtree to the light theme and the ordinary classes
 * resolve light inside it.
 *
 * `variant="light"` stays on the preview on purpose. The wrapper's attribute
 * already re-points every token in the subtree, but mermaid lays its diagrams
 * out in JS and reads the variant prop directly, because it cannot see a
 * `data-theme` attribute at all - dropping the prop would leave a dark diagram
 * on a white page.
 */
const PaperMarkdownPreview: React.FC<EditorPreviewProps & { diagram?: 'mermaid' | 'plantuml' }> = ({ value, resolveAssetUrl, diagram }) => (
    diagram ? (
        <div className={`vw-paper ${styles.diagramPage}`} data-theme="light">
            <div className={styles.diagramColumn}>
                <GrowiMarkdownPreview
                    content={'```' + diagram + '\n' + value.replace(/```/g, '') + '\n```'}
                    variant="light"
                />
            </div>
        </div>
    ) : (
        <div className={`vw-paper ${styles.markdownPage}`} data-theme="light">
            <div className={styles.markdownColumn}>
                <GrowiMarkdownPreview content={value} variant="light" resolveAssetUrl={resolveAssetUrl} />
            </div>
        </div>
    )
);

export default PaperMarkdownPreview;
