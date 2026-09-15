import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Loader2 } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { centerMessageStyle, headerBarStyle, TEXT_DIM, TEXT_MAIN } from '../Common/previewPanelStyles';
import { looksLikeXschem } from './ic/xschemParser';
import { looksBinary, looksLikeEagle, looksLikeEagleBin, sniffKicad } from './ic/ecadSniff';
import { apiFetch } from '../../../../lib/api';

// Both viewers paint on near-black; repeated here rather than imported so the
// dispatcher does not drag a renderer into its own chunk before it knows which
// one the file needs.
const SHELL_BG = '#0b0e13';

// `.sch`, `.sym`, `.lib`, `.net` and `.brd` are claimed by several EDA tools at
// once — xschem, KiCad (both the legacy EESchema text format and the
// S-expression one), EAGLE, and plenty of unrelated formats. The extension
// cannot decide, so this dispatcher fetches the bytes once, looks at what is
// actually inside, and hands the text to the right viewer. Anything
// unrecognised is shown as plain text rather than rendered wrong.

const XschemPreview = React.lazy(() => import('./XschemPreview'));
const EcadPreview = React.lazy(() => import('./EcadPreview'));

interface EdaSchematicPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    shareParentUuid?: string;
    parentIno?: number;
    compact?: boolean;
}

type Verdict =
    | { tool: 'ecad' | 'xschem'; text: string }
    | { tool: 'ecad-bin'; bytes: Uint8Array }
    | { tool: 'raw'; text: string; binary: boolean };

const EdaSchematicPreview: React.FC<EdaSchematicPreviewProps> = (props) => {
    const { fileUuid, filename, shareToken } = props;
    const { t } = useTranslation();
    // Keyed by the file so switching files reads as "not decided yet" without an
    // extra reset render: a result only counts once its key matches the request.
    const key = `${fileUuid}\u0000${filename}`;
    const [result, setResult] = useState<{ key: string; verdict?: Verdict; error?: string } | null>(null);
    const cancelledRef = useRef(false);

    useEffect(() => {
        cancelledRef.current = false;
        (async () => {
            try {
                const res = await apiFetch(buildContentUrl(fileUuid, shareToken));
                const bytes = new Uint8Array(await res.arrayBuffer());
                if (cancelledRef.current) return;
                // EAGLE up to version 5 wrote a binary file, so that is settled
                // on the raw bytes before anything tries to read them as text.
                if (looksLikeEagleBin(bytes)) {
                    setResult({ key, verdict: { tool: 'ecad-bin', bytes } });
                    return;
                }
                const text = new TextDecoder().decode(bytes);
                // KiCad and EAGLE XML are checked next: their signatures are
                // exact strings, while the xschem test is a looser line match.
                const verdict: Verdict = (sniffKicad(filename, text) || looksLikeEagle(text))
                    ? { tool: 'ecad', text }
                    : looksLikeXschem(text)
                        ? { tool: 'xschem', text }
                        : { tool: 'raw', text: text.slice(0, 20000), binary: looksBinary(text) };
                setResult({ key, verdict });
            } catch (e) {
                if (cancelledRef.current) return;
                setResult({ key, error: e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => { cancelledRef.current = true; };
    }, [key, fileUuid, filename, shareToken]);

    const current = result?.key === key ? result : null;
    const verdict = current?.verdict ?? null;
    const error = current?.error ?? null;

    const shell = (children: React.ReactNode) => (
        <div style={{ width: '100%', height: '100%', position: 'relative', background: SHELL_BG, color: TEXT_MAIN }}>
            {children}
        </div>
    );

    if (error) {
        return shell(
            <div style={{ ...centerMessageStyle, color: '#fca5a5' }}>
                <AlertCircle size={32} color="#ef4444" />
                <span>{error}</span>
            </div>
        );
    }

    if (!verdict) {
        return shell(
            <div style={{ ...centerMessageStyle, color: 'rgba(255,255,255,0.7)' }}>
                <Loader2 size={28} color="#4fc3f7" className="animate-spin" />
                <span>{t('preview.loadingPreview')}</span>
            </div>
        );
    }

    if (verdict.tool === 'raw') {
        return (
            <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: SHELL_BG, color: TEXT_MAIN }}>
                <div style={{ ...headerBarStyle, color: '#ffb74d' }}>
                    <AlertCircle size={15} /> {verdict.binary ? t('preview.kicad.notEdaBinary') : t('preview.kicad.notEda')}
                </div>
                {!verdict.binary && (
                    <pre style={{
                        flex: 1, margin: 0, padding: 'var(--space-5) var(--space-6)', overflow: 'auto',
                        fontFamily: 'var(--font-mono)', fontSize: 'var(--text-2)', lineHeight: 'var(--leading-normal)', color: TEXT_DIM, whiteSpace: 'pre',
                    }}>{verdict.text}</pre>
                )}
            </div>
        );
    }

    const fallback = shell(
        <div style={{ ...centerMessageStyle, color: 'rgba(255,255,255,0.7)' }}>
            <Loader2 size={28} color="#4fc3f7" className="animate-spin" />
            <span>{t('preview.loadingPreview')}</span>
        </div>
    );

    return (
        <React.Suspense fallback={fallback}>
            {verdict.tool === 'ecad-bin'
                ? <EcadPreview {...props} initialBytes={verdict.bytes} />
                : verdict.tool === 'ecad'
                    ? <EcadPreview {...props} initialText={verdict.text} />
                    : <XschemPreview {...props} initialText={verdict.text} />}
        </React.Suspense>
    );
};

export default EdaSchematicPreview;
