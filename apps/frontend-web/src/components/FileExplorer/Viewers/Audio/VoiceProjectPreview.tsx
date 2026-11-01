import React from 'react';
import { useTranslation } from 'react-i18next';
import SpeakButton from '../../../common/SpeakButton';
import StatusPane from '@rag-system/ui-kit/components/StatusPane';
import { useVoiceProject } from './useVoiceProject';
import styles from './VoiceProjectPreview.module.css';

// The sentences of a voice-synthesis project (A.I.VOICE, A.I.VOICE 2,
// VOICEVOX, AivisSpeech) and who says them. The project's own voice, tuning
// and accent are not reproduced: the sentences are read aloud by the app's
// speech engine (chat-features-2026-10-22.md F), a line at a time or all of
// them, through the app's one player. The formats are in `voiceProject/`;
// this is the table.

interface VoiceProjectPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const VoiceProjectPreview: React.FC<VoiceProjectPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const state = useVoiceProject(fileUuid, filename, shareToken);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'unsupported') return <StatusPane tone="error">{t('preview.voiceProject.unsupported')}</StatusPane>;
    if (state.status === 'error') {
        return <StatusPane tone="error">{t('preview.voiceProject.invalid', { reason: t(`preview.voiceProject.errors.${state.code}`) })}</StatusPane>;
    }

    const { project } = state;
    const showSpeaker = project.lines.some((line) => line.speaker);
    return (
        <div className={styles.root}>
            <div className={styles.header}>
                <span className={styles.app}>{t(`preview.voiceProject.apps.${project.app}`)}</span>
                <span className={styles.count}>{t('preview.voiceProject.lineCount', { count: project.lines.length })}</span>
                <SpeakButton owner={`${fileUuid}:all`} text={project.lines.map((line) => line.text).join('\n')} label={t('preview.voiceProject.readAll')} />
            </div>
            <p className={styles.note}>{t('preview.voiceProject.note')}</p>
            {project.truncated && <p className={styles.note}>{t('preview.voiceProject.truncated')}</p>}
            {project.lines.length === 0 ? (
                <StatusPane tone="info" filled={false}>{t('preview.voiceProject.empty')}</StatusPane>
            ) : (
                <div className={styles.scroll}>
                    <table className={styles.table}>
                        <thead>
                            <tr>
                                <th className={`${styles.headCell} ${styles.number}`} scope="col">{t('preview.voiceProject.number')}</th>
                                {showSpeaker && <th className={styles.headCell} scope="col">{t('preview.voiceProject.speaker')}</th>}
                                <th className={styles.headCell} scope="col">{t('preview.voiceProject.text')}</th>
                                <th className={`${styles.headCell} ${styles.speakCell}`} scope="col" aria-label={t('speech.read')} />
                            </tr>
                        </thead>
                        <tbody>
                            {project.lines.map((line, index) => (
                                <tr key={index}>
                                    <td className={`${styles.cell} ${styles.number}`}>{index + 1}</td>
                                    {showSpeaker && <td className={`${styles.cell} ${styles.speaker}`}>{line.speaker}</td>}
                                    <td className={`${styles.cell} ${styles.text}`}>{line.text}</td>
                                    <td className={`${styles.cell} ${styles.speakCell}`}>
                                        <SpeakButton owner={`${fileUuid}:${index}`} text={line.text} />
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
};

export default VoiceProjectPreview;
