import { useEffect, useState } from 'react';
import { getSeparationModels, type SeparationModel } from '../../../services/UserJobService';

export type SeparationModels =
    | { status: 'loading' }
    | { status: 'failed' }
    | { status: 'ready'; models: SeparationModel[] };

/** The models of the separation engine that may be picked, asked for once while the dialog is open (they are the engine's to say). */
export const useSeparationModels = (): SeparationModels => {
    const [state, setState] = useState<SeparationModels>({ status: 'loading' });
    useEffect(() => {
        let live = true;
        getSeparationModels().then(
            (models) => { if (live) setState({ status: 'ready', models }); },
            () => { if (live) setState({ status: 'failed' }); },
        );
        return () => { live = false; };
    }, []);
    return state;
};
