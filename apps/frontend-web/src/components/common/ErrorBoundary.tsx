import React from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, RotateCcw } from 'lucide-react';

/**
 * Generic error boundary.
 *
 * The viewers parse arbitrary user-supplied binaries (PSD, DICOM, STEP, GDS,
 * v86 images...) in the browser. Without a boundary a single throw from any of
 * them unmounts the whole React tree and the app goes white. The same happens
 * when a `React.lazy` chunk 404s because a deploy replaced the bundle
 * mid-session — that case gets a reload button instead of a retry.
 */

const isChunkLoadError = (error: unknown) => {
    if (!error) return false;
    const err = error as { name?: string; message?: string };
    const message = err.message || '';
    return (
        err.name === 'ChunkLoadError' ||
        /Loading chunk .* failed/i.test(message) ||
        /Failed to fetch dynamically imported module/i.test(message) ||
        /error loading dynamically imported module/i.test(message) ||
        /Importing a module script failed/i.test(message)
    );
};

interface FallbackProps {
    error: Error | null;
    /** Remount the children (useful for transient failures). */
    onRetry: () => void;
    /** True when the failure looks like a stale bundle rather than bad data. */
    staleBundle: boolean;
    compact?: boolean;
    title?: string;
}

const DefaultFallback: React.FC<FallbackProps> = ({ error, onRetry, staleBundle, compact, title }) => {
    const { t } = useTranslation();
    const [detailsOpen, setDetailsOpen] = React.useState(false);

    const heading = title
        ?? (staleBundle
            ? t('errors.boundary.staleBundleTitle')
            : t('errors.boundary.title'));
    const body = staleBundle
        ? t('errors.boundary.staleBundleBody')
        : t('errors.boundary.body');

    return (
        <div
            role="alert"
            className="status-pane status-pane--stacked status-pane--padded" style={{ minHeight: compact ? '120px' : '240px' }}
        >
            <AlertTriangle size={compact ? 28 : 40} color="var(--warning)" />
            <div style={{ color: 'var(--text-primary)', fontWeight: 'var(--weight-semibold)' }}>{heading}</div>
            <div style={{ fontSize: 'var(--text-3)', maxWidth: '440px', lineHeight: 'var(--leading-normal)' }}>{body}</div>
            <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap', justifyContent: 'center' }}>
                {staleBundle ? (
                    <button
                        className="glass"
                        onClick={() => window.location.reload()}
                        style={{ padding: 'var(--space-4) var(--space-5)', borderRadius: 'var(--radius-2)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}
                    >
                        <RotateCcw size={14} />
                        {t('errors.boundary.reload')}
                    </button>
                ) : (
                    <button
                        className="glass"
                        onClick={onRetry}
                        style={{ padding: 'var(--space-4) var(--space-5)', borderRadius: 'var(--radius-2)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}
                    >
                        <RotateCcw size={14} />
                        {t('errors.boundary.retry')}
                    </button>
                )}
                {error?.message && (
                    <button
                        className="glass"
                        onClick={() => setDetailsOpen((v) => !v)}
                        style={{ padding: 'var(--space-4) var(--space-5)', borderRadius: 'var(--radius-2)', cursor: 'pointer' }}
                    >
                        {detailsOpen ? t('errors.boundary.hideDetails') : t('errors.boundary.showDetails')}
                    </button>
                )}
            </div>
            {detailsOpen && error?.message && (
                <pre
                    style={{
                        maxWidth: '100%',
                        maxHeight: '180px',
                        overflow: 'auto',
                        textAlign: 'left',
                        fontSize: 'var(--text-2)',
                        padding: 'var(--space-4)',
                        borderRadius: 'var(--radius-2)',
                        /* A sunken well, not --code-bg: this pane is app
                           chrome, and --code-bg is the ground the code
                           viewers paint their own syntax palette on. */
                        background: 'var(--bar-sunken)',
                        border: '1px solid var(--border-color)'
                    }}
                >
                    {error.message}
                </pre>
            )}
        </div>
    );
};

interface ErrorBoundaryProps {
    children: React.ReactNode;
    /**
     * Remount the subtree when this value changes. Pass the file id/uuid so
     * opening a different file clears a previous file's crash.
     */
    resetKey?: React.Key | null;
    /** Label used in the console log to identify where the crash happened. */
    label?: string;
    fallback?: React.ReactNode | ((props: FallbackProps) => React.ReactNode);
    compact?: boolean;
    title?: string;
    onError?: (error: Error, info: React.ErrorInfo) => void;
}

interface ErrorBoundaryState {
    error: Error | null;
    /** Bumped on retry to force a fresh mount of the children. */
    generation: number;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
    state: ErrorBoundaryState = { error: null, generation: 0 };

    static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
        return { error };
    }

    componentDidCatch(error: Error, info: React.ErrorInfo) {
        console.error(`[ErrorBoundary${this.props.label ? `:${this.props.label}` : ''}]`, error, info.componentStack);
        this.props.onError?.(error, info);
    }

    componentDidUpdate(prevProps: ErrorBoundaryProps) {
        if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
            this.setState({ error: null });
        }
    }

    private handleRetry = () => {
        this.setState((s) => ({ error: null, generation: s.generation + 1 }));
    };

    render() {
        const { error, generation } = this.state;
        if (error) {
            const fallbackProps: FallbackProps = {
                error,
                onRetry: this.handleRetry,
                staleBundle: isChunkLoadError(error),
                compact: this.props.compact,
                title: this.props.title,
            };
            if (typeof this.props.fallback === 'function') {
                return <>{(this.props.fallback as (p: FallbackProps) => React.ReactNode)(fallbackProps)}</>;
            }
            if (this.props.fallback !== undefined) return <>{this.props.fallback}</>;
            return <DefaultFallback {...fallbackProps} />;
        }
        return <React.Fragment key={generation}>{this.props.children}</React.Fragment>;
    }
}

export default ErrorBoundary;
