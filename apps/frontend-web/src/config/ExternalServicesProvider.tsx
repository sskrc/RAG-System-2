import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, apiClient } from '../lib/api';
import { ExternalServicesContext } from './ExternalServicesContext';
import {
    DEFAULT_EXTERNAL_SERVICES,
    normalizeExternalServices,
    type ExternalServicesConfig,
} from './externalServices';

/**
 * Loads the "may the viewers call out, and where to" settings.
 *
 * Mounted above both routes because share-link visitors run the same viewers
 * as signed-in users and are unauthenticated, so this reads the *public* shell
 * config. It is a separate request from `ConfigProvider`'s (which lives inside
 * the private shell and also drives setup-wizard detection); the private shell
 * pushes its own copy back in through `applyShellValue`, so an administrator
 * saving the setting takes effect without a reload.
 */
export const ExternalServicesProvider = ({ children }: { children: ReactNode }) => {
    const [config, setConfig] = useState<ExternalServicesConfig>(DEFAULT_EXTERNAL_SERVICES);
    const [isLoading, setIsLoading] = useState(true);

    const applyShellValue = useCallback((raw: unknown) => {
        setConfig(normalizeExternalServices(raw));
        setIsLoading(false);
    }, []);

    useEffect(() => {
        let cancelled = false;

        apiClient
            .get(api.public('config/shell'))
            .then((response) => {
                if (cancelled) return;
                applyShellValue(response.data?.external_services);
            })
            .catch(() => {
                // Keep the defaults. Failing closed would black out draw.io and
                // the maps for everyone whenever the config endpoint blips,
                // which is a worse failure than the one this setting fixes.
                if (!cancelled) setIsLoading(false);
            });

        return () => {
            cancelled = true;
        };
    }, [applyShellValue]);

    const value = useMemo(
        () => ({ config, isLoading, applyShellValue }),
        [config, isLoading, applyShellValue]
    );

    return (
        <ExternalServicesContext.Provider value={value}>
            {children}
        </ExternalServicesContext.Provider>
    );
};
