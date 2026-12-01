import { useEffect } from 'react';
import { staticDesignDocument } from '../components/Design/designSanitize';
import { pageSizeOf, type PaperSize } from '../components/Design/designPaper';
import { apiFetch } from '../lib/api';

/**
 * The page the chat's design tools make the copy of a design in, in the
 * user's browser on the server (design-capture-for-model-2026-12-01.md): the
 * copy the design area draws (`staticDesignDocument`: without its scripts,
 * cleaned), made by the screen's own code so that the picture the model is
 * shown is what the user sees. The server draws the copy afterwards, with
 * the network shut (`ai_chat::design::view`).
 *
 * What it is given, in the address: `page`, where the design is read (the
 * conversation's pictures it names are in it already, as the design area
 * puts them in). It holds the copy in `window.designViewCopy`, and in
 * `window.designViewPaper` the paper the design area lays it out at (its
 * `@page { size }`, `pageSizeOf`; null for a screen's width), and says on the
 * body (`data-design-copy`) when it is `ready`, or `failed` with the reason in
 * `data-design-copy-error`.
 */
type DesignViewWindow = Window & { designViewCopy?: string; designViewPaper?: PaperSize | null };

const say = (state: 'ready' | 'failed', error = '') => {
    document.body.setAttribute('data-design-copy', state);
    if (error) document.body.setAttribute('data-design-copy-error', error.slice(0, 300));
};

const DesignView = () => {
    useEffect(() => {
        const page = new URLSearchParams(window.location.search).get('page');
        if (!page) {
            say('failed', 'no page');
            return;
        }
        let cancelled = false;
        void (async () => {
            try {
                const response = await apiFetch(page, { cache: 'no-store' });
                const html = await response.text();
                const copy = staticDesignDocument(html);
                if (cancelled) return;
                (window as DesignViewWindow).designViewCopy = copy;
                (window as DesignViewWindow).designViewPaper = pageSizeOf(html);
                say('ready');
            } catch (error) {
                if (!cancelled) say('failed', error instanceof Error ? error.message : String(error));
            }
        })();
        return () => {
            cancelled = true;
        };
    }, []);
    return null;
};

export default DesignView;
