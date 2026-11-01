import React, { useState, useEffect, type ReactNode, useCallback, useMemo, useRef } from 'react';
import { apiClient, isApiError, apiUrl, routes } from '../lib/api';
import type { ShellConfig } from '../types/config';
import { defaultShellConfig, normalizeShellConfig } from '../types/config';
import { DEFAULT_EXTERNAL_SERVICES, ExternalServicesContext, resolveExternalService } from '../config';
import { PlantUmlServerContext, type PlantUmlServer } from '@rag-system/ui-kit/markdown/plantUmlServer';
import { ConfigContext, type ConfigLoadError } from './ConfigContext';

/**
 * The shell settings (`config/shell`), read once for the whole app and read
 * again when an administrator saves (`refreshConfig`). Mounted above both
 * routes: a share link's page needs the instance's name, language and
 * external services as much as the signed-in pages do. It used to be read
 * twice (here, inside the signed-in shell, and by the external services'
 * own provider), and a third time in part by the shared page
 * (architecture-review-ui-shell-2026-10-18.md).
 */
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
            const response = await apiClient.get(apiUrl(routes.shellConfig));
            setConfig(normalizeShellConfig(response.data));
            hasLoadedConfigRef.current = true;
        } catch (error) {
            console.error('Failed to fetch app config:', error);
            if (!hasLoadedConfigRef.current) {
                setConfig(defaultShellConfig());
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
    }, []);

    useEffect(() => {
        void fetchConfig();
    }, [fetchConfig]);

    // Draw.io and the maps keep their defaults until the settings are in,
    // and when they cannot be read: failing closed would black them out for
    // everyone whenever the endpoint blips.
    const externalServices = useMemo(
        () => ({ config: config?.external_services ?? DEFAULT_EXTERNAL_SERVICES, isLoading }),
        [config, isLoading],
    );

    // The Markdown preview knows no settings: it is told which PlantUML
    // server there is (the administrator's, or none).
    const plantUmlServer = useMemo((): PlantUmlServer => {
        if (externalServices.isLoading) return { status: 'loading' };
        const service = resolveExternalService(externalServices.config, 'plantuml');
        return service.available ? { status: 'ready', url: service.url } : { status: 'unavailable', reason: service.reason };
    }, [externalServices]);

    return (
        <ConfigContext.Provider value={{
            config,
            isLoading,
            error,
            refreshConfig: fetchConfig
        }}>
            <ExternalServicesContext.Provider value={externalServices}>
                <PlantUmlServerContext.Provider value={plantUmlServer}>
                    {children}
                </PlantUmlServerContext.Provider>
            </ExternalServicesContext.Provider>
        </ConfigContext.Provider>
    );
};
