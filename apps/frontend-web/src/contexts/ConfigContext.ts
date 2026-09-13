import { createContext, useContext } from 'react';
import type { ShellConfig } from '../types/config';

export interface ConfigLoadError {
    status?: number;
    apiError?: string;
    message: string;
}

export interface ConfigContextType {
    config: ShellConfig | null;
    isLoading: boolean;
    error: ConfigLoadError | null;
    refreshConfig: () => Promise<void>;
}

export const ConfigContext = createContext<ConfigContextType | undefined>(undefined);

export const useConfig = () => {
    const context = useContext(ConfigContext);
    if (context === undefined) {
        throw new Error('useConfig must be used within a ConfigProvider');
    }
    return context;
};

export const useOptionalConfig = () => {
    const context = useContext(ConfigContext);
    return context ?? null;
};
