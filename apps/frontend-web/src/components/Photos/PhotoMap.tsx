import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import '../../vendor/leaflet.css';
import { useExternalService, useExternalServices } from '../../config';
import ExternalServiceUnavailable from '../common/ExternalServiceUnavailable';
import styles from './PhotoMap.module.css';

export interface PhotoGeoAsset {
  id: number;
  lat: number;
  lon: number;
  media_type: string;
  captured_at?: string | null;
  place_label?: string | null;
  thumbnail_url: string;
}

const CLUSTER_CELL_PX = 88;
const MARKER_SIZE = 54;
const MARKER_GAP_PX = 4;

interface ClusterBucket {
  xSum: number;
  ySum: number;
  items: PhotoGeoAsset[];
}

/* Self-contained dark map skin. The tile pane is darkened with a CSS filter, so
   the controls and markers below keep fixed light-on-dark colors in both themes;
   themed tokens would put dark text on these permanently dark chips. In the
   global layer with Leaflet's own sheet, so the two still meet on specificity
   (global.css). */
const PHOTO_MAP_STYLES = `
@layer global {
.photo-map-container { width: 100%; height: 100%; background: #0b0d16; outline: none; }
.photo-map-tiles-missing { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none; z-index: 500; }
.photo-map-tiles-missing > * { pointer-events: auto; max-width: 420px; height: auto; background: rgba(11, 13, 22, 0.88); border: 1px solid var(--border-color); border-radius: 12px; }
.photo-map-container .leaflet-tile-pane { filter: brightness(0.78) saturate(0.72) contrast(1.02); }
.photo-map-container .leaflet-control-attribution { background: rgba(11,13,22,0.72); color: rgba(255,255,255,0.55); }
.photo-map-container .leaflet-control-attribution a { color: rgba(147,197,253,0.85); }
.photo-map-container .leaflet-control-zoom a {
  background: rgba(21,24,35,0.92); color: #fff; border-color: rgba(255,255,255,0.14);
}
.photo-map-container .leaflet-control-zoom a:hover { background: rgba(40,45,64,0.95); }
.photo-map-marker-wrap { background: transparent; border: none; }
.photo-map-marker {
  position: relative; width: ${MARKER_SIZE}px; height: ${MARKER_SIZE}px; border-radius: 12px;
  /* off-scale: the marker sits on filter-darkened map tiles, a self-contained
     skin that deliberately does not follow the theme (frontend-design-decisions-2026-10-13.md). */
  box-shadow: 0 6px 16px rgba(0,0,0,0.45); border: 2px solid rgba(255,255,255,0.92);
  background: #1b1e2b; cursor: pointer; transition: transform var(--duration-fast) var(--ease-standard); box-sizing: border-box;
}
.photo-map-marker:hover { transform: scale(1.07); z-index: 10; }
/* Leaflet's own rule ".leaflet-container .leaflet-marker-pane img" sets
   width: auto with two classes, which outranks a one-class selector: a bare
   ".photo-map-marker > img" kept the thumbnail's natural aspect ratio and let
   landscape shots spill past the square. Naming the pane puts this rule above it. */
.photo-map-container .leaflet-marker-pane .photo-map-marker > img { width: 100%; height: 100%; object-fit: cover; border-radius: 9px; display: block; }
.photo-map-marker-count {
  position: absolute; top: -8px; right: -8px; min-width: 22px; height: 22px; padding: 0 5px;
  border-radius: 999px; background: #4f6ef7; color: #fff; font-size: 11px; font-weight: 800;
  display: flex; align-items: center; justify-content: center;
  border: 2px solid rgba(11,13,22,0.9); box-sizing: border-box;
}
}
`;

const bucketCenter = (bucket: ClusterBucket) => ({
  x: bucket.xSum / bucket.items.length,
  y: bucket.ySum / bucket.items.length,
});

// グリッドの境界を挟んだ近接ポイントは別クラスタになり、固定サイズの
// マーカー同士が重なって1つの枠に複数画像があるように見えてしまう。
// 描画中心が重なるクラスタを、重なりがなくなるまで統合する。
function mergeOverlappingBuckets(source: ClusterBucket[]) {
  const buckets = source.slice();
  const minimumSeparation = MARKER_SIZE + MARKER_GAP_PX;

  for (let i = 0; i < buckets.length; i += 1) {
    let merged = false;
    const firstCenter = bucketCenter(buckets[i]);
    for (let j = i + 1; j < buckets.length; j += 1) {
      const secondCenter = bucketCenter(buckets[j]);
      if (
        Math.abs(firstCenter.x - secondCenter.x) >= minimumSeparation
        || Math.abs(firstCenter.y - secondCenter.y) >= minimumSeparation
      ) {
        continue;
      }

      buckets[i].xSum += buckets[j].xSum;
      buckets[i].ySum += buckets[j].ySum;
      buckets[i].items.push(...buckets[j].items);
      buckets.splice(j, 1);
      merged = true;
      break;
    }

    // 統合後は中心が移動するため、先頭から再検査して重なりを残さない。
    if (merged) i = -1;
  }

  return buckets;
}

function createMarkerIcon(representative: PhotoGeoAsset, count: number) {
  const markerContent = document.createElement('div');
  markerContent.className = 'photo-map-marker';

  // 1つのマーカー枠には代表画像を1要素だけ描画する。
  const image = document.createElement('img');
  image.src = representative.thumbnail_url;
  image.alt = '';
  image.loading = 'lazy';
  image.addEventListener('error', () => {
    image.style.display = 'none';
  });
  markerContent.appendChild(image);

  if (count > 1) {
    const badge = document.createElement('span');
    badge.className = 'photo-map-marker-count';
    badge.textContent = count > 999 ? '999+' : String(count);
    markerContent.appendChild(badge);
  }

  return L.divIcon({
    className: 'photo-map-marker-wrap',
    html: markerContent,
    iconSize: [MARKER_SIZE, MARKER_SIZE],
    iconAnchor: [MARKER_SIZE / 2, MARKER_SIZE / 2],
  });
}

function renderClusters(
  map: L.Map,
  layer: L.LayerGroup,
  points: PhotoGeoAsset[],
  onOpenAssetRef: React.MutableRefObject<(assetId: number) => void>,
  onOpenClusterRef: React.MutableRefObject<(items: PhotoGeoAsset[]) => void>,
) {
  layer.clearLayers();
  if (points.length === 0) return;

  const zoom = map.getZoom();
  const bounds = map.getBounds().pad(0.35);
  const buckets = new Map<string, ClusterBucket>();
  for (const point of points) {
    if (!bounds.contains([point.lat, point.lon])) continue;
    const projected = map.project([point.lat, point.lon], zoom);
    const key = `${Math.floor(projected.x / CLUSTER_CELL_PX)}:${Math.floor(projected.y / CLUSTER_CELL_PX)}`;
    const bucket = buckets.get(key) ?? { xSum: 0, ySum: 0, items: [] };
    bucket.xSum += projected.x;
    bucket.ySum += projected.y;
    bucket.items.push(point);
    buckets.set(key, bucket);
  }

  for (const bucket of mergeOverlappingBuckets(Array.from(buckets.values()))) {
    const count = bucket.items.length;
    const projectedCenter = bucketCenter(bucket);
    const center = map.unproject([projectedCenter.x, projectedCenter.y], zoom);
    const representative = bucket.items[0];
    const icon = createMarkerIcon(representative, count);
    const marker = L.marker(center, { icon });
    marker.on('click', () => {
      // 複数枚のクラスタはズームや代表画像プレビューではなく、含まれる
      // 写真だけのギャラリーを開く。ズームは通常の地図操作で行う。
      if (count === 1) {
        onOpenAssetRef.current(representative.id);
        return;
      }
      onOpenClusterRef.current(bucket.items.slice());
    });
    marker.addTo(layer);
  }
}

/**
 * Fit once, then draw. Shared by the map-creation effect and the `points`
 * effect: the map is now created only after the tile settings have loaded, so
 * whichever of the two runs last has to do the first draw.
 */
function fitAndRender(
  map: L.Map,
  layer: L.LayerGroup,
  points: PhotoGeoAsset[],
  fittedRef: React.MutableRefObject<boolean>,
  onOpenAssetRef: React.MutableRefObject<(assetId: number) => void>,
  onOpenClusterRef: React.MutableRefObject<(items: PhotoGeoAsset[]) => void>,
) {
  if (!fittedRef.current && points.length > 0) {
    fittedRef.current = true;
    const bounds = L.latLngBounds(points.map((point) => [point.lat, point.lon] as [number, number]));
    map.fitBounds(bounds.pad(0.2), { maxZoom: 12 });
  }
  renderClusters(map, layer, points, onOpenAssetRef, onOpenClusterRef);
}

const PhotoMap: React.FC<{
  points: PhotoGeoAsset[];
  onOpenAsset: (assetId: number) => void;
  onOpenCluster: (items: PhotoGeoAsset[]) => void;
}> = ({ points, onOpenAsset, onOpenCluster }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerLayerRef = useRef<L.LayerGroup | null>(null);
  const pointsRef = useRef(points);
  const onOpenAssetRef = useRef(onOpenAsset);
  const onOpenClusterRef = useRef(onOpenCluster);
  const fittedRef = useRef(false);

  // Raster tiles come from a third-party host. Creating the map is deferred
  // until that setting has loaded, so an instance with external access off
  // never fires a single tile request. Without tiles the map still works —
  // clustering, panning and opening a photo are all local — so this shows a
  // banner instead of replacing the view.
  const tileService = useExternalService('mapTiles');
  const { config: externalServices } = useExternalServices();
  const tileUrl = tileService.available ? tileService.url : null;
  const tileAttribution = externalServices.mapTileAttribution;

  useEffect(() => {
    onOpenAssetRef.current = onOpenAsset;
  }, [onOpenAsset]);

  useEffect(() => {
    onOpenClusterRef.current = onOpenCluster;
  }, [onOpenCluster]);

  useEffect(() => {
    const node = containerRef.current;
    if (!node || mapRef.current || tileService.isLoading) return undefined;

    const map = L.map(node, { zoomControl: true, worldCopyJump: true, minZoom: 2 });
    if (tileUrl) {
      L.tileLayer(tileUrl, { maxZoom: 19, attribution: tileAttribution }).addTo(map);
    }
    map.setView([20, 0], 2);
    const markerLayer = L.layerGroup().addTo(map);
    mapRef.current = map;
    markerLayerRef.current = markerLayer;
    fitAndRender(map, markerLayer, pointsRef.current, fittedRef, onOpenAssetRef, onOpenClusterRef);

    const refresh = () => renderClusters(map, markerLayer, pointsRef.current, onOpenAssetRef, onOpenClusterRef);
    map.on('moveend', refresh);
    map.on('zoomend', refresh);

    const resizeObserver = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => map.invalidateSize())
      : null;
    resizeObserver?.observe(node);

    return () => {
      resizeObserver?.disconnect();
      map.off();
      map.remove();
      mapRef.current = null;
      markerLayerRef.current = null;
    };
    // Re-runs when the tile settings change, which tears the map down and
    // rebuilds it against the new provider.
  }, [tileService.isLoading, tileUrl, tileAttribution]);

  useEffect(() => {
    pointsRef.current = points;
    const map = mapRef.current;
    const layer = markerLayerRef.current;
    if (!map || !layer) return;
    fitAndRender(map, layer, points, fittedRef, onOpenAssetRef, onOpenClusterRef);
  }, [points]);

  return (
    <div className={styles.mapFrame}>
      <style>{PHOTO_MAP_STYLES}</style>
      <div ref={containerRef} className="photo-map-container" />
      {!tileService.isLoading && !tileService.available && (
        <div className="photo-map-tiles-missing">
          <ExternalServiceUnavailable service="mapTiles" state={tileService} compact />
        </div>
      )}
    </div>
  );
};

export default PhotoMap;
