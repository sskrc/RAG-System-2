import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { apiClient } from '../../lib/api';
import { useTranslation } from 'react-i18next';
import { Check, MapPin, Trash2, X } from 'lucide-react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useExternalService, useExternalServices } from '../../config';
import ExternalServiceUnavailable from '../common/ExternalServiceUnavailable';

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

/* Self-contained dark map skin. The tile pane is darkened with a CSS filter, so
   the controls and markers below keep fixed light-on-dark colors in both themes;
   themed tokens would put dark text on these permanently dark chips. */
const MAP_PICKER_STYLES = `
.photo-map-picker { width: 100%; height: 100%; background: #0b0d16; outline: none; }
.photo-map-picker-tiles-missing { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none; z-index: 500; }
.photo-map-picker-tiles-missing > * { pointer-events: auto; max-width: 420px; height: auto; background: rgba(11, 13, 22, 0.88); border: 1px solid var(--border-color); border-radius: 12px; }
.photo-map-picker .leaflet-tile-pane { filter: brightness(0.78) saturate(0.72) contrast(1.02); }
.photo-map-picker .leaflet-control-attribution { background: rgba(11,13,22,0.72); color: rgba(255,255,255,0.55); }
.photo-map-picker .leaflet-control-attribution a { color: rgba(147,197,253,0.85); }
.photo-map-picker .leaflet-control-zoom a {
  background: rgba(21,24,35,0.92); color: #fff; border-color: rgba(255,255,255,0.14);
}
.photo-map-picker .leaflet-control-zoom a:hover { background: rgba(40,45,64,0.95); }
`;

const MapAreaPicker: React.FC<{
  isOpen: boolean;
  bounds: GpsBoundsValue | null;
  isMobile: boolean;
  apiBasePath: string;
  onApply: (bounds: GpsBoundsValue) => void;
  onClear: () => void;
  onClose: () => void;
}> = ({ isOpen, bounds, isMobile, apiBasePath, onApply, onClear, onClose }) => {
  const { t } = useTranslation();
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
        className="modal-backdrop"
        style={{ '--backdrop-blur': '10px' }}
        onClick={onClose}
      />
      <div
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 'var(--z-overlay)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 'var(--space-6)',
          pointerEvents: 'none',
        }}
      >
        <div
          style={{
            pointerEvents: 'auto',
            width: '100%',
            maxWidth: '880px',
            maxHeight: '90vh',
            background: 'linear-gradient(180deg, var(--sheet-top), var(--sheet-bottom))',
            borderRadius: 'var(--radius-4)',
            border: '1px solid var(--border-color)',
            boxShadow: '0 30px 60px rgba(0, 0, 0, 0.45)',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <style>{MAP_PICKER_STYLES}</style>
          <div
            style={{
              padding: isMobile ? 'var(--space-5) var(--space-6)' : 'var(--space-6) var(--space-7)',
              borderBottom: '1px solid var(--border-color)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 'var(--space-5)',
            }}
          >
            <div style={{ minWidth: 0 }}>
              <h3 style={{ margin: 0, fontSize: 'var(--text-4)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                <MapPin size={16} />
                {t('photos.mapFilter.title', 'Select map area')}
              </h3>
              <div style={{ marginTop: 'var(--space-2)', color: 'var(--text-secondary)', fontSize: 'var(--text-2)' }}>
                {t('photos.mapFilter.hint', 'Pan and zoom the map, then apply the visible area.')}
              </div>
            </div>
            <button
              onClick={onClose}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--text-secondary)',
                cursor: 'pointer',
                padding: 'var(--space-2)',
                flex: '0 0 auto',
              }}
              aria-label={t('common.close', 'Close')}
              title={t('common.close', 'Close')}
            >
              <X size={20} />
            </button>
          </div>

          <div style={{ position: 'relative', height: isMobile ? 'min(52vh, 420px)' : 'min(58vh, 480px)', minHeight: '260px' }}>
            <div ref={containerRef} className="photo-map-picker" />
            {!tileService.isLoading && !tileService.available && (
              <div className="photo-map-picker-tiles-missing">
                <ExternalServiceUnavailable service="mapTiles" state={tileService} compact />
              </div>
            )}
            {visibleCount !== null && (
              <div
                style={{
                  position: 'absolute',
                  top: 10,
                  right: 10,
                  zIndex: 1000,
                  padding: 'var(--space-3) var(--space-5)',
                  borderRadius: 'var(--radius-pill)',
                  // A dark pill floating over the map tiles, not over a themed
                  // surface, so its colors stay fixed in both themes.
                  background: 'rgba(11,13,22,0.85)',
                  border: '1px solid rgba(255,255,255,0.16)',
                  color: '#fff',
                  fontSize: 'var(--text-2)',
                  fontWeight: 'var(--weight-bold)',
                  pointerEvents: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 'var(--space-2)',
                }}
              >
                <MapPin size={12} />
                {t('photos.mapFilter.areaCount', { count: visibleCount, defaultValue: '{{count}} photos in this area' })}
              </div>
            )}
          </div>

          <div
            style={{
              padding: isMobile ? 'var(--space-5) var(--space-6)' : 'var(--space-5) var(--space-7)',
              borderTop: '1px solid var(--border-color)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 'var(--space-4)',
              flexWrap: 'wrap',
            }}
          >
            <div>
              {bounds && (
                <button onClick={onClear} className="ui-secondary-action">
                  <Trash2 size={15} /> {t('photos.mapFilter.clear', 'Clear area')}
                </button>
              )}
            </div>
            <div style={{ display: 'flex', gap: 'var(--space-4)' }}>
              <button onClick={onClose} className="ui-secondary-action">
                <X size={15} /> {t('common.cancel', 'Cancel')}
              </button>
              <button onClick={applyVisibleArea} className="ui-primary-action">
                <Check size={15} />
                {t('photos.mapFilter.apply', 'Use visible area')}
                {visibleCount !== null
                  ? ` (${t('photos.mapFilter.applyCount', { count: visibleCount, defaultValue: '{{count}} photos' })})`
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
