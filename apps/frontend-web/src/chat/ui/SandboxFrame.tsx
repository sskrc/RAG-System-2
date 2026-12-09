import React, { useEffectEvent, useLayoutEffect, useMemo, useRef } from 'react';
import { SANDBOX_ATTRIBUTE, SANDBOX_DOCUMENT_MAX_CHARS, documentKey, isReadyFrom, pageErrorFrom, type PageError } from './sandboxMessage';

/**
 * A sandboxed frame showing a document that runs its own inline scripts (a simulation the model wrote).
 *
 * Not `srcDoc`: a srcdoc document inherits the app's content-security policy, which allows no inline script. The frame
 * loads a page the app serves (`src`: the package's `assets/simulation-host.html`, `ChatHost.simulationPage`), with a
 * policy of its own, and is posted the document once the page says it is ready. That page takes one document, so a
 * different document gets a fresh frame (`key`).
 *
 * **The frame is an opaque origin and nothing else.** Its `sandbox` is `allow-scripts` and nothing is added (no
 * `allow-same-origin`, no `allow-popups`, no `allow-top-navigation`, no `allow-forms`): the document is the model's, and
 * it must reach neither the app's origin (its cookies, its storage, its DOM) nor the page that holds the frame. So the
 * `sandbox` is not a prop. And the one message this takes is the page's "ready", from this frame's own window (`event.source`),
 * from an opaque origin (`event.origin` is the string `"null"`: a sandbox without `allow-same-origin`), saying nothing but its
 * `type`; the document goes back to that window and to no other, with `'*'` as the target, the only one that reaches an opaque origin.
 */

interface SandboxFrameProps {
    html: string;
    title: string;
    /** The page that becomes the document: the app's, from `ChatHost.simulationPage`. */
    src: string;
    className?: string;
    /** The page's errors, as it tells them (`simulation:error`): words to show. */
    onPageError?: (error: PageError) => void;
}

const SandboxFrame: React.FC<SandboxFrameProps> = ({ html, title, src, className, onPageError }) => {
    const frameRef = useRef<HTMLIFrameElement>(null);
    const key = useMemo(() => documentKey(html), [html]);
    const tellError = useEffectEvent((error: PageError) => onPageError?.(error));

    // A layout effect, so the listener is in place before the frame can load and say it is ready: a message is its own task, and this
    // runs in the commit's.
    useLayoutEffect(() => {
        // The first "ready" is the page's own, and it is answered once: the frame is made again for another document, so once is
        // all it needs. The page that runs in the frame (the model's) can say "ready" as often as it likes, and every answer is a
        // post of the whole document (up to 200 KB) to it: answered each time, a page that says it in a loop holds this window's thread.
        let answered = false;
        const onMessage = (event: MessageEvent) => {
            const frame = frameRef.current?.contentWindow;
            const error = pageErrorFrom(event, frame);
            if (error) {
                tellError(error);
                return;
            }
            if (answered || !frame || !isReadyFrom(event, frame)) return;
            answered = true;
            // The frame takes nothing longer (it would stay blank): say why, as the page's own errors are said.
            if (html.length > SANDBOX_DOCUMENT_MAX_CHARS) {
                tellError({ kind: 'error', message: `The page is too large to run (${html.length} characters; at most ${SANDBOX_DOCUMENT_MAX_CHARS}).` });
                return;
            }
            frame.postMessage({ type: 'preview-frame:load', html }, '*');
        };
        window.addEventListener('message', onMessage);
        return () => window.removeEventListener('message', onMessage);
    }, [html]);

    return <iframe key={`${src}|${key}`} ref={frameRef} title={title} sandbox={SANDBOX_ATTRIBUTE} src={src} className={className} />;
};

export default SandboxFrame;
