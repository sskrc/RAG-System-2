import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle } from 'lucide-react';
import StatusPane from '@rag-system/ui-kit/components/StatusPane';
import { PAPER } from '../Common/viewerPalette';
import { withOfflinePolicy } from '../../../../utils/offlineSrcDoc';

// AsciiDoc rendering via asciidoctor.js (@asciidoctor/core).

interface AsciidocPreviewProps {
    value: string;
}

type AsciidoctorProcessor = {
    convert(input: string, options: Record<string, unknown>): string;
};

let processorPromise: Promise<AsciidoctorProcessor> | null = null;

const getProcessor = (): Promise<AsciidoctorProcessor> => {
    if (!processorPromise) {
        processorPromise = import('@asciidoctor/core').then(module => {
            const factory = (module.default || module) as () => AsciidoctorProcessor;
            return factory();
        });
    }
    return processorPromise;
};

const AsciidocPreview: React.FC<AsciidocPreviewProps> = ({ value }) => {
    const { t } = useTranslation();
    const [html, setHtml] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;

        const timer = window.setTimeout(() => {
            void (async () => {
                try {
                    const processor = await getProcessor();
                    if (cancelled) return;
                    const converted = processor.convert(value, {
                        safe: 'secure',
                        attributes: { showtitle: true, icons: 'font' },
                    });
                    setHtml(String(converted));
                    setError(null);
                } catch (e) {
                    if (!cancelled) setError(e instanceof Error ? e.message : String(e));
                }
            })();
        }, 300);

        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [value]);

    if (error) {
        return (
            <StatusPane tone="error" icon={<AlertCircle size={28} />}>{t('preview.asciidoc.renderError')}: {error}</StatusPane>
        );
    }

    if (html === null) {
        return (
            <StatusPane tone="loading" />
        );
    }

    // AsciiDoc `safe: 'secure'` blocks the worst macros, but passthrough blocks
    // (`+++...+++`, `pass:[]`) can still emit raw HTML. Render inside a sandboxed
    // iframe WITHOUT `allow-scripts` so any smuggled markup cannot execute.
    //
    // That sandbox is also why the page below is written with PAPER's plain
    // strings rather than the theme tokens: `sandbox=""` gives the frame an
    // opaque origin, and a custom property declared out here does not resolve
    // inside it at all. PAPER holds the light theme's values token by token, so
    // this page and the `data-theme="light"` island on the frame element agree.
    //
    // Nothing in it is fetched from the network (SC-67): an `image::` with an
    // https URL used to load the moment the file was opened.
    const srcDoc = withOfflinePolicy(`<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;padding:clamp(16px,4vw,32px);background:${PAPER.bg};color:${PAPER.ink};line-height:1.6;font-family:system-ui,sans-serif;}.doc-body{max-width:800px;margin:0 auto;}img{max-width:100%;}table{border-collapse:collapse;}</style></head><body><div class="doc-body">${html}</div></body></html>`);

    // An AsciiDoc document is a white page with dark ink, so the frame is pinned
    // to the light theme instead of following the app's: it is the document's
    // own paper showing through before and around the rendered body, not a
    // surface belonging to the application.
    return (
        <iframe
            className="vw-paper-frame vw-paper-frame--fill"
            data-theme="light"
            title="asciidoc-preview"
            sandbox=""
            srcDoc={srcDoc}
        />
    );
};

export default AsciidocPreview;
