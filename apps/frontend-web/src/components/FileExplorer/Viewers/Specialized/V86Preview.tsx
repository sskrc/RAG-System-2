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
        <div
            style={{
                width: '100%',
                height: '100%',
                position: 'relative',
                backgroundColor: '#000',
                display: 'flex',
                flexDirection: 'column',
            }}
        >
            <div
                style={{
                    padding: 'var(--space-4) var(--space-6)',
                    background: '#1a1a1f',
                    borderBottom: '1px solid rgba(255,255,255,0.05)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 'var(--space-5)',
                    flexWrap: 'wrap',
                    zIndex: 10,
                }}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)', minWidth: 0 }}>
                    <div
                        className="ui-text-ellipsis"
                        style={{
                            fontSize: 'var(--text-2)',
                            fontWeight: 'var(--weight-semibold)',
                            color: '#eee',
                            letterSpacing: '0.02em',
                        }}
                    >
                        {filename}
                    </div>
                    <div
                        style={{
                            fontSize: 'var(--text-1)',
                            color: 'rgba(255,255,255,0.3)',
                            textTransform: 'uppercase',
                            background: 'rgba(255,255,255,0.05)',
                            padding: 'var(--space-1) var(--space-3)',
                            borderRadius: 'var(--radius-1)',
                            flexShrink: 0,
                        }}
                    >
                        v86 • {imageType.toUpperCase()}
                    </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexShrink: 0 }}>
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
                                border: 'none',
                                cursor: 'pointer',
                            }}
                        >
                            {t('preview.v86.openDedicatedTab')}
                        </button>
                    )}
                    {inline && !isFloppy && (
                        <span style={{ fontSize: 'var(--text-2)', color: 'rgba(255,255,255,0.45)' }}>
                            {t('preview.v86.guestRamHint', { mb: inlineMemMb })}
                        </span>
                    )}
                </div>
            </div>

            {treatAsHeavyLayout && !inline ? (
                <div
                    style={{
                        flex: 1,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: 'var(--space-9) var(--space-8)',
                        gap: 'var(--space-7)',
                        textAlign: 'center',
                        color: '#ccc',
                        maxWidth: '520px',
                        margin: '0 auto',
                    }}
                >
                    <p style={{ fontSize: 'var(--text-3)', lineHeight: 'var(--leading-normal)', margin: 0 }}>
                        {t('preview.v86.dedicatedHint')}
                    </p>
                    <p style={{ fontSize: 'var(--text-2)', color: 'rgba(255,255,255,0.45)', margin: 0 }}>
                        {t('preview.v86.dedicatedRamHint', { max: 512 })}
                    </p>
                    <p style={{ fontSize: 'var(--text-2)', color: 'rgba(255,255,255,0.5)', margin: 0 }}>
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
                            border: 'none',
                            cursor: 'pointer',
                        }}
                    >
                        {t('preview.v86.openDedicatedTab')}
                    </button>
                    <button
                        type="button"
                        onClick={() => setInline(true)}
                        style={{
                            background: 'transparent',
                            border: 'none',
                            color: 'rgba(255,255,255,0.5)',
                            fontSize: 'var(--text-2)',
                            cursor: 'pointer',
                            textDecoration: 'underline',
                        }}
                    >
                        {t('preview.v86.tryInline')}
                    </button>
                </div>
            ) : (
                <div style={{ flex: 1, position: 'relative' }}>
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
