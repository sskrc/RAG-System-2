import React from 'react';
import { useTranslation } from 'react-i18next';
import { CloudOff } from 'lucide-react';
import type { ExternalServiceId, ExternalServiceState } from '../../config';

/**
 * Shown in place of a viewer that needs a third-party host it is not allowed
 * to reach, or that has no URL configured.
 *
 * The point is that the user learns *why* nothing rendered. Before this, a
 * closed-network install just got a blank draw.io frame, a grey map, and MIDI
 * playback that quietly degraded to synth voices, with nothing on screen
 * connecting any of it to the missing internet access.
 */

const SERVICE_LABEL_KEY: Record<ExternalServiceId, string> = {
    drawio: 'externalServices.services.drawio',
    plantuml: 'externalServices.services.plantuml',
    mapTiles: 'externalServices.services.mapTiles',
    soundfont: 'externalServices.services.soundfont',
    geocoding: 'externalServices.services.geocoding',
    torrent: 'externalServices.services.torrent',
};

interface Props {
    service: ExternalServiceId;
    /** The `available: false` half of `resolveExternalService()`. */
    state: Extract<ExternalServiceState, { available: false }>;
    /** Renders a smaller variant for corners and side panels. */
    compact?: boolean;
    /** What still works without the service, if anything. */
    detail?: string;
}

const ExternalServiceUnavailable: React.FC<Props> = ({ service, state, compact, detail }) => {
    const { t } = useTranslation();
    const serviceName = t(SERVICE_LABEL_KEY[service]);

    return (
        <div
            role="status"
            className={`external-service-unavailable${compact ? ' is-compact' : ''}`}
        >
            <CloudOff size={compact ? 20 : 32} aria-hidden />
            <div className="external-service-unavailable-title">
                {t('externalServices.unavailableTitle', { service: serviceName })}
            </div>
            <div className="external-service-unavailable-body">
                {state.reason === 'disabled'
                    ? t('externalServices.disabledBody')
                    : t('externalServices.unconfiguredBody')}
            </div>
            {detail && <div className="external-service-unavailable-detail">{detail}</div>}
        </div>
    );
};

export default ExternalServiceUnavailable;
