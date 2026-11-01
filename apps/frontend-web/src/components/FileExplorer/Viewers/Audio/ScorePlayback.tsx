import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import StatusPane from '@rag-system/ui-kit/components/StatusPane';

const MidiDAWPlayer = React.lazy(() => import('./MidiDAWPlayer'));

/** The name the player is given: it reads MusicXML by a `.musicxml` name. */
const musicXmlPlaybackName = (filename: string) => `${filename.replace(/\.[^.]*$/, '')}.musicxml`;

interface ScorePlaybackProps {
    /** The score as MusicXML text: a file's, or what the server drew from ABC. */
    musicXml: string;
    /** The score file's name. */
    filename: string;
    fileUuid: string;
    shareToken?: string;
}

/** A score played: its MusicXML handed to the MIDI player as bytes in hand. */
const ScorePlayback: React.FC<ScorePlaybackProps> = ({ musicXml, filename, fileUuid, shareToken }) => {
    const { t } = useTranslation();
    const bytes = useMemo(() => new TextEncoder().encode(musicXml), [musicXml]);
    return (
        <React.Suspense fallback={<StatusPane tone="loading">{t('preview.specialized.midiPlayerLoading')}</StatusPane>}>
            <MidiDAWPlayer
                fileUuid={fileUuid}
                filename={musicXmlPlaybackName(filename)}
                displayName={filename}
                bytes={bytes}
                shareToken={shareToken}
            />
        </React.Suspense>
    );
};

export default ScorePlayback;
