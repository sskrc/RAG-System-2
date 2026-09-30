import { createContext, useContext } from 'react';
import type { ImageUpscaleJob, ImageUpscaleStartResponse } from '../services/ImageUpscaleService';

export interface ImageUpscaleContextType {
    jobs: ImageUpscaleJob[];
    addJob: (source: string, modelId: string, saveToStorage?: boolean) => Promise<ImageUpscaleStartResponse>;
    registerJob: (job: Partial<ImageUpscaleJob> & { id: string }) => void;
    removeJob: (jobId: string) => void;
    cancelJob: (jobId: string) => Promise<void>;
    cancelAllJobs: () => Promise<void>;
    /** Drop every finished job: completed, failed and cancelled. */
    clearCompleted: () => void;
    /** Drop only the completed jobs, so a failure stays on screen. */
    clearSucceeded: () => void;
    onJobSaved: (callback: () => void) => () => void;
}

export const ImageUpscaleContext = createContext<ImageUpscaleContextType | undefined>(undefined);

export const useImageUpscale = () => {
    const context = useContext(ImageUpscaleContext);
    if (!context) {
        throw new Error('useImageUpscale must be used within an ImageUpscaleProvider');
    }
    return context;
};
