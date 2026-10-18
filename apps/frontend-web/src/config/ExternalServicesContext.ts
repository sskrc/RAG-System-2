import { createContext, useContext } from 'react';
import {
    DEFAULT_EXTERNAL_SERVICES,
    resolveExternalService,
    type ExternalServiceId,
    type ExternalServiceState,
    type ExternalServicesConfig,
} from './externalServices';

export type ExternalServicesContextValue = {
    config: ExternalServicesConfig;
    /**
     * The administrator's settings have not arrived yet. Viewers that would
     * otherwise render an error should wait rather than accuse the admin of
     * disabling something.
     */
    isLoading: boolean;
};

const FALLBACK: ExternalServicesContextValue = {
    config: DEFAULT_EXTERNAL_SERVICES,
    isLoading: false,
};

export const ExternalServicesContext = createContext<ExternalServicesContextValue | null>(null);

/**
 * The administrator's settings for calling out, from the shell settings
 * (`ConfigProvider` provides them, above both routes). Falls back to the
 * defaults instead of throwing. Viewers are mounted from the
 * private shell, the shared-link view and the preview overlay, and a missing
 * provider must not blank a page — the defaults are exactly the behaviour the
 * app had before this setting existed.
 */
export const useExternalServices = (): ExternalServicesContextValue =>
    useContext(ExternalServicesContext) ?? FALLBACK;

/** Whether this viewer may call out, and to what URL. */
export const useExternalService = (
    service: ExternalServiceId
): ExternalServiceState & { isLoading: boolean } => {
    const { config, isLoading } = useExternalServices();
    return { ...resolveExternalService(config, service), isLoading };
};
