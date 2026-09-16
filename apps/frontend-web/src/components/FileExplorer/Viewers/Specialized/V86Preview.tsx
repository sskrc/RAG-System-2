import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { buildContentUrl } from '../Common/fileUrls';

interface V86PreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    fileSizeBytes?: number;
}

function buildV86SearchParams(
    fileUrl: string,
    imageType: string,
    opts: { memMb: number; isolated?: boolean; vgam?: number },
) {
    const p = new URLSearchParams();
    p.set('url', fileUrl);
    p.set('type', imageType);
    p.set('mem', String(opts.memMb));
    if (opts.isolated) p.set('isolated', '1');
    if (opts.vgam != null) p.set('vgam', String(opts.vgam));
    return p;
}

/** RAM for Win9x-class guests when the emulator page runs alone (isolated tab). */
function dedicatedGuestRamMb(imageType: string, fileSizeBytes?: number): number {
    const mb = (n: number) => Math.min(512, n);
    if (imageType === 'cdrom') {
        if (fileSizeBytes != null && fileSizeBytes >= 650 * 1024 * 1024) return mb(320);
        return mb(256);
    }
    if (fileSizeBytes != null && fileSizeBytes >= 400 * 1024 * 1024) return mb(448);
    if (fileSizeBytes != null && fileSizeBytes >= 200 * 1024 * 1024) return mb(384);
    return mb(256);
}

const HEAVY_DISK_BYTES = 48 * 1024 * 1024;

const V86Preview: React.FC<V86PreviewProps> = ({
    fileUuid,
    filename,
    shareToken,
    fileSizeBytes,
}) => {
    const { t } = useTranslation();

    const fileUrl = useMemo(
        () => window.location.origin + buildContentUrl(fileUuid, shareToken),
        [fileUuid, shareToken]
    );

    const ext = filename.split('.').pop()?.toLowerCase();

    let imageType = 'hda';
    if (ext === 'iso') {
        imageType = 'cdrom';
    } else if (ext === 'img') {
        if (fileSizeBytes && fileSizeBytes < 3 * 1024 * 1024) {
            imageType = 'fda';
        }
    }

    const isFloppy = imageType === 'fda';
    const sizeKnown = fileSizeBytes != null && fileSizeBytes > 0;
    const treatAsHeavyLayout =
        !isFloppy && (!sizeKnown || (fileSizeBytes as number) >= HEAVY_DISK_BYTES);

    const [inline, setInline] = useState(!treatAsHeavyLayout);

    const inlineMemMb = useMemo(() => {
        let m = 64;
        if (imageType === 'cdrom') m = 96;
        else if (fileSizeBytes && fileSizeBytes >= 120 * 1024 * 1024) m = 112;
        return Math.min(m, 128);
    }, [imageType, fileSizeBytes]);

    const standaloneMemMb = useMemo(
        () => dedicatedGuestRamMb(imageType, fileSizeBytes),
        [imageType, fileSizeBytes],
    );

    const inlineSrc = useMemo(() => {
        const q = buildV86SearchParams(fileUrl, imageType, { memMb: inlineMemMb }).toString();
        return `/v86.html?${q}`;
    }, [fileUrl, imageType, inlineMemMb]);

    const standaloneUrl = useMemo(() => {
        const q = buildV86SearchParams(fileUrl, imageType, {
            memMb: standaloneMemMb,
            isolated: true,
            vgam: 4,
        }).toString();
        return `${window.location.origin}/v86.html?${q}`;
    }, [fileUrl, imageType, standaloneMemMb]);

    const openDedicatedTab = useCallback(() => {
        window.open(standaloneUrl, '_blank', 'noopener,noreferrer');
    }, [standaloneUrl]);

    return (
        <div className="vw-shell">
            {/* The strip above the machine, not on it: nothing here is drawn
                over the guest's screen, so it is ordinary application chrome
                and follows the theme. `--wrap` because a VM is often opened in
                a narrow pane and the two buttons must not be squeezed to
                nothing; the z-index is what keeps it over the iframe. */}
            <div className="vw-bar vw-bar--wrap" style={{ zIndex: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)', minWidth: 0 }}>
                    <div
                        className="vw-bar-title"
                        style={{
                            fontWeight: 'var(--weight-semibold)',
                            letterSpacing: '0.02em',
                        }}
                    >
                        {filename}
                    </div>
                    {/* The format mark is the bar's dim caption. The pill it
                        used to wear is gone with the hand-written palette: at
                        `rgba(255,255,255,0.3)` on a `--border-hairline` fill it
                        was two washes deep and unreadable the moment either
                        one inverted. */}
                    <div className="vw-bar-note" style={{ textTransform: 'uppercase' }}>
                        v86 • {imageType.toUpperCase()}
                    </div>
                </div>
                <div className="vw-bar-actions">
                    {!isFloppy && (
                        <button
                            type="button"
                            onClick={openDedicatedTab}
                            className="ui-primary-action"
                            style={{
                                padding: 'var(--space-3) var(--space-5)',
                                fontSize: 'var(--text-2)',
                                fontWeight: 'var(--weight-semibold)',
                                borderRadius: 'var(--radius-2)',
                            }}
                        >
                            {t('preview.v86.openDedicatedTab')}
                        </button>
                    )}
                    {inline && !isFloppy && (
                        <span className="vw-bar-note">
                            {t('preview.v86.guestRamHint', { mb: inlineMemMb })}
                        </span>
                    )}
                </div>
            </div>

            {treatAsHeavyLayout && !inline ? (
                /* Nothing is running yet, so this stands in for the machine
                   rather than sitting on it: `.status-pane` is the app's
                   "nothing to show / here is why" panel, and its `--text-muted`
                   ink is the level the two RAM hints were already at. Only the
                   reading measure and the wider gap are still local. */
                <div
                    className="status-pane status-pane--stacked status-pane--padded"
                    style={{
                        flex: 1,
                        gap: 'var(--space-7)',
                        maxWidth: '520px',
                        margin: '0 auto',
                    }}
                >
                    <p style={{ fontSize: 'var(--text-3)', lineHeight: 'var(--leading-normal)', margin: 0, color: 'var(--text-primary)' }}>
                        {t('preview.v86.dedicatedHint')}
                    </p>
                    <p style={{ fontSize: 'var(--text-2)', margin: 0 }}>
                        {t('preview.v86.dedicatedRamHint', { max: 512 })}
                    </p>
                    <p style={{ fontSize: 'var(--text-2)', margin: 0 }}>
                        {t('preview.v86.guestRamHint', { mb: standaloneMemMb })}
                    </p>
                    <button
                        type="button"
                        onClick={openDedicatedTab}
                        className="ui-primary-action"
                        style={{
                            padding: 'var(--space-5) var(--space-8)',
                            fontSize: 'var(--text-3)',
                            fontWeight: 'var(--weight-semibold)',
                            borderRadius: 'var(--radius-2)',
                        }}
                    >
                        {t('preview.v86.openDedicatedTab')}
                    </button>
                    {/* `.ui-quiet-action` owns the colour and its hover; the
                        transparent fill and the missing border stay inline
                        because neither is something that class touches. */}
                    <button
                        type="button"
                        onClick={() => setInline(true)}
                        className="ui-quiet-action"
                        style={{
                            background: 'transparent',
                            border: 'none',
                            fontSize: 'var(--text-2)',
                            textDecoration: 'underline',
                        }}
                    >
                        {t('preview.v86.tryInline')}
                    </button>
                </div>
            ) : (
                /* The guest's screen IS the file's pixels - a DOS prompt, a
                   Win9x desktop - so it gets the media stage, whose near-black
                   ground is fixed in both themes. A boot screen is judged
                   against a constant, and the emulator page inside paints its
                   own surface anyway. */
                <div className="vw-stage">
                    <iframe
                        src={inlineSrc}
                        title={`Virtual Machine - ${filename}`}
                        style={{
                            width: '100%',
                            height: '100%',
                            border: 'none',
                        }}
                        sandbox="allow-scripts allow-same-origin allow-popups allow-downloads"
                        allow="autoplay; fullscreen"
                    />
                </div>
            )}

            <style>{`
                iframe:focus {
                    outline: none;
                }
            `}</style>
        </div>
    );
};

export default V86Preview;
