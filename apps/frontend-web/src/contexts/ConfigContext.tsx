import React, { createContext, useContext, useState, useEffect, type ReactNode, useCallback, useRef } from 'react';
import { api, apiClient, isApiError } from '../lib/api';
import type { ShellConfig } from '../types/config';
import { defaultShellConfig, normalizeShellConfig } from '../types/config';
import { useExternalServices } from '../config';

export interface ConfigLoadError {
    status?: number;
    apiError?: string;
    message: string;
}

interface ConfigContextType {
    config: ShellConfig | null;
    isLoading: boolean;
    error: ConfigLoadError | null;
    refreshConfig: () => Promise<void>;
}

const ConfigContext = createContext<ConfigContextType | undefined>(undefined);

export const ConfigProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const [config, setConfig] = useState<ShellConfig | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<ConfigLoadError | null>(null);
    const hasLoadedConfigRef = useRef(false);
    // This provider re-reads the shell config on every refresh (an admin
    // saving settings, for one), so hand the newer copy to the external
    // services provider above rather than making it poll.
    const { applyShellValue } = useExternalServices();

    const fetchConfig = useCallback(async () => {
        const shouldShowLoading = !hasLoadedConfigRef.current;
        if (shouldShowLoading) {
            setIsLoading(true);
        }
        setError(null);
        try {
            const response = await apiClient.get(api.public('config/shell'));
            setConfig(normalizeShellConfig(response.data, document.documentElement.lang || 'ja'));
            applyShellValue(response.data?.external_services);
            hasLoadedConfigRef.current = true;
        } catch (error) {
            console.error('Failed to fetch app config:', error);
            if (!hasLoadedConfigRef.current) {
                setConfig(defaultShellConfig(document.documentElement.lang || 'ja'));
            }
            // lib/api/errors.ts already unwrapped the string / {error} /
            // {detail} response shapes and pulled out the machine-readable
            // code that distinguishes "setup required" from a real failure.
            setError(
                isApiError(error)
                    ? { status: error.status, apiError: error.code, message: error.message }
                    : { message: error instanceof Error ? error.message : 'Failed to fetch app config' }
            );
        } finally {
            if (shouldShowLoading) {
                setIsLoading(false);
            }
        }
    }, [applyShellValue]);

    useEffect(() => {
        void fetchConfig();
    }, [fetchConfig]);

    return (
        <ConfigContext.Provider value={{
            config,
            isLoading,
            error,
            refreshConfig: fetchConfig
        }}>
            {children}
        </ConfigContext.Provider>
    );
};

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
