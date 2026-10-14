import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { apiClient } from '../../lib/api';
import { useTranslation } from 'react-i18next';
import { Check, MapPin, Trash2, X } from 'lucide-react';
import L from 'leaflet';
import '../../vendor/leaflet.css';
import './photoMap.skin.css';
import { useExternalService, useExternalServices } from '../../config';
import ExternalServiceUnavailable from '../common/ExternalServiceUnavailable';
import styles from './MapAreaPicker.module.css';
import { useModalLayer } from '../../hooks/useModalLayer';

export interface GpsBoundsValue {
  min_lat: number;
  max_lat: number;
  min_lon: number;
  max_lon: number;
}

interface GeoPoint {
  lat: number;
  lon: number;
}

const wrapLongitude = (value: number) => ((((value + 180) % 360) + 360) % 360) - 180;

const countPointsInBounds = (points: GeoPoint[], bounds: L.LatLngBounds) => {
  let count = 0;
  for (const point of points) {
    // worldCopyJump panning can leave the viewport outside ±180; test the
    // wrapped copies too so the count stays correct across the antimeridian.
    if (
      bounds.contains([point.lat, point.lon])
      || bounds.contains([point.lat, point.lon + 360])
      || bounds.contains([point.lat, point.lon - 360])
    ) {
      count += 1;
    }
  }
  return count;
};

const MapAreaPicker: React.FC<{
  isOpen: boolean;
  bounds: GpsBoundsValue | null;
  apiBasePath: string;
  onApply: (bounds: GpsBoundsValue) => void;
  onClear: () => void;
  onClose: () => void;
}> = ({ isOpen, bounds, apiBasePath, onApply, onClear, onClose }) => {
  const { t } = useTranslation();
  const modalLayerRef = useModalLayer();
  const titleId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const geoPointsRef = useRef<GeoPoint[] | null>(null);
  const [visibleCount, setVisibleCount] = useState<number | null>(null);

  const tileService = useExternalService('mapTiles');
  const { config: externalServices } = useExternalServices();
  const tileUrl = tileService.available ? tileService.url : null;
  const tileAttribution = externalServices.mapTileAttribution;

  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen) {
      setVisibleCount(null);
      return undefined;
    }
    let cancelled = false;
    const refreshCount = () => {
      const map = mapRef.current;
      const points = geoPointsRef.current;
      if (!map || !points) return;
      setVisibleCount(countPointsInBounds(points, map.getBounds()));
    };
    if (geoPointsRef.current) {
      refreshCount();
    } else {
      apiClient
        .get<{ geo_assets?: GeoPoint[] }>(`${apiBasePath}/places`)
        .then(({ data }) => {
          if (cancelled) return;
          geoPointsRef.current = Array.isArray(data?.geo_assets) ? data.geo_assets : [];
          refreshCount();
        })
        .catch(() => {
          // The count overlay is optional; area selection stays usable.
        });
    }
    return () => {
      cancelled = true;
    };
  }, [apiBasePath, isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    // Wait for the tile settings before building the map, so an instance with
    // external access off never requests a tile. Area selection itself is
    // local and works with or without a basemap.
    if (tileService.isLoading) return undefined;
    const node = containerRef.current;
    if (!node) return undefined;

    const map = L.map(node, { zoomControl: true, worldCopyJump: true, minZoom: 1 });
    if (tileUrl) {
      L.tileLayer(tileUrl, { maxZoom: 19, attribution: tileAttribution }).addTo(map);
    }

    if (bounds) {
      const rect = L.latLngBounds(
        [bounds.min_lat, bounds.min_lon],
        [bounds.max_lat, bounds.max_lon > bounds.min_lon ? bounds.max_lon : bounds.max_lon + 360],
      );
      L.rectangle(rect, {
        color: 'var(--accent-primary)',
        weight: 2,
        dashArray: '6 4',
        fillOpacity: 0.08,
        interactive: false,
      }).addTo(map);
      map.fitBounds(rect.pad(0.15));
    } else {
      map.setView([20, 0], 2);
    }

    const refreshVisibleCount = () => {
      const points = geoPointsRef.current;
      if (!points) return;
      setVisibleCount(countPointsInBounds(points, map.getBounds()));
    };
    map.on('moveend', refreshVisibleCount);
    map.on('zoomend', refreshVisibleCount);
    refreshVisibleCount();

    mapRef.current = map;
    return () => {
      map.off();
      map.remove();
      mapRef.current = null;
    };
    // The map is rebuilt each time the modal opens (and whenever the tile
    // provider changes); the rectangle reflects the bounds that were active at
    // open time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, tileService.isLoading, tileUrl, tileAttribution]);

  const applyVisibleArea = () => {
    const map = mapRef.current;
    if (!map) return;
    const visible = map.getBounds();
    const south = Math.max(-90, visible.getSouth());
    const north = Math.min(90, visible.getNorth());
    let west = visible.getWest();
    let east = visible.getEast();
    if (east - west >= 360) {
      west = -180;
      east = 180;
    } else {
      west = wrapLongitude(west);
      east = wrapLongitude(east);
    }
    onApply({ min_lat: south, max_lat: north, min_lon: west, max_lon: east });
  };

  if (!isOpen) return null;

  return createPortal(
    <>
      <div
        className={`modal-backdrop ${styles.backdrop}`}
        onClick={onClose}
      />
      <div
        className={styles.dialogLayer}
      >
        <div
          ref={modalLayerRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className={styles.dialog}
        >
          <div className={`map-picker-header ${styles.header}`}
          >
            <div className={styles.headerText}>
              <h3 id={titleId} className={styles.title}>
                <MapPin size={16} />
                {t('photos.mapFilter.title')}
              </h3>
              <div className={styles.hint}>
                {t('photos.mapFilter.hint')}
              </div>
            </div>
            <button
              onClick={onClose}
              className={styles.closeButton}
              aria-label={t('common.close')}
              title={t('common.close')}
            >
              <X size={20} />
            </button>
          </div>

          <div className={`map-picker-canvas ${styles.mapCanvas}`}>
            <div ref={containerRef} className="photo-map-skin" />
            {!tileService.isLoading && !tileService.available && (
              <div className="photo-map-tiles-missing">
                <ExternalServiceUnavailable service="mapTiles" state={tileService} compact />
              </div>
            )}
            {visibleCount !== null && (
              <div
                className={styles.areaCountBadge}
              >
                <MapPin size={12} />
                {t('photos.mapFilter.areaCount', { count: visibleCount })}
              </div>
            )}
          </div>

          <div className={`map-picker-footer ${styles.footer}`}
          >
            <div>
              {bounds && (
                <button onClick={onClear} className="ui-secondary-action">
                  <Trash2 size={15} /> {t('photos.mapFilter.clear')}
                </button>
              )}
            </div>
            <div className={styles.footerActions}>
              <button onClick={onClose} className="ui-secondary-action">
                <X size={15} /> {t('common.cancel')}
              </button>
              <button onClick={applyVisibleArea} className="ui-primary-action">
                <Check size={15} />
                {t('photos.mapFilter.apply')}
                {visibleCount !== null
                  ? ` (${t('photos.mapFilter.applyCount', { count: visibleCount })})`
                  : ''}
              </button>
            </div>
          </div>
        </div>
      </div>
    </>,
    document.body,
  );
};

export default MapAreaPicker;
