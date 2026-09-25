import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { buildContentUrl, buildNamedContentUrl } from '../Common/fileUrls';
import { EmulatorFrame } from '../Common/EmulatorFrame';
import StatusPane from '../../../common/StatusPane';
import { looksLikeGameBoyRom } from './sequence/gbSniff';
import { getRomSystem } from '../../../../utils/fileUtils';
import { apiFetch } from '../../../../lib/api';

// `.gb` is a GenBank flat file to a biologist and a Game Boy ROM to everyone
// else, and both are common. The extension cannot decide, so this fetches the
// bytes once and looks: a ROM goes to the emulator exactly as it did before
// the sequence viewer existed, text goes to the sequence viewer with the bytes
// already in hand.

const SequencePreview = React.lazy(() => import('./SequencePreview'));

interface GbDispatchPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

type Verdict = { kind: 'rom' } | { kind: 'sequence'; bytes: Uint8Array };

const GbDispatchPreview: React.FC<GbDispatchPreviewProps> = (props) => {
    const { fileUuid, filename, shareToken } = props;
    const { t } = useTranslation();
    // A result only counts once its key matches the request, so switching
    // files reads as "not decided yet" without a reset render.
    const key = `${fileUuid}\u0000${shareToken ?? ''}`;
    const [result, setResult] = useState<{ key: string; verdict?: Verdict; error?: string } | null>(null);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const res = await apiFetch(buildContentUrl(fileUuid, shareToken));
                const bytes = new Uint8Array(await res.arrayBuffer());
                if (cancelled) return;
                setResult({ key, verdict: looksLikeGameBoyRom(bytes) ? { kind: 'rom' } : { kind: 'sequence', bytes } });
            } catch (e) {
                if (cancelled) return;
                setResult({ key, error: e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => { cancelled = true; };
    }, [key, fileUuid, shareToken]);

    const current = result?.key === key ? result : null;
    if (current?.error) return <StatusPane tone="error">{current.error}</StatusPane>;
    const verdict = current?.verdict;
    if (!verdict) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;

    if (verdict.kind === 'rom') {
        return <EmulatorFrame romUrl={buildNamedContentUrl(fileUuid, filename, shareToken)} system={getRomSystem(filename)} />;
    }
    return (
        <React.Suspense fallback={<StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>}>
            <SequencePreview {...props} initialBytes={verdict.bytes} />
        </React.Suspense>
    );
};

export default GbDispatchPreview;
