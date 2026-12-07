import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BarChart3 } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { replaceWithSvgMarkup, sanitizeSvgMarkup } from '../../../../utils/svgSanitize';
import ViewModeTabs from '../Common/ViewModeTabs';
import { useFileUrls } from '../Common/ShareContext';
import { FileTooLargeError, loadWholeFile } from './dataEngine/loadWholeFile';
import { DataEngineError } from './dataEngine/tableSource';
import type { VegaResult } from './dataEngine/vegaRender';
import styles from './VegaPreview.module.css';

// Vega and Vega-Lite charts. The spec is read, compiled (Vega-Lite to Vega) and run with vega-interpreter, so
// nothing is built from a string; the chart comes out as SVG, which is sanitized before it goes in the page.
// Data the spec points at by URL is not fetched (dataEngine/vegaRender.ts).

interface VegaPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

const MAX_SPEC_BYTES = 8 * 1024 * 1024;

type Tab = 'chart' | 'spec';
type Loaded = { key: string; text: string; result: VegaResult | null; error: { code: string; detail?: string } | null };

const VegaPreview: React.FC<VegaPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const contentUrl = urls.contentUrl(fileUuid);
    const key = `${contentUrl}|${filename}`;
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [tab, setTab] = useState<Tab>('chart');
    const holder = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const controller = new AbortController();
        (async () => {
            let text = '';
            try {
                const bytes = await loadWholeFile(contentUrl, MAX_SPEC_BYTES, controller.signal);
                text = new TextDecoder('utf-8').decode(bytes);
                const { renderVegaSpec } = await import('./dataEngine/vegaRender');
                const result = await renderVegaSpec(text, filename);
                if (!controller.signal.aborted) setLoaded({ key, text, result, error: null });
            } catch (e) {
                if (controller.signal.aborted) return;
                const error = e instanceof FileTooLargeError ? { code: 'tooLarge' }
                    : e instanceof DataEngineError ? { code: e.code }
                        : { code: 'renderFailed', detail: e instanceof Error ? e.message : String(e) };
                setLoaded({ key, text, result: null, error });
            }
        })();
        return () => controller.abort();
    }, [contentUrl, filename, key]);

    const current = loaded?.key === key ? loaded : null;
    const markup = current?.result?.markup;
    useEffect(() => {
        const target = holder.current;
        if (!target || tab !== 'chart' || !markup) return;
        replaceWithSvgMarkup(target, sanitizeSvgMarkup(markup));
    }, [markup, tab]);

    if (!current) return <StatusPane tone="loading">{t('preview.dataEngine.reading')}</StatusPane>;
    if (current.error && current.text === '') {
        return <StatusPane tone="error">{t(`preview.dataEngine.errors.${current.error.code}`, { mb: MAX_SPEC_BYTES / 1048576, defaultValue: t('preview.dataEngine.errors.generic') })}</StatusPane>;
    }

    let pretty = current.text;
    try { pretty = JSON.stringify(JSON.parse(current.text), null, 2); } catch { /* shown as written */ }

    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <BarChart3 size={16} />
                <span className="vw-bar-title">{filename}</span>
                {current.result && <span className="vw-bar-note">{t(`preview.dataEngine.dialect.${current.result.dialect === 'vega' ? 'vega' : 'vegaLite'}`)}</span>}
                <div className="vw-bar-actions">
                    <ViewModeTabs
                        active={tab}
                        items={[{ key: 'chart', label: t('preview.dataEngine.tabChart') }, { key: 'spec', label: t('preview.dataEngine.tabSpec') }]}
                        onChange={setTab}
                    />
                </div>
            </div>
            {current.result && current.result.blockedUrls.length > 0 && (
                <div className="vw-notice-bar"><span>{t('preview.dataEngine.blockedUrls', { urls: current.result.blockedUrls.join(', ') })}</span></div>
            )}
            {tab === 'spec' ? (
                <pre className="vw-scroll vw-code">{pretty}</pre>
            ) : current.error ? (
                <StatusPane tone="error">
                    {t(`preview.dataEngine.errors.${current.error.code}`, { defaultValue: t('preview.dataEngine.errors.renderFailed') })}
                    {current.error.detail ? ` (${current.error.detail})` : ''}
                </StatusPane>
            ) : (
                <div className={`vw-scroll ${styles.stage}`}>
                    <div ref={holder} className={styles.paper} data-theme="light" />
                </div>
            )}
        </div>
    );
};

export default VegaPreview;
