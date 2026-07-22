import React, { createContext, useContext, useState, useEffect, type ReactNode, useCallback, useRef } from 'react';
import axios from 'axios';
import type { ShellConfig } from '../types/config';
import { defaultShellConfig, normalizeShellConfig } from '../types/config';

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

    const fetchConfig = useCallback(async () => {
        const shouldShowLoading = !hasLoadedConfigRef.current;
        if (shouldShowLoading) {
            setIsLoading(true);
        }
        setError(null);
        try {
            const response = await axios.get('/api/v1/public/config/shell');
            setConfig(normalizeShellConfig(response.data, document.documentElement.lang || 'ja'));
            hasLoadedConfigRef.current = true;
        } catch (error) {
            console.error('Failed to fetch app config:', error);
            if (!hasLoadedConfigRef.current) {
                setConfig(defaultShellConfig(document.documentElement.lang || 'ja'));
            }
            const axiosError = axios.isAxiosError(error) ? error : null;
            const responseData = axiosError?.response?.data;
            const message = typeof responseData === 'string'
                ? responseData
                : typeof responseData?.detail === 'string'
                    ? responseData.detail
                    : typeof responseData?.error === 'string'
                        ? responseData.error
                        : axiosError?.message || 'Failed to fetch app config';
            setError({
                status: axiosError?.response?.status,
                apiError: typeof responseData?.error === 'string' ? responseData.error : undefined,
                message,
            });
        } finally {
            if (shouldShowLoading) {
                setIsLoading(false);
            }
        }
    }, []);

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
