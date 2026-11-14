import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import StatusPane from '@sskrc/ui-kit/components/StatusPane';
import { apiFetch } from '../../../../../lib/api';
import { useFileUrls } from '../../Common/ShareContext';
import { fetchUserRhythmRom, resolveCompanions, type CompanionProblem } from './companions';
import { chooseFmEngine, enginesFor, FM_ENGINES, type FmEngineRow } from './fmEngines';
import { createRelativeReader } from './relativeReader';
import FmMusicViewer from './FmMusicViewer';
import type { FmFile, FmSongInfo } from './engine-protocol';
import type { FmEngineView } from './fmView';

// The FM music viewer for a file of the file list: the registry's component (Registry.tsx). It reads the song, finds the engine's row
// (fmEngines.ts: by the extension, and for a shared extension by what the file is), asks the server for the ROM the person may have put next
// to the song and, once the engine has said which files the song names, for those files next to the song (companions.ts); and gives the
// viewer (FmMusicViewer.tsx) one song, one list of files and one ROM. Every one of them is held in state, the same object for as long as it
// is the same, because a new one would load the song again.
//
// The files a song names are known only to the engine, after it has read the song: so a song that names files is loaded twice, once as it is
// and once with the files that were found. That second load is the only one, however the screen is drawn; a name that was not found is not
// asked for again, and a new file is a new source (everything below starts again).

interface FmMusicSourceProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
    /** The size the file list gave; a file larger than any song is not read. 0 where it is not known. */
    fileSizeBytes: number;
    /** The engines the file may be of, and how a request is made: the table of the page and `apiFetch`, unless a test gives its own. */
    engines?: readonly FmEngineRow[];
    fetcher?: (url: string, init?: RequestInit) => Promise<Response>;
}

type Failure = 'size' | 'format' | 'read';
type State =
    | { kind: 'loading' }
    | { kind: 'failed'; reason: Failure }
    | { kind: 'ready'; row: FmEngineRow; engine: FmEngineView; song: Uint8Array; rhythmRom: Uint8Array | null };

const NO_FILES: FmFile[] = [];
const NO_PROBLEMS: readonly CompanionProblem[] = [];

const Source: React.FC<FmMusicSourceProps> = ({ fileUuid, filename, shareToken, shareParentUuid, fileSizeBytes, engines = FM_ENGINES, fetcher = apiFetch }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const [state, setState] = useState<State>({ kind: 'loading' });
    const [files, setFiles] = useState<FmFile[]>(NO_FILES);
    const [problems, setProblems] = useState<readonly CompanionProblem[]>(NO_PROBLEMS);
    const [pending, setPending] = useState(false);
    const looked = useRef(false);
    const alive = useRef(true);

    // the page's requests: the song by its own route, and what is next to it by the relative route (a path of one name: companions.ts)
    const readers = useMemo(() => ({
        song: createRelativeReader(() => urls.contentUrl(fileUuid), { isShare: urls.isShareMode, fetcher }),
        next: createRelativeReader((path) => urls.relativeAssetUrl(fileUuid, path), { isShare: urls.isShareMode, fetcher }),
    }), [urls, fileUuid, fetcher]);

    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
        };
    }, []);

    useEffect(() => {
        let live = true;
        const fail = (reason: Failure) => {
            if (live) setState({ kind: 'failed', reason });
        };
        (async () => {
            const candidates = enginesFor(filename, engines);
            if (candidates.length === 0) return fail('format');
            const limit = Math.max(...candidates.map((row) => row.maxSongBytes));
            // by the size the list gave: a file past what any song is is not asked for
            if (fileSizeBytes > limit) return fail('size');
            const answer = await readers.song.read('', limit, 'refuse');
            if (answer.kind === 'tooLarge') return fail('size');
            if (answer.kind !== 'found') return fail('read');
            const song = answer.bytes;
            const row = chooseFmEngine(filename, song, engines);
            if (!row) return fail('format');
            if (song.length === 0 || song.length > row.maxSongBytes) return fail('size');
            const engine = await row.load();
            // the ROM of the person's: asked for before the song is loaded, because the engine takes it at the load
            const rhythmRom = engine.features.rhythmRom ? await fetchUserRhythmRom(readers.next) : null;
            if (live) setState({ kind: 'ready', row, engine, song, rhythmRom });
        })().catch(() => fail('read'));
        return () => {
            live = false;
        };
    }, [filename, fileSizeBytes, engines, readers]);

    const ready = state.kind === 'ready' ? state : null;
    const onSongInfo = useCallback((info: FmSongInfo) => {
        if (!ready || looked.current) return;
        const wanted = info.companions.filter((companion) => companion.status === 'needed');
        if (wanted.length === 0) return;
        looked.current = true;
        setPending(true);
        resolveCompanions(wanted, ready.row.companionSlots, filename, readers.next).then(
            (found) => {
                if (!alive.current) return;
                setProblems(found.problems);
                if (found.files.length > 0) setFiles(found.files);
                setPending(false);
            },
            () => {
                if (alive.current) setPending(false);
            },
        );
    }, [ready, filename, readers]);

    if (state.kind === 'loading') return <StatusPane tone="loading">{t('preview.fmMusic.loading')}</StatusPane>;
    if (state.kind === 'failed') return <StatusPane tone="error">{t(state.reason === 'read' ? 'preview.fmMusic.source.failed' : `preview.fmMusic.error.${state.reason}`)}</StatusPane>;
    return (
        <FmMusicViewer
            engine={state.engine}
            song={state.song}
            filename={filename}
            files={files}
            rhythmRom={state.rhythmRom}
            onSongInfo={onSongInfo}
            companionProblems={problems}
            companionsPending={pending}
        />
    );
};

/** A file is a new source: the song, its files, the ROM and what was said of them all start again. */
export const FmMusicSource: React.FC<FmMusicSourceProps> = (props) => (
    <Source key={`${props.fileUuid}\u0000${props.shareToken ?? ''}\u0000${props.filename}`} {...props} />
);

export default FmMusicSource;
