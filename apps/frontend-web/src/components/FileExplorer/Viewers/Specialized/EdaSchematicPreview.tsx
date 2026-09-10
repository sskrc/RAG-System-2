import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Loader2 } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { centerMessageStyle, headerBarStyle, TEXT_DIM, TEXT_MAIN } from '../Common/previewPanelStyles';
import { looksLikeXschem } from './ic/xschemParser';
import { looksBinary, sniffKicad } from './ic/kicadSniff';

// Both viewers paint on near-black; repeated here rather than imported so the
// dispatcher does not drag the KiCad renderer into its own chunk when the file
// turns out to be xschem.
const SHELL_BG = '#0b0e13';

// `.sch`, `.sym` and `.lib` are claimed by several EDA tools at once — xschem,
// KiCad (both the legacy EESchema text format and the S-expression one), and
// plenty of unrelated formats. The extension cannot decide, so this dispatcher
// fetches the bytes once, looks at what is actually inside, and hands the text
// to the right viewer. Anything unrecognised is shown as plain text rather than
// rendered wrong.

const XschemPreview = React.lazy(() => import('./XschemPreview'));
const KiCadPreview = React.lazy(() => import('./KiCadPreview'));

interface EdaSchematicPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    shareParentUuid?: string;
    parentIno?: number;
    compact?: boolean;
}

type Verdict = { tool: 'kicad' | 'xschem'; text: string } | { tool: 'raw'; text: string; binary: boolean };

const EdaSchematicPreview: React.FC<EdaSchematicPreviewProps> = (props) => {
    const { fileUuid, filename, shareToken } = props;
    const { t } = useTranslation();
    const [verdict, setVerdict] = useState<Verdict | null>(null);
    const [error, setError] = useState<string | null>(null);
    const cancelledRef = useRef(false);

    useEffect(() => {
        cancelledRef.current = false;
        setVerdict(null);
        setError(null);
        (async () => {
            try {
                const res = await fetch(buildContentUrl(fileUuid, shareToken));
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const text = await res.text();
                if (cancelledRef.current) return;
                // KiCad is checked first: its signatures are exact strings, while the
                // xschem test is a looser line-shape match.
                if (sniffKicad(filename, text)) setVerdict({ tool: 'kicad', text });
                else if (looksLikeXschem(text)) setVerdict({ tool: 'xschem', text });
                else setVerdict({ tool: 'raw', text: text.slice(0, 20000), binary: looksBinary(text) });
            } catch (e) {
                if (cancelledRef.current) return;
                setError(e instanceof Error ? e.message : String(e));
            }
        })();
        return () => { cancelledRef.current = true; };
    }, [fileUuid, filename, shareToken]);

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
                        flex: 1, margin: 0, padding: '14px 16px', overflow: 'auto',
                        fontFamily: 'var(--font-mono)', fontSize: '12px', lineHeight: 1.6, color: TEXT_DIM, whiteSpace: 'pre',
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
            {verdict.tool === 'kicad'
                ? <KiCadPreview {...props} initialText={verdict.text} />
                : <XschemPreview {...props} initialText={verdict.text} />}
        </React.Suspense>
    );
};

export default EdaSchematicPreview;
