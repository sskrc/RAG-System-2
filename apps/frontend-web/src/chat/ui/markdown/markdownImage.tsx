import React, { useContext } from 'react';
import { useTranslation } from 'react-i18next';
import ZoomableImage from '../ZoomableImage';
import { ImageSrcPolicyContext, InsideLinkContext } from './markdownContext';

/** Whether an address leaves the page for another document: `http:`, `https:` and `//host` (a browser reads it as one of the two). */
const isWebAddress = (href: string | undefined): boolean => href !== undefined && /^\s*(?:https?:|\/\/)/i.test(href);

/**
 * A link of the document: what is inside it that is a picture keeps the link instead of opening the lightbox.
 *
 * A link to the web opens in a tab of its own, and not from this page (`noopener noreferrer`: the page's address, which may hold
 * what the app keeps in it, is not sent, and the tab cannot reach back). The chat is in the page's own DOM and its links are the
 * page's links: one without a `target` would take over the app (an SPA's state is lost). What the document wrote for `target` and
 * `rel` is not read: a link to a place in the page or in the app (`#x`, `./x`) takes neither, and the other kinds (`mailto:`, `tel:`) need none.
 */
export const MarkdownLink: React.FC<React.ComponentProps<'a'> & { node?: unknown }> = ({ node, children, target, rel, ...props }) => {
    void node; // keep react-markdown's hast node off the DOM element
    void target;
    void rel;
    const web = isWebAddress(props.href);
    return (
        <a {...props} {...(web ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
            <InsideLinkContext.Provider value={true}>{children}</InsideLinkContext.Provider>
        </a>
    );
};

/**
 * A picture `allowImageSrc` refused, as a link to it: nothing is fetched until
 * the reader opens it. Inside a link it is only the text, since the link is
 * already there.
 */
const RefusedMarkdownImage: React.FC<{ src: string; alt?: string }> = ({ src, alt }) => {
    const { t } = useTranslation();
    const insideLink = useContext(InsideLinkContext);
    const title = t('chat.ui.markdown.externalImage', { url: src });
    if (insideLink) return <span title={title}>{alt || src}</span>;
    return (
        <a href={src} target="_blank" rel="noopener noreferrer" title={title}>
            {alt || src}
        </a>
    );
};

type MarkdownImageProps = React.ComponentProps<'img'> & { node?: unknown };

/**
 * A picture in the document: refused by `allowImageSrc` it becomes a link,
 * with `zoomableMedia` it opens in the lightbox. A picture with no address is drawn as the element it is
 * (it fetches nothing).
 */
const MarkdownImage: React.FC<MarkdownImageProps & { zoomable: boolean }> = ({ node, src, alt, zoomable, ...props }) => {
    void node;
    const insideLink = useContext(InsideLinkContext);
    const allowImageSrc = useContext(ImageSrcPolicyContext);
    if (typeof src === 'string' && src && (allowImageSrc === null || !allowImageSrc(src))) {
        return <RefusedMarkdownImage src={src} alt={alt} />;
    }
    if (!zoomable || insideLink || typeof src !== 'string' || !src) return <img src={src} alt={alt} {...props} />;
    return (
        <ZoomableImage
            src={src}
            alt={alt ?? ''}
            loading={props.loading === 'eager' ? 'eager' : 'lazy'}
            imageClassName={props.className}
            imageStyle={props.style}
        />
    );
};

export const ZoomableMarkdownImage: React.FC<MarkdownImageProps> = (props) => <MarkdownImage {...props} zoomable />;
export const PlainMarkdownImage: React.FC<MarkdownImageProps> = (props) => <MarkdownImage {...props} zoomable={false} />;
