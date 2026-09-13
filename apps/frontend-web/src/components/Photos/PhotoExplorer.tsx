import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, apiClient, isApiError } from '../../lib/api';
import { useTranslation } from 'react-i18next';

import { CalendarDays, Check, ChevronDown, FolderOpen, Image as ImageIcon, GitMerge, Layers, Loader2, MapPin, Menu, RefreshCw, Search, Sparkles, Trash2, Users, X } from 'lucide-react';
import FullPreviewOverlay from '../FileExplorer/FullPreviewOverlay';
import { useIsMobile } from '../../hooks/useIsMobile';
import type { Inode } from '../../types';
import { galleryThumbnailUrl, readError } from './photoShared';
import { SmartThumbnailImage, VideoDurationBadge } from './PhotoThumbnails';
import type { PhotoAsset } from './photoShared';
import DuplicateDeleteModal from './DuplicateDeleteModal';
import EmptyState from './EmptyState';
import FaceThumbnailAvatar from './FaceThumbnailAvatar';
import InfiniteScrollSentinel from './InfiniteScrollSentinel';
import PersonMergeModal from './PersonMergeModal';
import PhotoDatePicker from './PhotoDatePicker';
import PlacesView from './PlacesView';
import { clearPlacesDetailHistory } from './placesShared';
import MapAreaPicker from './MapAreaPicker';
import type { GpsBoundsValue } from './MapAreaPicker';
import AlbumsView, { AlbumPickerModal } from './AlbumsView';
import { getAlbumIdFromUrl, setAlbumIdInUrl } from './albumShared';
import { usePhotoMultiSelect } from './usePhotoMultiSelect';
import PhotoSelectionToolbar from './PhotoSelectionToolbar';
import PeopleWorkspace from './PeopleWorkspace';

import { GALLERY_WHEEL_ZOOM_SENSITIVITY, GALLERY_ZOOM_MAX, GALLERY_ZOOM_MIN, PHOTO_PAGE_SIZE, SEMANTIC_SEARCH_LIMIT, buildGalleryColumns, clamp, dateLabel, previewPosterUrl, sortPhotoAssets, upsertPhotoAsset } from './photoGallery';
import type { AssetFilterSnapshot } from './photoGallery';
import type { PhotoUiHistoryEntry } from './photoUiHistory';
import {
  CLUSTER_QUERY_PARAM,
  PERSON_QUERY_PARAM,
  PHOTO_QUERY_PARAM,
  clearPhotoUiHistoryEntry,
  getPhotoIdFromUrl,
  getPhotoSubjectFromUrl,
  getPhotoUiHistoryEntry,
  normalizeWheelDelta,
  setPhotoIdInUrl,
  setPhotoSubjectInUrl,
  updatePhotoUiHistoryTarget,
  writePhotoUiHistoryEntry,
} from './photoUiHistory';

import type { PhotoAssetDetail, PhotoPerson, SimilarityGroup, FaceCluster } from './photoTypes';
import { visiblePhotoPersonName } from './photoTypes';

type PhotoTab = 'timeline' | 'albums' | 'people' | 'search' | 'similar' | 'places';

interface PhotoSearchResponse {
  assets?: PhotoAsset[];
  resolved_people?: PhotoPerson[];
  cluster_keys?: string[];
  // サーバーがACLフィルタ後に消費したDBオフセット。返却件数はフィルタで
  // ページサイズを下回り得るため、続きはこの値から要求する。
  next_offset?: number;
  has_more?: boolean;
}

interface PhotoSummaryResponse {
  asset_count?: number;
}

interface PhotoCameraOption {
  key: string;
  label: string;
  search_text: string;
  asset_count: number;
}

type SearchPersonFilterOption =
  | { key: 'all'; kind: 'all'; id: null; label: string; count: null; faceId: null }
  | { key: string; kind: 'person'; id: number; label: string; count: number; faceId: number | null };

type GalleryZoomAnchor = {
  itemId: number;
  clientX: number;
  clientY: number;
  relativeX: number;
  relativeY: number;
};

type PhotoEvent =
  | {
      type: 'asset_changed';
      asset_id: number;
      ino: number;
      file_uuid: string;
      virtual_path: string;
      media_type: string;
      status: string;
      reason: string;
    }
  | {
      type: 'asset_deleted';
      asset_id: number;
      ino: number;
      file_uuid: string;
      virtual_path: string;
      media_type: string;
    }
  | {
      type: 'people_changed';
      asset_id?: number | null;
      person_ids: number[];
      cluster_ids: number[];
      reason: string;
    }
  | {
      type: 'similarity_changed';
      asset_id?: number | null;
      group_id?: number | null;
      status?: string | null;
      reason: string;
    }
  | {
      type: 'scan_completed';
      scanned: number;
      indexed: number;
      queued: number;
      skipped: number;
    }
  | {
      // A directory rename/move rewrote the virtual_path of every asset below it.
      type: 'assets_moved';
      old_path: string;
      new_path: string;
      count: number;
    };

interface PhotoExplorerProps {
  onMenuClick?: () => void;
  apiBase?: string;
  shareToken?: string;
}

const PhotoExplorer: React.FC<PhotoExplorerProps> = ({ onMenuClick, apiBase = api.fs('photos'), shareToken }) => {
  const { t, i18n } = useTranslation();
  const isMobile = useIsMobile();
  const selectionToolbarAlignRight = !useIsMobile(1024);
  const apiBasePath = apiBase.replace(/\/$/, '');
  const isSharedGallery = Boolean(shareToken);
  const canEditPeople = !isSharedGallery;
  const initialPhotoSubject = isSharedGallery
    ? { personId: null, clusterId: null }
    : getPhotoSubjectFromUrl();
  const locale = i18n.resolvedLanguage || i18n.language || undefined;
  const unknownDate = t('photos.unknown.date', 'Unknown date');
  const [tab, setTab] = useState<PhotoTab>(
    () => initialPhotoSubject.personId != null || initialPhotoSubject.clusterId != null
      ? 'people'
      : (!isSharedGallery && getAlbumIdFromUrl() != null ? 'albums' : 'timeline'),
  );
  const [navigationResetToken, setNavigationResetToken] = useState(0);
  const [assets, setAssets] = useState<PhotoAsset[]>([]);
  const [assetTotalCount, setAssetTotalCount] = useState<number | null>(null);
  const [personAssets, setPersonAssets] = useState<PhotoAsset[]>([]);
  const [people, setPeople] = useState<PhotoPerson[]>([]);
  const [searchPeopleCandidates, setSearchPeopleCandidates] = useState<PhotoPerson[]>([]);
  const [clusters, setClusters] = useState<FaceCluster[]>([]);
  const [similarGroups, setSimilarGroups] = useState<SimilarityGroup[]>([]);
  const [query, setQuery] = useState('');
  const [camera, setCamera] = useState('');
  const [cameraOptions, setCameraOptions] = useState<PhotoCameraOption[]>([]);
  const [cameraInputFocused, setCameraInputFocused] = useState(false);
  const [personPickerOpen, setPersonPickerOpen] = useState(false);
  const [gpsBounds, setGpsBounds] = useState<GpsBoundsValue | null>(null);
  const [mapPickerOpen, setMapPickerOpen] = useState(false);
  // 共有ギャラリーにはセマンティック検索の API ルートが無いため、AI 検索は
  // 所有者ビュー限定 (共有側は従来のテキスト検索のみ)。
  const [aiSearch, setAiSearch] = useState(!isSharedGallery);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [selectedPersonIds, setSelectedPersonIds] = useState<number[]>([]);
  const [personMatch, setPersonMatch] = useState<'any' | 'all'>('any');
  const [selectedClusterId, setSelectedClusterId] = useState<number | ''>('');
  const [activePersonId, setActivePersonId] = useState<number | null>(initialPhotoSubject.personId);
  const [activeClusterId, setActiveClusterId] = useState<number | null>(initialPhotoSubject.clusterId);
  const [personNameDraft, setPersonNameDraft] = useState('');
  const [personNameSaving, setPersonNameSaving] = useState(false);
  const [personMergeOpen, setPersonMergeOpen] = useState(false);
  const [personMergeTargetId, setPersonMergeTargetId] = useState<number | null>(null);
  const [personMergeSearch, setPersonMergeSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingMoreAssets, setLoadingMoreAssets] = useState(false);
  const [hasMoreAssets, setHasMoreAssets] = useState(false);
  const [loadingPersonAssets, setLoadingPersonAssets] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<PhotoAssetDetail | null>(null);
  const [previewAsset, setPreviewAsset] = useState<PhotoAsset | null>(null);
  const [previewItems, setPreviewItems] = useState<PhotoAsset[]>([]);
  const [regeneratingPreviewIds, setRegeneratingPreviewIds] = useState<Set<number>>(() => new Set());
  const [duplicateDeleteGroup, setDuplicateDeleteGroup] = useState<SimilarityGroup | null>(null);
  const [duplicateKeepIds, setDuplicateKeepIds] = useState<number[]>([]);
  const [duplicateDeleting, setDuplicateDeleting] = useState(false);
  const [photoSelectionMode, setPhotoSelectionMode] = useState(false);
  const [selectedPhotoIds, setSelectedPhotoIds] = useState<Set<number>>(() => new Set());
  const [albumPickerOpen, setAlbumPickerOpen] = useState(false);
  const [galleryZoom, setGalleryZoom] = useState(0.65);
  const photoEventTimerRef = useRef<NodeJS.Timeout | null>(null);
  const pendingPhotoEventsRef = useRef<PhotoEvent[]>([]);
  const assetsNextOffsetRef = useRef(0);
  const hasMoreAssetsRef = useRef(false);
  const loadMoreLockRef = useRef(false);
  const lastAssetsKeyRef = useRef<string | null>(null);
  const assetsRequestSeqRef = useRef(0);
  const cameraOptionsRequestIdRef = useRef(0);
  const personPickerRef = useRef<HTMLDivElement | null>(null);
  const galleryScrollRef = useRef<HTMLElement | null>(null);
  const galleryZoomRef = useRef(galleryZoom);
  const pendingGalleryZoomAnchorRef = useRef<GalleryZoomAnchor | null>(null);
  const previewHistoryEntryRef = useRef<PhotoUiHistoryEntry | null>(null);
  const personHistoryEntryRef = useRef<PhotoUiHistoryEntry | null>(null);
  const unnamedClusters = clusters.filter((cluster) => !cluster.person_name);
  const summaryText = t('photos.summary', {
    assetCount: assetTotalCount ?? assets.length,
    peopleCount: people.length + unnamedClusters.length,
    groupCount: similarGroups.length,
  });

  const translateSimilarityReason = (reason: string) => t(`photos.reasons.${reason}`, reason.replace(/_/g, ' '));

  const loadPeopleAndClusters = useCallback(async () => {
    try {
      const [peopleRes, clustersRes] = await Promise.all([
        apiClient.get(`${apiBasePath}/people`),
        apiClient.get(`${apiBasePath}/face-clusters`, { params: { limit: 300 } }),
      ]);
      setPeople(Array.isArray(peopleRes.data) ? peopleRes.data : []);
      setClusters(Array.isArray(clustersRes.data) ? clustersRes.data : []);
    } catch (e: unknown) {
      setError(readError(e, t('photos.errors.loadPeople', 'Failed to load people')));
    }
  }, [apiBasePath, t]);

  const loadSimilarity = useCallback(async () => {
    try {
      const { data } = await apiClient.get(`${apiBasePath}/similarity/groups`, { params: { status: 'pending', limit: 80 } });
      setSimilarGroups(Array.isArray(data) ? data : []);
    } catch (e: unknown) {
      setError(readError(e, t('photos.errors.loadSimilarGroups', 'Failed to load similar photos')));
    }
  }, [apiBasePath, t]);

  const loadCameraOptions = useCallback(async () => {
    const requestId = ++cameraOptionsRequestIdRef.current;
    try {
      const { data } = await apiClient.get<PhotoCameraOption[]>(`${apiBasePath}/cameras`);
      if (requestId !== cameraOptionsRequestIdRef.current) return;
      setCameraOptions(Array.isArray(data) ? data : []);
    } catch {
      // Camera suggestions are optional; the text filter remains usable.
    }
  }, [apiBasePath]);

  const loadPhotoSummary = useCallback(async () => {
    try {
      const { data } = await apiClient.get<PhotoSummaryResponse>(`${apiBasePath}/summary`);
      if (typeof data?.asset_count === 'number' && Number.isFinite(data.asset_count)) {
        setAssetTotalCount(Math.max(0, Math.trunc(data.asset_count)));
      }
    } catch {
      // Keep the loaded-assets fallback when the summary endpoint is unavailable.
    }
  }, [apiBasePath]);

  const buildAssetSearchPayload = useCallback(() => {
    const payload: Record<string, unknown> = { limit: PHOTO_PAGE_SIZE };
    if (tab === 'search') {
      if (!aiSearch && query.trim()) payload.query = query.trim();
      if (camera.trim()) payload.camera = camera.trim();
      if (gpsBounds) payload.gps_bounds = gpsBounds;
      if (dateFrom) payload.date_from = dateFrom;
      if (dateTo) payload.date_to = dateTo;
      if (selectedPersonIds.length > 0) {
        payload.person_ids = selectedPersonIds;
        payload.person_match = personMatch;
      }
      if (selectedClusterId) payload.cluster_ids = [selectedClusterId];
    }
    return payload;
  }, [aiSearch, camera, dateFrom, dateTo, gpsBounds, personMatch, query, selectedClusterId, selectedPersonIds, tab]);

  const buildSemanticSearchPayload = useCallback(() => {
    const payload: Record<string, unknown> = { query: query.trim(), limit: SEMANTIC_SEARCH_LIMIT };
    if (camera.trim()) payload.camera = camera.trim();
    if (gpsBounds) payload.gps_bounds = gpsBounds;
    if (dateFrom) payload.date_from = dateFrom;
    if (dateTo) payload.date_to = dateTo;
    if (selectedPersonIds.length > 0) {
      payload.person_ids = selectedPersonIds;
      payload.person_match = personMatch;
    }
    if (selectedClusterId) payload.cluster_ids = [selectedClusterId];
    return payload;
  }, [camera, dateFrom, dateTo, gpsBounds, personMatch, query, selectedClusterId, selectedPersonIds]);

  const loadAssets = useCallback(async (force = false) => {
    const semantic = tab === 'search' && aiSearch && query.trim().length > 0;
    const payload = semantic ? buildSemanticSearchPayload() : buildAssetSearchPayload();
    // Re-renders retrigger this loader (e.g. while typing in AI mode); skip
    // the request when nothing about it changed.
    const requestKey = JSON.stringify({ semantic, payload });
    if (!force && lastAssetsKeyRef.current === requestKey) return;
    lastAssetsKeyRef.current = requestKey;
    // 応答の順序は保証されない。遅れて届いた古い応答が新しい結果を
    // 上書きしないよう、最新リクエストの応答だけを反映する。
    const requestId = ++assetsRequestSeqRef.current;
    const isStale = () => requestId !== assetsRequestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      if (semantic) {
        const { data } = await apiClient.post<{ assets?: PhotoAsset[] }>(`${apiBasePath}/semantic-search`, payload);
        if (isStale()) return;
        const batch = Array.isArray(data?.assets) ? data.assets : [];
        setAssets(batch);
        setHasMoreAssets(false);
        setSearchPeopleCandidates([]);
      } else {
        const { data } = await apiClient.post<PhotoSearchResponse>(`${apiBasePath}/assets`, payload);
        if (isStale()) return;
        const batch = Array.isArray(data?.assets) ? data.assets : [];
        // Re-sort locally on the same captured_at/modified_at fallback the
        // date labels use, so timeline grouping stays monotonic even when
        // server and client disagree on timezone interpretation.
        setAssets(sortPhotoAssets(batch));
        assetsNextOffsetRef.current = typeof data?.next_offset === 'number' ? data.next_offset : batch.length;
        setHasMoreAssets(typeof data?.has_more === 'boolean' ? data.has_more : batch.length >= PHOTO_PAGE_SIZE);
        setSearchPeopleCandidates(tab === 'search' && Array.isArray(data?.resolved_people) ? data.resolved_people : []);
      }
    } catch (e: unknown) {
      if (isStale()) return;
      lastAssetsKeyRef.current = null;
      setError(readError(
        e,
        semantic
          ? t('photos.errors.semanticSearch', 'AI search failed')
          : t('photos.errors.loadAssets', 'Failed to load photo assets'),
      ));
    } finally {
      if (!isStale()) setLoading(false);
    }
  }, [aiSearch, apiBasePath, buildAssetSearchPayload, buildSemanticSearchPayload, query, tab, t]);

  const loadMoreAssets = useCallback(async () => {
    if (loadMoreLockRef.current || !hasMoreAssetsRef.current) return;
    loadMoreLockRef.current = true;
    setLoadingMoreAssets(true);
    // ページ要求中にフィルタが変わって loadAssets が走ったら、この応答は
    // 旧フィルタの結果なので捨てる。
    const requestId = assetsRequestSeqRef.current;
    try {
      const payload = buildAssetSearchPayload();
      payload.offset = assetsNextOffsetRef.current;
      const { data } = await apiClient.post<PhotoSearchResponse>(`${apiBasePath}/assets`, payload);
      if (requestId !== assetsRequestSeqRef.current) return;
      const batch = Array.isArray(data?.assets) ? data.assets : [];
      assetsNextOffsetRef.current = typeof data?.next_offset === 'number'
        ? data.next_offset
        : assetsNextOffsetRef.current + batch.length;
      setHasMoreAssets(typeof data?.has_more === 'boolean' ? data.has_more : batch.length >= PHOTO_PAGE_SIZE);
      if (batch.length > 0) {
        setAssets((prev) => {
          const seen = new Set(prev.map((asset) => asset.id));
          const fresh = batch.filter((asset) => !seen.has(asset.id));
          return fresh.length > 0 ? sortPhotoAssets([...prev, ...fresh]) : prev;
        });
      }
    } catch (e: unknown) {
      if (requestId !== assetsRequestSeqRef.current) return;
      setError(readError(e, t('photos.errors.loadAssets', 'Failed to load photo assets')));
    } finally {
      setLoadingMoreAssets(false);
      loadMoreLockRef.current = false;
    }
  }, [apiBasePath, buildAssetSearchPayload, t]);

  const loadPersonAssets = useCallback(async (personId: number) => {
    setLoadingPersonAssets(true);
    setError(null);
    try {
      const { data } = await apiClient.post(`${apiBasePath}/assets`, {
        limit: 300,
        person_ids: [personId],
      });
      setPersonAssets(Array.isArray(data?.assets) ? data.assets : []);
    } catch (e: unknown) {
      setError(readError(e, t('photos.errors.loadAssets', 'Failed to load photo assets')));
    } finally {
      setLoadingPersonAssets(false);
    }
  }, [apiBasePath, t]);

  const blurActiveElement = useCallback(() => {
    const activeElement = document.activeElement;
    if (
      activeElement instanceof HTMLElement
      && activeElement !== document.body
      && activeElement !== document.documentElement
    ) {
      activeElement.blur();
    }
  }, []);

  const loadClusterAssets = useCallback(async (clusterId: number) => {
    setLoadingPersonAssets(true);
    setError(null);
    try {
      const { data } = await apiClient.post(`${apiBasePath}/assets`, {
        limit: 300,
        cluster_ids: [clusterId],
      });
      setPersonAssets(Array.isArray(data?.assets) ? data.assets : []);
    } catch (e: unknown) {
      setError(readError(e, t('photos.errors.loadAssets', 'Failed to load photo assets')));
    } finally {
      setLoadingPersonAssets(false);
    }
  }, [apiBasePath, t]);

  useEffect(() => {
    hasMoreAssetsRef.current = hasMoreAssets;
  }, [hasMoreAssets]);

  useEffect(() => {
    loadPeopleAndClusters();
    loadSimilarity();
    loadCameraOptions();
    loadPhotoSummary();
  }, [loadCameraOptions, loadPeopleAndClusters, loadPhotoSummary, loadSimilarity]);

  useEffect(() => {
    if (activePersonId !== null || activeClusterId !== null) return;
    if (tab === 'places' || tab === 'albums') return;
    loadAssets();
  }, [activeClusterId, activePersonId, loadAssets, tab]);

  useEffect(() => {
    setPhotoSelectionMode(false);
    setSelectedPhotoIds(new Set());
    setAlbumPickerOpen(false);
  }, [tab]);

  useEffect(() => {
    if (activePersonId !== null) {
      void loadPersonAssets(activePersonId);
      return;
    }
    if (activeClusterId !== null) {
      void loadClusterAssets(activeClusterId);
      return;
    }
    if (activePersonId === null && activeClusterId === null) {
      setPersonAssets([]);
    }
  }, [activeClusterId, activePersonId, loadClusterAssets, loadPersonAssets]);

  const openDetail = useCallback(async (asset: PhotoAsset): Promise<PhotoAssetDetail | null> => {
    setError(null);
    try {
      const { data } = await apiClient.get(`${apiBasePath}/assets/${asset.id}`);
      setDetail(data);
      return data;
    } catch (e: unknown) {
      setError(readError(e, t('photos.errors.loadDetail', 'Failed to load photo detail')));
      return null;
    }
  }, [apiBasePath, t]);

  const openFullPreview = (asset: PhotoAsset, items: PhotoAsset[] = [asset]) => {
    blurActiveElement();
    const currentEntry = getPhotoUiHistoryEntry();
    if (currentEntry?.kind === 'preview' && currentEntry.pathname === window.location.pathname) {
      previewHistoryEntryRef.current = currentEntry;
    }
    const alreadyHasPreviewHistory = currentEntry?.kind === 'preview'
      && currentEntry.pathname === window.location.pathname
      && currentEntry.id === previewHistoryEntryRef.current?.id;
    if (!alreadyHasPreviewHistory) {
      const previewUrl = new URL(window.location.href);
      if (!isSharedGallery) {
        previewUrl.searchParams.set(PHOTO_QUERY_PARAM, String(asset.id));
      }
      previewHistoryEntryRef.current = writePhotoUiHistoryEntry(
        'pushState',
        'preview',
        String(asset.id),
        previewUrl,
      );
    }
    setDetail(null);
    setPreviewItems(items.length > 0 ? items : [asset]);
    setPreviewAsset(asset);
    void openDetail(asset);
  };

  const closeFullPreview = useCallback(() => {
    setPreviewAsset(null);
    setPreviewItems([]);
    setDetail(null);
  }, []);

  const requestCloseFullPreview = useCallback(() => {
    const historyEntry = previewHistoryEntryRef.current;
    const currentEntry = getPhotoUiHistoryEntry();
    if (historyEntry && currentEntry?.id === historyEntry.id) {
      window.history.back();
      return;
    }
    previewHistoryEntryRef.current = null;
    closeFullPreview();
    if (!isSharedGallery) setPhotoIdInUrl(null);
  }, [closeFullPreview, isSharedGallery]);

  const openPhotoSubjectFromPreview = useCallback((personId: number | null, clusterId: number | null) => {
    if (personId == null && clusterId == null) return;
    const subjectUrl = new URL(window.location.href);
    subjectUrl.searchParams.delete(PHOTO_QUERY_PARAM);
    if (!isSharedGallery) {
      if (personId != null) {
        subjectUrl.searchParams.set(PERSON_QUERY_PARAM, String(personId));
        subjectUrl.searchParams.delete(CLUSTER_QUERY_PARAM);
      } else if (clusterId != null) {
        subjectUrl.searchParams.delete(PERSON_QUERY_PARAM);
        subjectUrl.searchParams.set(CLUSTER_QUERY_PARAM, String(clusterId));
      }
    }
    previewHistoryEntryRef.current = null;
    personHistoryEntryRef.current = writePhotoUiHistoryEntry(
      'replaceState',
      'person',
      personId != null ? `person:${personId}` : `cluster:${clusterId}`,
      subjectUrl,
    );
    closeFullPreview();
    setActivePersonId(personId);
    setActiveClusterId(personId == null ? clusterId : null);
    setDetail(null);
    setPersonMergeOpen(false);
    setTab('people');
  }, [closeFullPreview, isSharedGallery]);

  // URL の ?photo= からの復元 (マウント時/popstate 時) に使う
  const openPhotoById = useCallback(async (assetId: number) => {
    try {
      const { data } = await apiClient.get<PhotoAssetDetail>(`${apiBasePath}/assets/${assetId}`);
      blurActiveElement();
      setDetail(data);
      setPreviewItems([data.asset]);
      setPreviewAsset(data.asset);
      return true;
    } catch {
      return false;
    }
  }, [apiBasePath, blurActiveElement]);

  // ?photo= の URL 同期。復元が終わるまでは書き込みを止めて、
  // マウント直後に previewAsset=null でパラメータを消してしまわないようにする。
  const photoUrlSyncReady = useRef(isSharedGallery);
  const previewAssetIdRef = useRef<number | null>(null);

  useEffect(() => {
    const target = activePersonId != null
      ? `person:${activePersonId}`
      : activeClusterId != null
        ? `cluster:${activeClusterId}`
        : null;
    const currentEntry = getPhotoUiHistoryEntry();
    if (
      target
      && currentEntry?.kind === 'person'
      && currentEntry.id === personHistoryEntryRef.current?.id
    ) {
      updatePhotoUiHistoryTarget('person', target);
    }
    if (!isSharedGallery) setPhotoSubjectInUrl(activePersonId, activeClusterId);
  }, [activeClusterId, activePersonId, isSharedGallery]);

  useEffect(() => {
    previewAssetIdRef.current = previewAsset?.id ?? null;
    const currentEntry = getPhotoUiHistoryEntry();
    if (
      previewAsset
      && currentEntry?.kind === 'preview'
      && currentEntry.id === previewHistoryEntryRef.current?.id
    ) {
      updatePhotoUiHistoryTarget('preview', String(previewAsset.id));
    }
    if (isSharedGallery || !photoUrlSyncReady.current) return;
    setPhotoIdInUrl(previewAsset?.id ?? null);
  }, [previewAsset, isSharedGallery]);

  useEffect(() => {
    const restore = async () => {
      const initialEntry = getPhotoUiHistoryEntry();
      if (initialEntry?.kind === 'preview') previewHistoryEntryRef.current = initialEntry;
      if (initialEntry?.kind === 'person') personHistoryEntryRef.current = initialEntry;

      if (isSharedGallery && initialEntry?.kind === 'person') {
        const [kind, rawId] = initialEntry.target.split(':', 2);
        const id = Number(rawId);
        if (Number.isSafeInteger(id) && id > 0) {
          setActivePersonId(kind === 'person' ? id : null);
          setActiveClusterId(kind === 'cluster' ? id : null);
          setTab('people');
        }
      }

      const markerAssetId = initialEntry?.kind === 'preview' ? Number(initialEntry.target) : null;
      const assetId = isSharedGallery
        ? Number.isSafeInteger(markerAssetId) && markerAssetId! > 0 ? markerAssetId : null
        : getPhotoIdFromUrl();
      if (assetId != null && !(await openPhotoById(assetId))) {
        if (!isSharedGallery) setPhotoIdInUrl(null);
      }
      photoUrlSyncReady.current = true;
    };
    void restore();

    const onPopState = () => {
      const currentEntry = getPhotoUiHistoryEntry();
      const currentPhotoEntry = currentEntry?.pathname === window.location.pathname ? currentEntry : null;

      if (!isSharedGallery) {
        const { personId, clusterId } = getPhotoSubjectFromUrl();
        setActivePersonId(personId);
        setActiveClusterId(clusterId);
        setDetail(null);
        setPersonMergeOpen(false);
        if (personId != null || clusterId != null) setTab('people');
      } else if (currentPhotoEntry?.kind === 'person') {
        const [kind, rawId] = currentPhotoEntry.target.split(':', 2);
        const id = Number(rawId);
        if (Number.isSafeInteger(id) && id > 0) {
          setActivePersonId(kind === 'person' ? id : null);
          setActiveClusterId(kind === 'cluster' ? id : null);
          setDetail(null);
          setPersonMergeOpen(false);
          setTab('people');
        }
      } else if (currentPhotoEntry?.kind !== 'preview') {
        setActivePersonId(null);
        setActiveClusterId(null);
        setDetail(null);
        setPersonMergeOpen(false);
      }

      if (currentPhotoEntry?.kind === 'person') {
        personHistoryEntryRef.current = currentPhotoEntry;
      } else if (currentPhotoEntry?.kind !== 'preview') {
        personHistoryEntryRef.current = null;
      }

      const markerAssetId = currentPhotoEntry?.kind === 'preview'
        ? Number(currentPhotoEntry.target)
        : null;
      const assetId = isSharedGallery
        ? Number.isSafeInteger(markerAssetId) && markerAssetId! > 0 ? markerAssetId : null
        : getPhotoIdFromUrl();
      if (currentPhotoEntry?.kind === 'preview') {
        previewHistoryEntryRef.current = currentPhotoEntry;
      } else {
        previewHistoryEntryRef.current = null;
      }
      if (assetId == null) {
        if (previewAssetIdRef.current != null) closeFullPreview();
      } else if (previewAssetIdRef.current !== assetId) {
        void openPhotoById(assetId);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [isSharedGallery, openPhotoById, closeFullPreview]);

  const replaceVisibleAsset = useCallback((updated: PhotoAsset) => {
    const replace = (items: PhotoAsset[]) => items.map((item) => (
      item.id === updated.id ? { ...item, ...updated } : item
    ));
    setAssets(replace);
    setPersonAssets(replace);
    setPreviewItems(replace);
    setPreviewAsset((current) => current?.id === updated.id ? { ...current, ...updated } : current);
    setDetail((current) => current?.asset.id === updated.id
      ? { ...current, asset: { ...current.asset, ...updated } }
      : current);
  }, []);

  const regeneratePreview = useCallback(async (asset: PhotoAsset, event?: React.MouseEvent) => {
    event?.preventDefault();
    event?.stopPropagation();
    setError(null);
    setRegeneratingPreviewIds((prev) => new Set(prev).add(asset.id));
    replaceVisibleAsset({ ...asset, derivative_status: 'generating', derivative_error: null });
    try {
      const { data } = await apiClient.post<PhotoAsset>(`${apiBasePath}/assets/${asset.id}/preview/regenerate`);
      replaceVisibleAsset(data);
    } catch (e: unknown) {
      const message = readError(e, t('photos.errors.regeneratePreview', 'Failed to regenerate preview'));
      replaceVisibleAsset({ ...asset, derivative_status: 'error', derivative_error: message });
      setError(message);
    } finally {
      setRegeneratingPreviewIds((prev) => {
        const next = new Set(prev);
        next.delete(asset.id);
        return next;
      });
    }
  }, [apiBasePath, replaceVisibleAsset, t]);

  const previewDerivativeOverlay = (asset: PhotoAsset) => {
    const status = asset.derivative_status || '';
    const busy = regeneratingPreviewIds.has(asset.id) || status === 'generating';
    const failed = status === 'error' || status === 'missing';
    if (!busy && !failed) return null;

    if (busy) {
      return (
        <span
          title={t('photos.preview.generating', 'Generating preview')}
          style={{
            position: 'absolute',
            right: 8,
            top: 8,
            width: 28,
            height: 28,
            borderRadius: '6px',
            background: 'rgba(0,0,0,0.58)',
            border: '1px solid var(--border-strong)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#fff',
          }}
        >
          <Loader2 size={15} className="animate-spin" />
        </span>
      );
    }

    return (
      <button
        type="button"
        onClick={(event) => void regeneratePreview(asset, event)}
        title={asset.derivative_error || t('photos.preview.retry', 'Regenerate preview')}
        style={{
          position: 'absolute',
          right: 8,
          top: 8,
          width: 28,
          height: 28,
          borderRadius: '6px',
          background: 'rgba(127,29,29,0.82)',
          border: '1px solid rgba(252,165,165,0.55)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: '#fff',
          cursor: 'pointer',
        }}
      >
        <RefreshCw size={14} />
      </button>
    );
  };

  const previewIndex = useMemo(() => {
    if (!previewAsset) return -1;
    return previewItems.findIndex((asset) => asset.id === previewAsset.id);
  }, [previewAsset, previewItems]);

  const hasPreviewPrev = previewIndex > 0;
  const hasPreviewNext = previewIndex !== -1 && previewIndex < previewItems.length - 1;

  const movePreview = useCallback((offset: -1 | 1) => {
    if (previewIndex === -1) return;
    const nextIndex = previewIndex + offset;
    const nextAsset = previewItems[nextIndex];
    if (!nextAsset) return;
    setDetail(null);
    setPreviewAsset(nextAsset);
    void openDetail(nextAsset);
  }, [openDetail, previewIndex, previewItems]);

  const previewInode = useMemo<Inode | undefined>(() => {
    if (!previewAsset) return undefined;
    return {
      id: previewAsset.ino as any,
      parent_id: 0,
      name: previewAsset.filename,
      kind: 'File',
      size: previewAsset.size || 0,
      mtime: previewAsset.modified_at
        ? new Date(previewAsset.modified_at * 1000).toISOString()
        : (previewAsset.captured_at || ''),
      file_uuid: previewAsset.file_uuid,
      acl: { entries: {}, inherit: true, inherit_owner: true },
      owner_uid: 0,
      owner_gid: 0,
      mode: 0,
      mime: previewAsset.mime,
      mime_type: previewAsset.mime,
      thumbnail_url: previewPosterUrl(previewAsset),
      content_url: previewAsset.content_url,
      preview_url: previewAsset.preview_url,
    };
  }, [previewAsset]);

  const previewOverlay = previewAsset ? (
    <FullPreviewOverlay
      file={previewInode}
      fileUuid={previewAsset.file_uuid}
      filename={previewAsset.filename}
      photoDetail={detail?.asset.id === previewAsset.id
        ? detail
        : { asset: previewAsset, faces: [] }}
      onClose={requestCloseFullPreview}
      onPhotoFaceSelect={openPhotoSubjectFromPreview}
      photoApiBase={apiBasePath}
      onPhotoFacesChanged={loadPeopleAndClusters}
      onPrev={hasPreviewPrev ? () => movePreview(-1) : undefined}
      onNext={hasPreviewNext ? () => movePreview(1) : undefined}
      hasPrev={hasPreviewPrev}
      hasNext={hasPreviewNext}
      shareToken={shareToken}
      shareSubPath={previewAsset.share_path || previewAsset.virtual_path.replace(/^\/+/, '')}
    />
  ) : null;

  const openDuplicateDelete = (group: SimilarityGroup) => {
    setDuplicateDeleteGroup(group);
    setDuplicateKeepIds(group.items.map((item) => item.asset.id));
    setDuplicateDeleting(false);
  };

  const closeDuplicateDelete = () => {
    if (duplicateDeleting) return;
    setDuplicateDeleteGroup(null);
    setDuplicateKeepIds([]);
  };

  const toggleDuplicateKeep = (assetId: number) => {
    setDuplicateKeepIds((prev) => (
      prev.includes(assetId)
        ? prev.filter((id) => id !== assetId)
        : [...prev, assetId]
    ));
  };

  const deleteDuplicateSelection = async () => {
    if (!duplicateDeleteGroup || duplicateDeleting) return;
    const keep = new Set(duplicateKeepIds);
    const targets = duplicateDeleteGroup.items
      .map((item) => item.asset)
      .filter((asset) => !keep.has(asset.id));
    if (targets.length === 0 || keep.size === 0) return;
    try {
      setDuplicateDeleting(true);
      await Promise.all(targets.map((asset) => apiClient.delete(api.fs(`fs/files/${asset.ino}`))));
      const deletedAssetIds = new Set(targets.map((asset) => asset.id));
      const deletedInos = new Set(targets.map((asset) => asset.ino));
      const removeDeleted = (group: SimilarityGroup) => ({
        ...group,
        items: group.items.filter((item) => !deletedAssetIds.has(item.asset.id) && !deletedInos.has(item.asset.ino)),
      });
      setSimilarGroups((prev) => prev.map(removeDeleted).filter((group) => group.items.length >= 2));
      setDuplicateDeleteGroup(null);
      setDuplicateKeepIds([]);
      await Promise.all([loadAssets(true), loadSimilarity(), loadPeopleAndClusters()]);
      setSimilarGroups((prev) => prev.map(removeDeleted).filter((group) => group.items.length >= 2));
    } catch (e: unknown) {
      setError(readError(e, t('photos.errors.deleteDuplicates', 'Failed to delete duplicate photos')));
    } finally {
      setDuplicateDeleting(false);
    }
  };

  const openPersonSubject = (personId: number | null, clusterId: number | null) => {
    setPhotoSelectionMode(false);
    setSelectedPhotoIds(new Set());
    const target = personId != null ? `person:${personId}` : `cluster:${clusterId}`;
    const currentEntry = getPhotoUiHistoryEntry();
    if (currentEntry?.kind === 'person' && currentEntry.target === target) {
      personHistoryEntryRef.current = currentEntry;
    } else {
      const subjectUrl = new URL(window.location.href);
      subjectUrl.searchParams.delete(PHOTO_QUERY_PARAM);
      if (!isSharedGallery) {
        if (personId != null) {
          subjectUrl.searchParams.set(PERSON_QUERY_PARAM, String(personId));
          subjectUrl.searchParams.delete(CLUSTER_QUERY_PARAM);
        } else if (clusterId != null) {
          subjectUrl.searchParams.delete(PERSON_QUERY_PARAM);
          subjectUrl.searchParams.set(CLUSTER_QUERY_PARAM, String(clusterId));
        }
      }
      personHistoryEntryRef.current = writePhotoUiHistoryEntry('pushState', 'person', target, subjectUrl);
    }
    setActivePersonId(personId);
    setActiveClusterId(personId == null ? clusterId : null);
    setDetail(null);
    setPersonMergeOpen(false);
    setTab('people');
  };

  const openPersonView = (person: PhotoPerson) => {
    openPersonSubject(person.id, null);
  };

  const openClusterAssets = (clusterId: number) => {
    const cluster = clusters.find((candidate) => candidate.id === clusterId);
    if (cluster?.person_id) {
      const linkedPerson = people.find((person) => person.id === cluster.person_id);
      if (linkedPerson) {
        openPersonView(linkedPerson);
        return;
      }
    }
    openPersonSubject(null, clusterId);
  };

  const getPersonAvatarFaceId = (person: PhotoPerson) => {
    if (person.representative_face_id) return person.representative_face_id;
    const candidateClusterIds = [person.primary_cluster_id, ...person.cluster_ids];
    for (const clusterId of candidateClusterIds) {
      if (clusterId == null) continue;
      const cluster = clusters.find((candidate) => candidate.id === clusterId);
      if (cluster?.representative_face_id) return cluster.representative_face_id;
    }
    const fallbackCluster = clusters.find(
      (candidate) => candidate.person_id === person.id && candidate.representative_face_id,
    );
    return fallbackCluster?.representative_face_id ?? null;
  };

  const activePerson = useMemo(
    () => (activePersonId ? people.find((person) => person.id === activePersonId) ?? null : null),
    [activePersonId, people],
  );
  const activeCluster = useMemo(
    () => (activeClusterId ? clusters.find((cluster) => cluster.id === activeClusterId) ?? null : null),
    [activeClusterId, clusters],
  );
  const activeFocusPerson = useMemo<PhotoPerson | null>(() => {
    if (activePerson) return activePerson;
    if (!activeCluster) return null;
    return {
      id: -activeCluster.id,
      display_name: activeCluster.person_name ?? activeCluster.cluster_key,
      is_unnamed: !activeCluster.person_name,
      aliases: activeCluster.person_name ? [activeCluster.cluster_key] : [],
      primary_cluster_id: activeCluster.id,
      cluster_ids: [activeCluster.id],
      cluster_keys: [activeCluster.cluster_key],
      asset_count: activeCluster.asset_count,
      face_count: activeCluster.face_count,
    };
  }, [activeCluster, activePerson]);
  const activeFocusType: 'person' | 'cluster' | null = activePerson ? 'person' : activeCluster ? 'cluster' : null;

  useEffect(() => {
    if (activePerson) {
      setPersonNameDraft(visiblePhotoPersonName(activePerson));
      return;
    }
    if (activeCluster) {
      setPersonNameDraft(activeCluster.person_name ?? '');
      return;
    }
    setPersonNameDraft('');
  }, [activeCluster, activePerson]);

  useEffect(() => {
    if (!personPickerOpen) return undefined;
    const closeOnPointerDown = (event: PointerEvent) => {
      const node = personPickerRef.current;
      if (node && !node.contains(event.target as Node)) {
        setPersonPickerOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPersonPickerOpen(false);
    };
    document.addEventListener('pointerdown', closeOnPointerDown);
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnPointerDown);
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [personPickerOpen]);

  const assetFilterSnapshot = useMemo<AssetFilterSnapshot>(() => ({
    query: tab === 'search' && !aiSearch ? query : '',
    camera: tab === 'search' ? camera : '',
    gpsBounds: tab === 'search' ? gpsBounds : null,
    dateFrom: tab === 'search' ? dateFrom : '',
    dateTo: tab === 'search' ? dateTo : '',
    selectedClusterId: tab === 'search' ? selectedClusterId : '',
  }), [aiSearch, camera, dateFrom, dateTo, gpsBounds, query, selectedClusterId, tab]);

  const photoEventQuery = useMemo(() => {
    const params = new URLSearchParams();
    const inFocusedPeopleView = activePersonId !== null || activeClusterId !== null;
    params.set('tab', inFocusedPeopleView ? 'people' : tab);
    const personScope = activePersonId ?? (tab === 'search' && selectedPersonIds.length === 1 ? selectedPersonIds[0] : null);
    const clusterScope = activeClusterId ?? (tab === 'search' ? (selectedClusterId || null) : null);
    if (personScope !== null) params.set('person_id', String(personScope));
    if (clusterScope !== null) params.set('cluster_id', String(clusterScope));
    return params.toString();
  }, [activeClusterId, activePersonId, selectedClusterId, selectedPersonIds, tab]);

  const handlePhotoEvents = useCallback((events: PhotoEvent[]) => {
    const changedAssetIds = new Set<number>();
    const deletedAssetIds = new Set<number>();
    const deletedInos = new Set<number>();
    let needsPeople = false;
    let needsSimilarity = false;
    let needsAssetsReload = false;
    let needsFocusedAssetsReload = false;
    let needsCameraOptionsReload = false;
    let needsSummaryReload = false;

    for (const event of events) {
      switch (event.type) {
        case 'scan_completed':
          needsAssetsReload = activePersonId === null && activeClusterId === null;
          needsCameraOptionsReload = true;
          needsSummaryReload = true;
          needsPeople = tab === 'people';
          needsSimilarity = tab === 'similar';
          break;
        case 'asset_changed':
          if (selectedPersonIds.length > 0) {
            needsAssetsReload = true;
          } else {
            changedAssetIds.add(event.asset_id);
          }
          needsCameraOptionsReload = true;
          needsSummaryReload = true;
          break;
        case 'assets_moved':
          // Paths of many assets changed at once; reload the listing rather
          // than patching each asset.
          needsAssetsReload = true;
          needsFocusedAssetsReload = activePersonId !== null || activeClusterId !== null;
          needsSummaryReload = true;
          break;
        case 'asset_deleted':
          deletedAssetIds.add(event.asset_id);
          deletedInos.add(event.ino);
          needsCameraOptionsReload = true;
          needsSummaryReload = true;
          needsPeople = true;
          needsSimilarity = true;
          needsAssetsReload = activePersonId === null && activeClusterId === null;
          needsFocusedAssetsReload = activePersonId !== null || activeClusterId !== null;
          break;
        case 'people_changed':
          needsPeople = true;
          if (selectedPersonIds.length > 0 || selectedClusterId) needsAssetsReload = true;
          if (activePersonId !== null || activeClusterId !== null) needsFocusedAssetsReload = true;
          break;
        case 'similarity_changed':
          needsSimilarity = true;
          break;
        default:
          break;
      }
    }

    if (deletedAssetIds.size > 0 || deletedInos.size > 0) {
      const keep = (asset: PhotoAsset) => !deletedAssetIds.has(asset.id) && !deletedInos.has(asset.ino);
      setAssets((prev) => prev.filter(keep));
      setPersonAssets((prev) => prev.filter(keep));
      setDetail((prev) => (prev && keep(prev.asset) ? prev : null));
      setPreviewAsset((prev) => (prev && keep(prev) ? prev : null));
    }

    if (changedAssetIds.size > 0 && !needsAssetsReload && !needsFocusedAssetsReload) {
      void (async () => {
        const details = await Promise.all(
          Array.from(changedAssetIds).map(async (assetId) => {
            try {
              const { data } = await apiClient.get(`${apiBasePath}/assets/${assetId}`);
              return data as PhotoAssetDetail;
            } catch (e: unknown) {
              if (isApiError(e) && e.status === 404) {
                setAssets((prev) => prev.filter((asset) => asset.id !== assetId));
                setPersonAssets((prev) => prev.filter((asset) => asset.id !== assetId));
              } else {
                console.warn('Failed to refresh photo asset:', e);
              }
              return null;
            }
          }),
        );
        const updatedDetails = details.filter((item): item is PhotoAssetDetail => item !== null);
        if (updatedDetails.length === 0) return;
        const updatedAssets = updatedDetails.map((item) => item.asset);
        setAssets((prev) => updatedAssets.reduce((next, asset) => upsertPhotoAsset(next, asset, assetFilterSnapshot), prev));
        if (activePersonId !== null || activeClusterId !== null) {
          setPersonAssets((prev) => updatedAssets.reduce((next, asset) => upsertPhotoAsset(next, asset, undefined, true), prev));
        }
        setDetail((prev) => {
          if (!prev) return prev;
          return updatedDetails.find((item) => item.asset.id === prev.asset.id) ?? prev;
        });
        setPreviewAsset((prev) => {
          if (!prev) return prev;
          return updatedAssets.find((asset) => asset.id === prev.id) ?? prev;
        });
      })();
    }

    if (needsPeople) void loadPeopleAndClusters();
    if (needsSimilarity) void loadSimilarity();
    if (needsAssetsReload && activePersonId === null && activeClusterId === null) void loadAssets(true);
    if (needsFocusedAssetsReload) {
      if (activePersonId !== null) void loadPersonAssets(activePersonId);
      if (activeClusterId !== null) void loadClusterAssets(activeClusterId);
    }
    if (needsCameraOptionsReload) void loadCameraOptions();
    if (needsSummaryReload) void loadPhotoSummary();
  }, [
    activeClusterId,
    activePersonId,
    apiBasePath,
    assetFilterSnapshot,
    loadAssets,
    loadCameraOptions,
    loadClusterAssets,
    loadPeopleAndClusters,
    loadPersonAssets,
    loadPhotoSummary,
    loadSimilarity,
    selectedClusterId,
    selectedPersonIds,
    tab,
  ]);

  useEffect(() => {
    const url = photoEventQuery ? `${apiBasePath}/events?${photoEventQuery}` : `${apiBasePath}/events`;
    const eventSource = new EventSource(url, { withCredentials: true });

    eventSource.onmessage = (event) => {
      try {
        const photoEvent = JSON.parse(event.data) as PhotoEvent;
        pendingPhotoEventsRef.current.push(photoEvent);
        if (photoEventTimerRef.current) clearTimeout(photoEventTimerRef.current);
        photoEventTimerRef.current = setTimeout(() => {
          const pending = pendingPhotoEventsRef.current;
          pendingPhotoEventsRef.current = [];
          if (pending.length > 0) handlePhotoEvents(pending);
        }, 300);
      } catch (err) {
        console.error('Failed to parse photo event:', err);
      }
    };

    eventSource.onerror = (err) => {
      console.error('Photo SSE error:', err);
    };

    return () => {
      eventSource.close();
      if (photoEventTimerRef.current) clearTimeout(photoEventTimerRef.current);
      photoEventTimerRef.current = null;
      pendingPhotoEventsRef.current = [];
    };
  }, [apiBasePath, handlePhotoEvents, photoEventQuery]);

  useEffect(() => {
    galleryZoomRef.current = galleryZoom;
  }, [galleryZoom]);

  useLayoutEffect(() => {
    const container = galleryScrollRef.current;
    const anchor = pendingGalleryZoomAnchorRef.current;
    if (!container || !anchor) return;

    const tile = container.querySelector<HTMLElement>(`[data-photo-gallery-item="${anchor.itemId}"]`);
    if (!tile) {
      pendingGalleryZoomAnchorRef.current = null;
      return;
    }

    const rect = tile.getBoundingClientRect();
    const desiredLeft = anchor.clientX - (anchor.relativeX * rect.width);
    const desiredTop = anchor.clientY - (anchor.relativeY * rect.height);
    const maxScrollLeft = Math.max(0, container.scrollWidth - container.clientWidth);
    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);

    const nextScrollLeft = clamp(container.scrollLeft + (rect.left - desiredLeft), 0, maxScrollLeft);
    const nextScrollTop = clamp(container.scrollTop + (rect.top - desiredTop), 0, maxScrollTop);

    if (Math.abs(nextScrollLeft - container.scrollLeft) > 0.5) {
      container.scrollLeft = nextScrollLeft;
    }
    if (Math.abs(nextScrollTop - container.scrollTop) > 0.5) {
      container.scrollTop = nextScrollTop;
    }

    pendingGalleryZoomAnchorRef.current = null;
  }, [galleryZoom]);

  const isInteractiveGalleryTarget = useCallback((target: EventTarget | null) => {
    if (!(target instanceof Element)) return false;
    // Photo tiles and people cards are the zoomable surface itself, even though
    // they behave as buttons. Controls layered on top of tiles (e.g. the
    // preview-retry button) stay interactive.
    return Boolean(
      target.closest(
        'input, textarea, select, a, [contenteditable="true"], button:not([data-photo-gallery-item]), [role="button"]:not([data-photo-gallery-item])',
      ),
    );
  }, []);

  const buildGalleryAnchor = useCallback((clientX: number, clientY: number): GalleryZoomAnchor | null => {
    const container = galleryScrollRef.current;
    if (!container || typeof document === 'undefined') return null;

    const hit = document.elementsFromPoint(clientX, clientY).find((element): element is HTMLElement => (
      element instanceof HTMLElement && Boolean(element.closest('[data-photo-gallery-item]'))
    ));
    let tile = (hit?.closest('[data-photo-gallery-item]') as HTMLElement | null) ?? null;

    if (!tile) {
      const containerRect = container.getBoundingClientRect();
      let closestDistance = Number.POSITIVE_INFINITY;
      for (const candidate of Array.from(container.querySelectorAll<HTMLElement>('[data-photo-gallery-item]'))) {
        const rect = candidate.getBoundingClientRect();
        if (
          rect.right < containerRect.left - 24 ||
          rect.left > containerRect.right + 24 ||
          rect.bottom < containerRect.top - 24 ||
          rect.top > containerRect.bottom + 24
        ) {
          continue;
        }

        const candidateX = rect.left + (rect.width / 2);
        const candidateY = rect.top + (rect.height / 2);
        const distance = ((candidateX - clientX) ** 2) + ((candidateY - clientY) ** 2);
        if (distance < closestDistance) {
          closestDistance = distance;
          tile = candidate;
        }
      }
    }

    if (!tile || !container.contains(tile)) return null;

    const itemId = Number(tile.dataset.photoGalleryItem);
    if (!Number.isFinite(itemId)) return null;

    const rect = tile.getBoundingClientRect();
    return {
      itemId,
      clientX,
      clientY,
      relativeX: rect.width > 0 ? clamp((clientX - rect.left) / rect.width, 0, 1) : 0.5,
      relativeY: rect.height > 0 ? clamp((clientY - rect.top) / rect.height, 0, 1) : 0.5,
    };
  }, []);

  const queueGalleryZoom = useCallback((targetZoom: number, anchor: GalleryZoomAnchor | null) => {
    const nextZoom = clamp(targetZoom, GALLERY_ZOOM_MIN, GALLERY_ZOOM_MAX);
    const currentZoom = galleryZoomRef.current;
    if (Math.abs(nextZoom - currentZoom) < 0.0001) {
      return false;
    }

    galleryZoomRef.current = nextZoom;
    if (anchor) {
      pendingGalleryZoomAnchorRef.current = anchor;
    }
    setGalleryZoom(nextZoom);
    return true;
  }, []);

  const handleGalleryWheel = useCallback((event: WheelEvent) => {
    if (!event.shiftKey && !event.ctrlKey && !event.metaKey) return;

    event.preventDefault();
    if (isInteractiveGalleryTarget(event.target)) return;

    const anchor = buildGalleryAnchor(event.clientX, event.clientY);
    const normalizedDelta = normalizeWheelDelta(event);
    if (!Number.isFinite(normalizedDelta) || normalizedDelta === 0) return;

    const factor = Math.exp(-normalizedDelta * GALLERY_WHEEL_ZOOM_SENSITIVITY);
    queueGalleryZoom(galleryZoomRef.current * factor, anchor);
  }, [buildGalleryAnchor, isInteractiveGalleryTarget, queueGalleryZoom]);

  useEffect(() => {
    const container = galleryScrollRef.current;
    if (!container) return undefined;

    let pinchActive = false;
    let pinchStartDistance = 0;
    let pinchStartZoom = galleryZoomRef.current;

    const handleTouchStart = (event: TouchEvent) => {
      if (isInteractiveGalleryTarget(event.target)) return;
      if (event.touches.length < 2) return;

      const [firstTouch, secondTouch] = Array.from(event.touches).slice(0, 2);
      const distance = Math.hypot(
        secondTouch.clientX - firstTouch.clientX,
        secondTouch.clientY - firstTouch.clientY,
      );
      if (distance <= 0) return;

      pinchActive = true;
      pinchStartDistance = distance;
      pinchStartZoom = galleryZoomRef.current;
      const centerX = (firstTouch.clientX + secondTouch.clientX) / 2;
      const centerY = (firstTouch.clientY + secondTouch.clientY) / 2;
      const anchor = buildGalleryAnchor(centerX, centerY);
      if (anchor) {
        pendingGalleryZoomAnchorRef.current = anchor;
      }
      event.preventDefault();
    };

    const handleTouchMove = (event: TouchEvent) => {
      if (!pinchActive) return;
      if (event.touches.length < 2) {
        pinchActive = false;
        return;
      }

      const [firstTouch, secondTouch] = Array.from(event.touches).slice(0, 2);
      const distance = Math.hypot(
        secondTouch.clientX - firstTouch.clientX,
        secondTouch.clientY - firstTouch.clientY,
      );
      if (distance <= 0) return;

      event.preventDefault();
      const centerX = (firstTouch.clientX + secondTouch.clientX) / 2;
      const centerY = (firstTouch.clientY + secondTouch.clientY) / 2;
      const anchor = buildGalleryAnchor(centerX, centerY);
      queueGalleryZoom(pinchStartZoom * (distance / pinchStartDistance), anchor);
    };

    const handleTouchEnd = (event: TouchEvent) => {
      if (event.touches.length < 2) {
        pinchActive = false;
      }
    };

    const handleWindowWheel = (event: WheelEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (!container.contains(target)) return;
      handleGalleryWheel(event);
    };

    window.addEventListener('wheel', handleWindowWheel, { passive: false, capture: true });
    container.addEventListener('touchstart', handleTouchStart, { passive: false });
    container.addEventListener('touchmove', handleTouchMove, { passive: false });
    container.addEventListener('touchend', handleTouchEnd);
    container.addEventListener('touchcancel', handleTouchEnd);

    return () => {
      window.removeEventListener('wheel', handleWindowWheel, true);
      container.removeEventListener('touchstart', handleTouchStart);
      container.removeEventListener('touchmove', handleTouchMove);
      container.removeEventListener('touchend', handleTouchEnd);
      container.removeEventListener('touchcancel', handleTouchEnd);
    };
  }, [activeFocusPerson, buildGalleryAnchor, handleGalleryWheel, isInteractiveGalleryTarget, queueGalleryZoom]);

  const savePersonName = async () => {
    if (!canEditPeople || !activeFocusType) return;
    const nextName = personNameDraft.trim();
    if (!nextName) return;
    if (activeFocusType === 'person' && nextName === activePerson?.display_name.trim()) return;
    if (activeFocusType === 'cluster' && nextName === activeCluster?.person_name?.trim()) return;
    setPersonNameSaving(true);
    setError(null);
    try {
      if (activeFocusType === 'person' && activePerson) {
        const { data } = await apiClient.patch(`${apiBasePath}/people/${activePerson.id}`, {
          display_name: nextName,
        });
        if (data?.display_name) {
          setPersonNameDraft(data.display_name);
        } else {
          setPersonNameDraft(nextName);
        }
        await loadPeopleAndClusters();
      } else {
        if (!activeCluster) return;
        const { data } = await apiClient.post(`${apiBasePath}/people`, {
          display_name: nextName,
          cluster_ids: [activeCluster.id],
        });
        if (data?.id) {
          setActivePersonId(data.id);
          setActiveClusterId(null);
          setPersonNameDraft(data.display_name || nextName);
          await loadPeopleAndClusters();
          await loadPersonAssets(data.id);
        }
      }
    } catch (e: unknown) {
      setError(
        readError(
          e,
          activeFocusType === 'cluster'
            ? t('photos.errors.createPerson', 'Failed to create person')
            : t('photos.errors.updatePerson', 'Failed to update person'),
        ),
      );
    } finally {
      setPersonNameSaving(false);
    }
  };

  const openPersonMergeModal = () => {
    if (!canEditPeople || !activeFocusType) return;
    setPersonMergeSearch('');
    setPersonMergeTargetId(null);
    setPersonMergeOpen(true);
  };

  const mergePersonIntoTarget = async (target: PhotoPerson) => {
    if (!canEditPeople || !activeFocusType) return;
    if (activeFocusType === 'person' && activePerson && target.id === activePerson.id) return;
    setPersonMergeTargetId(target.id);
    setError(null);
    try {
      if (activeFocusType === 'person' && activePerson) {
        const { data } = await apiClient.post(`${apiBasePath}/people/${activePerson.id}/merge`, {
          target_person_id: target.id,
        });
        setActivePersonId(data?.id ?? target.id);
        setActiveClusterId(null);
        setPersonNameDraft(data?.display_name || target.display_name);
        setPersonMergeOpen(false);
        await loadPeopleAndClusters();
        await loadPersonAssets(data?.id ?? target.id);
      } else if (activeCluster) {
        const { data } = await apiClient.post(`${apiBasePath}/face-clusters/${activeCluster.id}/person`, {
          person_id: target.id,
          relation: 'confirmed',
        });
        setActivePersonId(data?.id ?? target.id);
        setActiveClusterId(null);
        setPersonNameDraft(data?.display_name || target.display_name);
        setPersonMergeOpen(false);
        await loadPeopleAndClusters();
        await loadPersonAssets(data?.id ?? target.id);
      }
    } catch (e: unknown) {
      setError(
        readError(
          e,
          activeFocusType === 'cluster'
            ? t('photos.errors.assignCluster', 'Failed to assign face cluster')
            : t('photos.errors.mergePeople', 'Failed to merge people'),
        ),
      );
    } finally {
      setPersonMergeTargetId(null);
    }
  };

  const groupedAssets = useMemo(() => {
    const groups = new Map<string, PhotoAsset[]>();
    for (const asset of assets) {
      const label = dateLabel(asset, locale, unknownDate);
      const group = groups.get(label) || [];
      group.push(asset);
      groups.set(label, group);
    }
    return Array.from(groups.entries());
  }, [assets, locale, unknownDate]);

  const timelineAssets = useMemo(() => groupedAssets.flatMap(([, items]) => items), [groupedAssets]);
  const photoGridColumns = buildGalleryColumns(isMobile ? 112 : 184, galleryZoom, isMobile ? 24 : 120, isMobile ? 180 : 340);
  const personGridColumns = buildGalleryColumns(isMobile ? 96 : 160, galleryZoom, isMobile ? 24 : 96, isMobile ? 160 : 300);
  // Keep the familiar card/avatar proportions while allowing the people list
  // to follow the same zoom gesture as photo grids.
  // Flexible tracks keep each card stable while the column count is unchanged;
  // crossing a zoom threshold snaps the whole row to the next column count.
  const peopleListGridColumns = buildGalleryColumns(isMobile ? 104 : 197, galleryZoom, isMobile ? 48 : 72, isMobile ? 180 : 300);
  const photoGridGap = isMobile ? '1px' : '3px';
  const peopleAvatarSize = isMobile ? 'min(62%, 156px)' : 'min(78%, 252px)';
  const canSelectPhotos = !isSharedGallery && (
    tab === 'timeline'
    || tab === 'search'
    || tab === 'similar'
    || tab === 'places'
    || (tab === 'people' && activeFocusPerson != null)
  );
  const photoSelection = usePhotoMultiSelect({
    enabled: canSelectPhotos,
    containerRef: galleryScrollRef,
    scrollRef: galleryScrollRef,
    selectionMode: photoSelectionMode,
    selectedIds: selectedPhotoIds,
    setSelectionMode: setPhotoSelectionMode,
    setSelectedIds: setSelectedPhotoIds,
  });

  const photoSelectionToolbar = (
    <PhotoSelectionToolbar
      open={canSelectPhotos && photoSelectionMode}
      selectedCount={selectedPhotoIds.size}
      alignRight={selectionToolbarAlignRight}
      closeLabel={t('common.cancel', 'Cancel')}
      onClose={photoSelection.clearSelection}
      actions={[{
        key: 'add-to-album',
        label: t('photos.albums.addSelected', {
          count: selectedPhotoIds.size,
          defaultValue: 'Add {{count}} to album',
        }),
        icon: <FolderOpen size={18} />,
        onClick: () => setAlbumPickerOpen(true),
        tone: 'accent',
      }]}
    />
  );

  const handleTabNavigation = (nextTab: PhotoTab) => {
    photoSelection.clearSelection();
    setAlbumPickerOpen(false);
    setActivePersonId(null);
    setActiveClusterId(null);
    setDetail(null);
    setPersonMergeOpen(false);
    personHistoryEntryRef.current = null;
    if (!isSharedGallery) {
      setPhotoSubjectInUrl(null, null);
      setAlbumIdInUrl(null);
    }
    clearPhotoUiHistoryEntry();
    clearPlacesDetailHistory();
    setNavigationResetToken((current) => current + 1);
    setTab(nextTab);
    window.requestAnimationFrame(() => {
      galleryScrollRef.current?.scrollTo({ top: 0, left: 0 });
    });
  };

  const tabButton = (id: PhotoTab, icon: React.ReactNode, label: string) => (
    <button
      key={id}
      onClick={() => handleTabNavigation(id)}
      className={tab === id ? 'ui-primary-action' : 'ui-secondary-action'}
      style={{
        justifyContent: 'center',
        minHeight: isMobile ? '34px' : '38px',
        ...(isMobile ? { flex: '0 0 auto', padding: '6px 12px', fontSize: '12px', whiteSpace: 'nowrap' as const } : {}),
      }}
    >
      {icon}
      {label}
    </button>
  );

  const photoNavigationHeader = (
    <div style={{ padding: isMobile ? '12px' : '20px', paddingBottom: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', marginBottom: '14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
          {onMenuClick && (
            <button onClick={onMenuClick} className="mobile-only-flex glass" style={{ padding: '10px', border: 'none', color: 'var(--text-primary)', borderRadius: '8px', cursor: 'pointer', alignItems: 'center', justifyContent: 'center' }}>
              <Menu size={20} />
            </button>
          )}
          <div>
            <h2 style={{ fontSize: isMobile ? '20px' : '24px', fontWeight: 700, margin: 0, display: 'flex', alignItems: 'center', gap: '10px' }}>
              <ImageIcon size={24} /> {t('sidebar.menu.photos', 'Photos')}
            </h2>
            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '4px' }}>
              {summaryText}
            </div>
          </div>
        </div>
      </div>

      <div
        className={isMobile ? 'scrollbar-hidden' : undefined}
        style={isMobile
          ? {
            display: 'flex',
            gap: '6px',
            overflowX: 'auto',
            marginBottom: '12px',
            paddingBottom: '2px',
            WebkitOverflowScrolling: 'touch',
            scrollbarWidth: 'none',
          }
          : {
            display: 'grid',
            gridTemplateColumns: `repeat(${isSharedGallery ? 4 : 6}, minmax(100px, 1fr))`,
            gap: '8px',
            marginBottom: '14px',
          }}
      >
        {tabButton('timeline', <CalendarDays size={16} />, t('photos.tabs.timeline', 'Timeline'))}
        {!isSharedGallery && tabButton('albums', <FolderOpen size={16} />, t('photos.tabs.albums', 'Albums'))}
        {tabButton('people', <Users size={16} />, t('photos.tabs.people', 'People'))}
        {!isSharedGallery && tabButton('places', <MapPin size={16} />, t('photos.tabs.places', 'Places'))}
        {tabButton('search', <Search size={16} />, t('photos.tabs.search', 'Search'))}
        {tabButton('similar', <Layers size={16} />, t('photos.tabs.similar', 'Similar'))}
      </div>

      {error && (
        <div style={{ marginBottom: '14px', padding: '12px', borderRadius: '8px', color: 'var(--danger)', background: 'var(--danger-soft)', border: '1px solid var(--danger-border)' }}>
          {error}
        </div>
      )}
    </div>
  );

  const assetTile = (asset: PhotoAsset, items: PhotoAsset[]) => {
    const selected = selectedPhotoIds.has(asset.id);
    return (
    <div
      key={asset.id}
      data-photo-gallery-item={asset.id}
      data-file-id={asset.id}
      data-file-check={photoSelectionMode ? 'true' : undefined}
      onClick={(event) => photoSelection.activateAsset(
        event,
        asset.id,
        () => openFullPreview(asset, items),
      )}
      role="button"
      tabIndex={0}
      aria-pressed={photoSelectionMode ? selected : undefined}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          photoSelection.activateAsset(event, asset.id, () => openFullPreview(asset, items));
        }
      }}
      style={{
        padding: 0,
        border: selected ? '3px solid var(--accent-primary)' : 'none',
        borderRadius: 0,
        overflow: 'hidden',
        cursor: 'pointer',
        background: '#000',
        color: 'var(--text-primary)',
        textAlign: 'left',
        aspectRatio: '1 / 1',
        display: 'block',
        minWidth: 0,
        backdropFilter: 'none',
      }}
      title={asset.filename}
      aria-label={asset.filename}
    >
      <div style={{ position: 'relative', width: '100%', height: '100%', background: '#000', overflow: 'hidden', borderRadius: 0 }}>
        <SmartThumbnailImage
          src={galleryThumbnailUrl(asset)}
          alt=""
          fallback={
            <span style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
              <ImageIcon size={24} />
            </span>
          }
          style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'center', display: 'block' }}
        />
        <VideoDurationBadge
          mediaType={asset.media_type}
          durationMs={asset.duration_ms}
          label={t('preview.mediaInfo.video', 'Video')}
        />
        {photoSelectionMode && (
          <span
            style={{
              position: 'absolute',
              top: 7,
              right: 7,
              zIndex: 5,
              width: 24,
              height: 24,
              borderRadius: '50%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: selected ? 'var(--info-solid)' : 'rgba(0,0,0,0.62)',
              border: '2px solid #fff',
              color: '#fff',
            }}
          >
            {selected && <Check size={15} strokeWidth={3} />}
          </span>
        )}
        {previewDerivativeOverlay(asset)}
      </div>
    </div>
    );
  };

  const searchPersonCandidateTile = (person: PhotoPerson) => {
    const faceId = getPersonAvatarFaceId(person);
    const personName = visiblePhotoPersonName(person);
    const accessibleName = personName || t('photos.unknown.face', 'Unknown face');
    return (
      <button
        key={person.id}
        type="button"
        onClick={() => openPersonView(person)}
        className="glass"
        aria-label={accessibleName}
        title={accessibleName}
        style={{
          minWidth: 0,
          minHeight: '72px',
          padding: '10px',
          border: '1px solid var(--border-color)',
          borderRadius: '8px',
          background: 'var(--surface-hover)',
          color: 'var(--text-primary)',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          textAlign: 'left',
        }}
      >
        <FaceThumbnailAvatar faceId={faceId} label={accessibleName} size={52} apiBasePath={apiBasePath} />
        <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <span style={{ fontSize: '13px', fontWeight: 800, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {personName || '\u00a0'}
          </span>
          <span style={{ color: 'var(--text-muted)', fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {t('photos.personView.photosCount', { count: person.asset_count, defaultValue: '{{count}} photos' })}
          </span>
        </span>
      </button>
    );
  };

  const personFilterOptions: SearchPersonFilterOption[] = [
    { key: 'all', kind: 'all', id: null, label: t('photos.anyPerson', 'Any person'), count: null, faceId: null },
    ...people.map((person) => ({
      key: `person-${person.id}`,
      kind: 'person' as const,
      id: person.id,
      label: visiblePhotoPersonName(person),
      count: person.asset_count,
      faceId: getPersonAvatarFaceId(person),
    })),
  ];
  const selectedPersonFilters = personFilterOptions.filter((option) => (
    option.kind === 'person' && selectedPersonIds.includes(option.id)
  ));
  const singleSelectedPerson = selectedPersonFilters.length === 1 ? selectedPersonFilters[0] : null;
  const personFilterLabel = selectedPersonFilters.length === 0
    ? t('photos.anyPerson', 'Any person')
    : selectedPersonFilters.length === 1
      ? selectedPersonFilters[0].label
      : t('photos.search.selectedPeople', { count: selectedPersonFilters.length, defaultValue: '{{count}} people' });
  const selectPersonFilter = (option: SearchPersonFilterOption) => {
    if (option.kind === 'person') {
      setSelectedPersonIds((current) => (
        current.includes(option.id)
          ? current.filter((id) => id !== option.id)
          : [...current, option.id]
      ));
      setSelectedClusterId('');
    } else {
      setSelectedPersonIds([]);
      setSelectedClusterId('');
      setPersonPickerOpen(false);
    }
  };

  const cameraSuggestions = useMemo(() => {
    const needle = camera.trim().toLowerCase();
    if (!needle) return cameraOptions;
    return cameraOptions.filter((option) => option.search_text.toLowerCase().includes(needle));
  }, [camera, cameraOptions]);
  const showCameraSuggestions = cameraInputFocused;
  const selectCameraSuggestion = (option: PhotoCameraOption) => {
    setCamera(option.label);
    setCameraInputFocused(false);
  };

  const filters = (
    <section className="glass" style={{ position: 'relative', zIndex: 100, overflow: 'visible', padding: isMobile ? '12px' : '14px', borderRadius: '8px', marginBottom: '14px' }}>
      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '2fr 1fr 1fr 140px 140px 140px', gap: '10px', alignItems: 'center' }}>
        <div style={{ position: 'relative' }}>
          <Search size={16} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="glass-input"
            style={{ paddingLeft: '36px', paddingRight: isSharedGallery ? undefined : '62px' }}
            placeholder={aiSearch
              ? t('photos.searchPlaceholderAi', 'AI search')
              : t('photos.searchPlaceholder', 'Search photos')}
          />
          {!isSharedGallery && <button
            type="button"
            onClick={() => {
              setAiSearch((prev) => !prev);
            }}
            aria-pressed={aiSearch}
            aria-label={t('photos.search.aiToggle', 'AI semantic search')}
            title={t('photos.search.aiToggle', 'AI semantic search')}
            style={{
              position: 'absolute',
              right: 6,
              top: '50%',
              transform: 'translateY(-50%)',
              minHeight: '30px',
              padding: '0 9px',
              borderRadius: '6px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              fontSize: '11px',
              fontWeight: 800,
              cursor: 'pointer',
              border: aiSearch ? '1px solid var(--accent-primary)' : '1px solid var(--border-color)',
              background: aiSearch ? 'var(--accent-soft)' : 'var(--surface-hover)',
              color: 'var(--text-primary)',
            }}
          >
            <Sparkles size={12} />
            AI
          </button>}
        </div>
        <div ref={personPickerRef} style={{ position: 'relative', minWidth: 0 }}>
          <button
            type="button"
            className="glass-input"
            onClick={() => setPersonPickerOpen((open) => !open)}
            aria-haspopup="listbox"
            aria-expanded={personPickerOpen}
            style={{
              minHeight: '43px',
              padding: '7px 34px 7px 10px',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              cursor: 'pointer',
              textAlign: 'left',
              position: 'relative',
            }}
          >
            {!singleSelectedPerson ? (
              <span
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: '999px',
                  flex: '0 0 24px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: 'var(--surface-active)',
                  color: 'var(--text-muted)',
                }}
              >
                <Users size={14} />
              </span>
            ) : (
              <FaceThumbnailAvatar faceId={singleSelectedPerson.faceId} label={singleSelectedPerson.label} size={24} apiBasePath={apiBasePath} eager />
            )}
            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {personFilterLabel}
            </span>
            <ChevronDown
              size={16}
              style={{
                position: 'absolute',
                right: 10,
                top: '50%',
                transform: `translateY(-50%) rotate(${personPickerOpen ? 180 : 0}deg)`,
                color: 'var(--text-muted)',
                transition: 'transform 0.16s ease',
              }}
            />
          </button>
          {personPickerOpen && (
            <div
              className="glass"
              role="listbox"
              style={{
                position: 'absolute',
                left: 0,
                right: 0,
                top: 'calc(100% + 6px)',
                zIndex: 130,
                maxHeight: '280px',
                overflowY: 'auto',
                borderRadius: '8px',
                padding: '6px',
                border: '1px solid var(--border-color)',
                background: 'rgba(11, 13, 22, 0.96)',
                boxShadow: '0 18px 40px rgba(0,0,0,0.38)',
                backdropFilter: 'blur(18px)',
              }}
            >
              {selectedPersonIds.length > 1 && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '5px', padding: '2px 2px 7px' }}>
                  {(['any', 'all'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setPersonMatch(mode)}
                      aria-pressed={personMatch === mode}
                      style={{
                        minHeight: '34px',
                        border: personMatch === mode ? '1px solid var(--accent-primary)' : '1px solid var(--border-color)',
                        borderRadius: '6px',
                        background: personMatch === mode ? 'var(--info-soft)' : 'var(--surface-color)',
                        color: 'var(--text-primary)',
                        cursor: 'pointer',
                        fontSize: '11px',
                        fontWeight: 800,
                      }}
                    >
                      {mode === 'any'
                        ? t('photos.search.matchAny', 'Any (OR)')
                        : t('photos.search.matchAll', 'All together (AND)')}
                    </button>
                  ))}
                </div>
              )}
              {personFilterOptions.map((option) => {
                const selected = option.kind === 'all'
                  ? selectedPersonIds.length === 0
                  : selectedPersonIds.includes(option.id);
                return (
                  <button
                    key={option.key}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className="photo-picker-option"
                    onClick={() => selectPersonFilter(option)}
                    style={{
                      width: '100%',
                      minHeight: '40px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '9px',
                      padding: '7px 9px',
                      border: 'none',
                      borderRadius: '6px',
                      background: selected ? 'var(--accent-soft)' : 'transparent',
                      color: 'var(--text-primary)',
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    {option.kind === 'all' ? (
                      <span
                        style={{
                          width: 28,
                          height: 28,
                          borderRadius: '999px',
                          flex: '0 0 28px',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          background: 'var(--surface-active)',
                          color: 'var(--text-muted)',
                        }}
                      >
                        <Users size={15} />
                      </span>
                    ) : (
                      <FaceThumbnailAvatar faceId={option.faceId} label={option.label} size={28} apiBasePath={apiBasePath} eager />
                    )}
                    <span style={{ minWidth: 0, flex: 1 }}>
                      <span style={{ display: 'block', fontSize: '12px', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {option.label}
                      </span>
                      {option.count !== null && (
                        <span style={{ display: 'block', marginTop: '2px', color: 'var(--text-muted)', fontSize: '11px' }}>
                          {t('photos.personView.photosCount', { count: option.count, defaultValue: '{{count}} photos' })}
                        </span>
                      )}
                    </span>
                    {selected && <Check size={14} style={{ flex: '0 0 auto', color: 'var(--accent-primary)' }} />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <div style={{ position: 'relative', minWidth: 0 }}>
          <input
            value={camera}
            onChange={(e) => {
              setCamera(e.target.value);
              setCameraInputFocused(true);
            }}
            onFocus={() => setCameraInputFocused(true)}
            onBlur={() => setCameraInputFocused(false)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setCameraInputFocused(false);
                return;
              }
              if (e.key === 'Enter' && camera.trim().length > 0 && showCameraSuggestions && cameraSuggestions.length > 0) {
                e.preventDefault();
                setCamera(cameraSuggestions[0].label);
                setCameraInputFocused(false);
              }
            }}
            className="glass-input"
            placeholder={t('photos.cameraPlaceholder', 'Camera')}
            autoComplete="off"
          />
          {showCameraSuggestions && (
            <div
              className="glass"
              style={{
                position: 'absolute',
                left: 0,
                right: 0,
                top: 'calc(100% + 6px)',
                zIndex: 120,
                maxHeight: 'min(420px, 56vh)',
                overflowY: 'auto',
                borderRadius: '8px',
                padding: '6px',
                border: '1px solid var(--border-color)',
                background: 'rgba(11, 13, 22, 0.96)',
                boxShadow: '0 18px 40px rgba(0,0,0,0.38)',
                backdropFilter: 'blur(18px)',
              }}
            >
              {cameraSuggestions.length === 0 ? (
                <div
                  style={{
                    minHeight: '72px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '12px',
                    color: 'var(--text-muted)',
                    fontSize: '12px',
                  }}
                >
                  {t('photos.empty.noCameraMatches', 'No matching cameras')}
                </div>
              ) : (
                cameraSuggestions.map((option) => {
                  return (
                    <button
                      key={option.key}
                      type="button"
                      className="photo-picker-option"
                      onPointerDown={(event) => {
                        event.preventDefault();
                        selectCameraSuggestion(option);
                      }}
                      onClick={() => selectCameraSuggestion(option)}
                      style={{
                        width: '100%',
                        minHeight: '44px',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '10px',
                        padding: '8px 10px',
                        border: 'none',
                        borderRadius: '8px',
                        background: 'transparent',
                        color: 'var(--text-primary)',
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <span style={{ minWidth: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '13px', fontWeight: 700 }}>
                        {option.label}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() => setMapPickerOpen(true)}
          aria-pressed={!!gpsBounds}
          title={gpsBounds
            ? `${t('photos.mapFilter.active', 'Map area filter active')} (${gpsBounds.min_lat.toFixed(2)}, ${gpsBounds.min_lon.toFixed(2)}) – (${gpsBounds.max_lat.toFixed(2)}, ${gpsBounds.max_lon.toFixed(2)})`
            : t('photos.mapFilter.button', 'Filter by map area')}
          className="glass-input"
          style={{
            minHeight: '43px',
            minWidth: 0,
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            cursor: 'pointer',
            textAlign: 'left',
            border: gpsBounds ? '1px solid var(--accent-primary)' : undefined,
            background: gpsBounds ? 'var(--accent-soft)' : undefined,
            color: gpsBounds ? 'var(--text-primary)' : 'var(--text-muted)',
          }}
        >
          <MapPin size={16} style={{ flex: '0 0 auto', color: gpsBounds ? 'rgba(165,180,252,0.95)' : 'var(--text-muted)' }} />
          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {gpsBounds
              ? t('photos.mapFilter.active', 'Map area filter active')
              : t('photos.mapFilter.placeholder', 'Location (pick on map)')}
          </span>
        </button>
        <PhotoDatePicker value={dateFrom} onChange={setDateFrom} max={dateTo || undefined} placeholder={t('photos.dateFromPlaceholder', 'From')} ariaLabel={t('photos.dateFromPlaceholder', 'From')} />
        <div style={{ display: 'flex', gap: '8px' }}>
          <PhotoDatePicker value={dateTo} onChange={setDateTo} min={dateFrom || undefined} placeholder={t('photos.dateToPlaceholder', 'To')} ariaLabel={t('photos.dateToPlaceholder', 'To')} />
          {(query || camera || gpsBounds || dateFrom || dateTo || selectedPersonIds.length > 0 || selectedClusterId) && (
            <button
              onClick={() => { setQuery(''); setCamera(''); setGpsBounds(null); setDateFrom(''); setDateTo(''); setSelectedPersonIds([]); setPersonMatch('any'); setSelectedClusterId(''); }}
              className="glass"
              aria-label={t('photos.buttons.clearFilters', 'Clear filters')}
              title={t('photos.buttons.clearFilters', 'Clear filters')}
              style={{ width: '42px', border: '1px solid var(--border-color)', borderRadius: '8px', color: 'var(--text-primary)', cursor: 'pointer' }}
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>
    </section>
  );

  if (activeFocusPerson) {
    const activePerson = activeFocusPerson;
    const activePersonName = visiblePhotoPersonName(activePerson);
    const activePersonAccessibleName = activePersonName || t('photos.unknown.face', 'Unknown face');
    const isClusterView = activeFocusType === 'cluster';
    const activeSubjectId = isClusterView ? activeCluster?.id : activePerson.id;
    return (
      <div style={{ height: '100%', overflow: 'hidden', color: 'var(--text-primary)', display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        {photoNavigationHeader}

        <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: '1fr', gap: '14px', padding: isMobile ? '0 12px 12px' : '0 20px 20px' }}>
          <main
            ref={galleryScrollRef}
            style={{
              overflowY: 'auto',
              overflowX: isMobile ? 'hidden' : 'auto',
              minWidth: 0,
              paddingRight: isMobile ? 0 : '2px',
              touchAction: 'pan-y',
            }}
          >
            <section className="glass" style={{ borderRadius: '8px', padding: isMobile ? '12px' : '16px', marginBottom: '14px' }}>
              <div style={{ display: 'flex', gap: '14px', alignItems: 'center', minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap' }}>
                  <FaceThumbnailAvatar
                    faceId={getPersonAvatarFaceId(activePerson)}
                    label={activePersonAccessibleName}
                    size={80}
                    apiBasePath={apiBasePath}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '8px' }}>
                      {t('photos.personView.name', 'Name')}
                    </div>
                    {canEditPeople ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 }}>
                        <input
                          value={personNameDraft}
                          onChange={(e) => setPersonNameDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void savePersonName();
                            }
                          }}
                          className="glass-input"
                          style={{ width: '100%', minWidth: 0 }}
                          placeholder={t('photos.placeholders.name', 'Name')}
                        />
                        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'nowrap' }}>
                          <button
                            onClick={openPersonMergeModal}
                            disabled={isClusterView ? people.length === 0 : people.length <= 1}
                            className="ui-secondary-action"
                            style={{ whiteSpace: 'nowrap', flex: '0 0 auto' }}
                          >
                            <GitMerge size={16} />
                            {isClusterView
                              ? t('photos.personView.assignToPerson', 'Assign to existing person')
                              : t('photos.personView.merge', 'Merge into another person')}
                          </button>
                          <button
                            onClick={() => void savePersonName()}
                            disabled={personNameSaving || !personNameDraft.trim() || personNameDraft.trim() === activePerson.display_name.trim()}
                            className="ui-primary-action"
                            style={{ whiteSpace: 'nowrap', flex: '0 0 auto' }}
                          >
                            {personNameSaving ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
                            {t('common.save', 'Save')}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div
                        className="glass"
                        title={activePersonAccessibleName}
                        style={{
                          padding: '12px 14px',
                          borderRadius: '12px',
                          border: '1px solid var(--border-color)',
                          background: 'var(--surface-hover)',
                          color: 'var(--text-primary)',
                          fontSize: '14px',
                          fontWeight: 700,
                          lineHeight: 1.35,
                          wordBreak: 'break-word',
                        }}
                      >
                        {activePersonName || '\u00a0'}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div style={{
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '6px 8px',
                marginTop: '12px',
              }}>
                <div className="glass" style={{ borderRadius: '7px', padding: '6px 9px', display: 'inline-flex', alignItems: 'baseline', gap: '5px' }}>
                  <span style={{ color: 'var(--text-muted)', fontSize: '10px' }}>{t('photos.personView.photos', 'Photos')}</span>
                  <strong style={{ fontSize: '13px', fontWeight: 800 }}>{activePerson.asset_count}</strong>
                </div>
                <div className="glass" style={{ borderRadius: '7px', padding: '6px 9px', display: 'inline-flex', alignItems: 'baseline', gap: '5px' }}>
                  <span style={{ color: 'var(--text-muted)', fontSize: '10px' }}>{t('photos.personView.clusters', 'Clusters')}</span>
                  <strong style={{ fontSize: '13px', fontWeight: 800 }}>{activePerson.cluster_ids.length}</strong>
                </div>
                <div className="glass" style={{ borderRadius: '7px', padding: '6px 9px', display: 'inline-flex', alignItems: 'baseline', gap: '5px' }}>
                  <span style={{ color: 'var(--text-muted)', fontSize: '10px' }}>ID</span>
                  <strong style={{ fontSize: '13px', fontWeight: 800 }}>{activeSubjectId ?? '—'}</strong>
                </div>
              </div>
            </section>

            <section className="glass" style={{ borderRadius: '8px', padding: isMobile ? '12px' : '14px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', marginBottom: '10px', flexWrap: 'wrap' }}>
                <strong style={{ fontSize: '13px' }}>{t('photos.personView.photosTitle', 'Photos')}</strong>
                <span style={{ color: 'var(--text-muted)', fontSize: '12px' }}>
                  {t('photos.personView.photosCount', { count: personAssets.length, defaultValue: '{{count}} photos' })}
                </span>
              </div>
              {loadingPersonAssets && personAssets.length === 0 ? (
                <EmptyState icon={<Loader2 size={22} className="animate-spin" />} label={t('photos.loading.photos', 'Loading photos...')} />
              ) : personAssets.length === 0 ? (
                <EmptyState icon={<ImageIcon size={42} />} label={t('photos.personView.noPhotos', 'No photos for this person')} />
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: personGridColumns, gap: isMobile ? '4px' : '8px' }}>
                  {personAssets.map((asset) => assetTile(asset, personAssets))}
                </div>
              )}
            </section>
          </main>
        </div>

        {canEditPeople && (
          <PersonMergeModal
            isOpen={personMergeOpen && !!activeFocusPerson}
            currentPerson={activeFocusPerson}
            people={people}
            search={personMergeSearch}
            onSearchChange={setPersonMergeSearch}
            onClose={() => setPersonMergeOpen(false)}
            onMerge={mergePersonIntoTarget}
            getAvatarFaceId={getPersonAvatarFaceId}
            busyTargetId={personMergeTargetId}
            isMobile={isMobile}
            apiBasePath={apiBasePath}
          />
        )}
        {photoSelectionToolbar}
        <AlbumPickerModal
          open={albumPickerOpen}
          apiBasePath={apiBasePath}
          assetIds={Array.from(selectedPhotoIds)}
          onClose={() => setAlbumPickerOpen(false)}
          onAdded={(album) => {
            setAlbumPickerOpen(false);
            photoSelection.clearSelection();
            setActivePersonId(null);
            setActiveClusterId(null);
            setPhotoSubjectInUrl(null, null);
            setAlbumIdInUrl(album.id);
            setTab('albums');
          }}
        />
        {previewOverlay}
      </div>
    );
  }

  return (
    <div style={{ height: '100%', overflow: 'hidden', color: 'var(--text-primary)', display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      {photoNavigationHeader}

      <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: '1fr', gap: '14px', padding: isMobile ? '0 0 12px' : '0 20px 20px' }}>
        <main
          ref={galleryScrollRef}
          style={{
            overflowY: 'auto',
            overflowX: isMobile ? 'hidden' : 'auto',
            minWidth: 0,
            padding: isMobile ? '0 0 12px' : undefined,
            paddingRight: isMobile ? undefined : '2px',
            touchAction: 'pan-y',
          }}
        >
          {tab === 'search' && filters}

          {tab === 'albums' && !isSharedGallery && (
            <AlbumsView
              key={`albums-${navigationResetToken}`}
              apiBasePath={apiBasePath}
              isMobile={isMobile}
              gridColumns={photoGridColumns}
              gridGap={photoGridGap}
              onOpenAsset={openFullPreview}
              selectionScrollRef={galleryScrollRef}
              selectionToolbarAlignRight={selectionToolbarAlignRight}
            />
          )}

          {tab === 'timeline' && (
            loading && assets.length === 0 ? (
              <EmptyState icon={<Loader2 size={22} className="animate-spin" />} label={t('photos.loading.photos', 'Loading photos...')} />
            ) : groupedAssets.length === 0 ? (
              <EmptyState icon={<CalendarDays size={42} />} label={t('photos.empty.noPhotos', 'No photos indexed yet')} />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                {groupedAssets.map(([label, items]) => (
                  <section key={label}>
                    <div
                      style={{
                        position: 'sticky',
                        // Stick 2px above the scrollport edge: sticky +
                        // backdrop-filter rounds fractionally in Chromium and
                        // otherwise leaves a slit where photos peek through.
                        top: '-2px',
                        zIndex: 30,
                        display: 'flex',
                        alignItems: 'baseline',
                        gap: '8px',
                        padding: isMobile ? '11px 12px 7px' : '11px 6px 7px',
                        background: 'rgba(8, 10, 16, 0.94)',
                        backdropFilter: 'blur(10px)',
                        WebkitBackdropFilter: 'blur(10px)',
                      }}
                    >
                      <span style={{ fontSize: '13.5px', fontWeight: 800 }}>{label}</span>
                      <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                        {t('photos.counts.items', { count: items.length, defaultValue: '{{count}} items' })}
                      </span>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: photoGridColumns, gap: photoGridGap }}>
                      {items.map((asset) => assetTile(asset, timelineAssets))}
                    </div>
                  </section>
                ))}
                <InfiniteScrollSentinel
                  active={hasMoreAssets && !loading}
                  loading={loadingMoreAssets}
                  itemCount={assets.length}
                  rootRef={galleryScrollRef}
                  onLoadMore={() => void loadMoreAssets()}
                />
              </div>
            )
          )}

          {tab === 'search' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {searchPeopleCandidates.length > 0 && (
                <section className="glass" style={{ borderRadius: '8px', padding: isMobile ? '12px' : '14px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', marginBottom: '10px', flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: '13px' }}>{t('photos.search.peopleCandidates', 'People matches')}</strong>
                    <span style={{ color: 'var(--text-muted)', fontSize: '12px' }}>
                      {t('photos.counts.items', { count: searchPeopleCandidates.length, defaultValue: '{{count}} items' })}
                    </span>
                  </div>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: isMobile ? '1fr' : 'repeat(auto-fill, minmax(180px, 1fr))',
                      gap: '8px',
                    }}
                  >
                    {searchPeopleCandidates.map(searchPersonCandidateTile)}
                  </div>
                </section>
              )}
              {loading && assets.length === 0 ? (
                <EmptyState icon={<Loader2 size={22} className="animate-spin" />} label={t('photos.loading.photos', 'Loading photos...')} />
              ) : (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: photoGridColumns, gap: photoGridGap }}>
                    {assets.map((asset) => assetTile(asset, assets))}
                  </div>
                  <InfiniteScrollSentinel
                    active={hasMoreAssets && !loading}
                    loading={loadingMoreAssets}
                    itemCount={assets.length}
                    rootRef={galleryScrollRef}
                    onLoadMore={() => void loadMoreAssets()}
                  />
                </>
              )}
            </div>
          )}

          {tab === 'people' && (
            <PeopleWorkspace
              apiBasePath={apiBasePath}
              people={people}
              clusters={clusters}
              isMobile={isMobile}
              canEdit={canEditPeople}
              gridTemplateColumns={peopleListGridColumns}
              avatarSize={peopleAvatarSize}
              renderFaceAvatar={(faceId, label, size) => (
                <FaceThumbnailAvatar
                  faceId={faceId}
                  label={label}
                  size={size}
                  apiBasePath={apiBasePath}
                />
              )}
              onPersonOpen={(personId) => openPersonSubject(personId, null)}
              onClusterOpen={openClusterAssets}
              onPeopleReload={loadPeopleAndClusters}
            />
          )}

          {tab === 'similar' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {similarGroups.map((group) => {
                const groupAssets = group.items.map((item) => item.asset);
                return (
                  <section key={group.id} className="glass" style={{ borderRadius: '8px', padding: '12px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', marginBottom: '10px' }}>
                      <div>
                        <strong>{translateSimilarityReason(group.reason)}</strong>
                        <span style={{ color: 'var(--text-muted)', fontSize: '12px', marginLeft: '8px' }}>
                          {typeof group.score === 'number' ? `${Math.round(group.score * 100)}%` : ''}
                        </span>
                      </div>
                      {!shareToken && (
                        <button onClick={() => openDuplicateDelete(group)} className="ui-secondary-action">
                          <Trash2 size={15} /> {t('photos.buttons.deleteDuplicates', '重複削除')}
                        </button>
                      )}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: photoGridColumns, gap: photoGridGap }}>
                      {group.items.map((item) => assetTile(item.asset, groupAssets))}
                    </div>
                  </section>
                );
              })}
              {similarGroups.length === 0 && <EmptyState icon={<Layers size={42} />} label={t('photos.empty.noSimilar', 'No similar groups')} />}
            </div>
          )}

          {tab === 'places' && !isSharedGallery && (
            <PlacesView
              key={`places-${navigationResetToken}`}
              apiBasePath={apiBasePath}
              isMobile={isMobile}
              gridColumns={photoGridColumns}
              gridGap={photoGridGap}
              onOpenAsset={openFullPreview}
              selectionMode={photoSelectionMode}
              selectedAssetIds={selectedPhotoIds}
              onActivateAsset={(event, asset, items) => photoSelection.activateAsset(
                event,
                asset.id,
                () => openFullPreview(asset, items),
              )}
            />
          )}
        </main>

      </div>

      <MapAreaPicker
        isOpen={mapPickerOpen}
        bounds={gpsBounds}
        isMobile={isMobile}
        apiBasePath={apiBasePath}
        onApply={(next) => {
          setGpsBounds(next);
          setMapPickerOpen(false);
        }}
        onClear={() => {
          setGpsBounds(null);
          setMapPickerOpen(false);
        }}
        onClose={() => setMapPickerOpen(false)}
      />

      {photoSelectionToolbar}

      <DuplicateDeleteModal
        isOpen={!!duplicateDeleteGroup}
        group={duplicateDeleteGroup}
        keepIds={duplicateKeepIds}
        deleting={duplicateDeleting}
        isMobile={isMobile}
        onToggleKeep={toggleDuplicateKeep}
        onClose={closeDuplicateDelete}
        onConfirm={deleteDuplicateSelection}
      />

      <AlbumPickerModal
        open={albumPickerOpen}
        apiBasePath={apiBasePath}
        assetIds={Array.from(selectedPhotoIds)}
        onClose={() => setAlbumPickerOpen(false)}
        onAdded={(album) => {
          setAlbumPickerOpen(false);
          photoSelection.clearSelection();
          setActivePersonId(null);
          setActiveClusterId(null);
          setPhotoSubjectInUrl(null, null);
          setAlbumIdInUrl(album.id);
          setTab('albums');
        }}
      />

      {previewOverlay}
    </div>
  );
};

export default PhotoExplorer;
