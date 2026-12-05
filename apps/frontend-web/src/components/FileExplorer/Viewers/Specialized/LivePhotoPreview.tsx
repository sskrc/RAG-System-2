import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useFileUrls } from '../Common/ShareContext';
import { useFileBytes } from './imageExtra/useFileBytes';
import { splitLivp, splitMotionPhoto } from './stereo/live';
import styles from './LivePhotoPreview.module.css';

// Live Photo (.livp) and Motion Photo (.mvimg): the still and its short video,
// one at a time.

interface LivePhotoPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

type View = 'still' | 'video';

const MAX_BYTES = 128 * 1024 * 1024;

const LivePhotoPreview: React.FC<LivePhotoPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const state = useFileBytes(urls.contentUrl(fileUuid), MAX_BYTES);
    const [view, setView] = useState<View>('still');
    const [stillBroken, setStillBroken] = useState(false);
    const parsed = useMemo(() => {
        if (state.status !== 'ready') return null;
        try {
            return { live: filename.toLowerCase().endsWith('.livp') ? splitLivp(state.bytes) : splitMotionPhoto(state.bytes) };
        } catch (e) {
            return { error: e instanceof Error ? e.message : String(e) };
        }
    }, [state, filename]);
    const live = parsed && 'live' in parsed ? parsed.live : null;
    const [urlsOf, setUrlsOf] = useState<{ still: string; video: string | null } | null>(null);

    useEffect(() => {
        if (!live) return;
        let alive = true;
        let still = '';
        let video: string | null = null;
        void Promise.resolve().then(() => {
            if (!alive) return;
            still = live.still.bytes.length ? URL.createObjectURL(new Blob([live.still.bytes as BlobPart], { type: live.still.mime })) : '';
            video = live.video ? URL.createObjectURL(new Blob([live.video.bytes as BlobPart], { type: live.video.mime })) : null;
            setUrlsOf({ still, video });
        });
        return () => {
            alive = false;
            if (still) URL.revokeObjectURL(still);
            if (video) URL.revokeObjectURL(video);
        };
    }, [live]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{state.message}</StatusPane>;
    if (!parsed) return null;
    if ('error' in parsed) return <StatusPane tone="error">{t('preview.imageExtra.live.unreadable', { reason: parsed.error })}</StatusPane>;
    if (!live || !urlsOf) return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;

    const hasStill = Boolean(urlsOf.still) && !stillBroken;
    const showing: View = view === 'video' && urlsOf.video ? 'video' : hasStill || !urlsOf.video ? 'still' : 'video';
    return (
        <div className="vw-shell">
            <div className={`vw-bar ${styles.header}`}>
                <ViewModeTabs
                    active={showing}
                    onChange={setView}
                    items={[
                        { key: 'still', label: t('preview.imageExtra.live.still') },
                        { key: 'video', label: t('preview.imageExtra.live.video') },
                    ]}
                />
                {!urlsOf.video && <span className="vw-bar-note">{t('preview.imageExtra.live.noVideo')}</span>}
            </div>
            <div className="vw-stage">
                {showing === 'video' && urlsOf.video ? (
                    <video className={styles.media} src={urlsOf.video} controls loop playsInline autoPlay muted />
                ) : hasStill ? (
                    <img className={styles.media} src={urlsOf.still} alt={filename} onError={() => setStillBroken(true)} />
                ) : (
                    <p className="vw-note">{t(live.stillIsHeic ? 'preview.imageExtra.live.heic' : 'preview.imageExtra.live.stillBroken')}</p>
                )}
            </div>
        </div>
    );
};

export default LivePhotoPreview;
