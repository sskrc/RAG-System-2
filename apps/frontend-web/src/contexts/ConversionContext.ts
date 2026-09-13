import { createContext, useContext } from 'react';
import type { ConversionJob } from '../services/ConversionService';

export interface ConversionContextType {
    jobs: ConversionJob[];
    addJob: (source: string, targetFormat: string, saveToStorage?: boolean, options?: Record<string, string>) => Promise<void>;
    registerJob: (job: Partial<ConversionJob> & { id: string }) => void;
    removeJob: (jobId: string) => void;
    cancelJob: (jobId: string) => Promise<void>;
    clearCompleted: () => void;
    onJobSaved: (callback: () => void) => () => void;
}

export const ConversionContext = createContext<ConversionContextType | undefined>(undefined);

export const useConversion = () => {
    const context = useContext(ConversionContext);
    if (!context) {
        throw new Error('useConversion must be used within a ConversionProvider');
    }
    return context;
};
