import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Loader2 } from 'lucide-react';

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
            <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', color: '#c00', background: '#fff', padding: '24px', textAlign: 'center' }}>
                <AlertCircle size={28} />
                <span>{t('preview.asciidoc.renderError', 'AsciiDoc のレンダリングに失敗しました')}: {error}</span>
            </div>
        );
    }

    if (html === null) {
        return (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#888', background: '#fff' }}>
                <Loader2 size={24} className="animate-spin" />
            </div>
        );
    }

    // AsciiDoc `safe: 'secure'` blocks the worst macros, but passthrough blocks
    // (`+++...+++`, `pass:[]`) can still emit raw HTML. Render inside a sandboxed
    // iframe WITHOUT `allow-scripts` so any smuggled markup cannot execute.
    const srcDoc = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;padding:clamp(16px,4vw,32px);background:#fff;color:#333;line-height:1.6;font-family:system-ui,sans-serif;}.doc-body{max-width:800px;margin:0 auto;}img{max-width:100%;}table{border-collapse:collapse;}</style></head><body><div class="doc-body">${html}</div></body></html>`;

    return (
        <iframe
            title="asciidoc-preview"
            sandbox=""
            srcDoc={srcDoc}
            style={{ width: '100%', height: '100%', border: 'none', background: '#fff' }}
        />
    );
};

export default AsciidocPreview;
