import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, apiClient, isApiError } from '../../lib/api';
import { useTranslation } from 'react-i18next';

import { CalendarDays, Check, FolderOpen, Image as ImageIcon, GitMerge, Layers, Loader2, MapPin, Menu, Play, RefreshCw, Search, Sparkles, Trash2, Users, X } from 'lucide-react';
import FullPreviewOverlay from '../FileExplorer/FullPreviewOverlay';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useOptionalConfig } from '../../contexts/ConfigContext';
import type { Inode } from '../../types';
import { galleryThumbnailUrl, readError } from './photoShared';
import { SmartThumbnailImage, VideoDurationBadge } from './PhotoThumbnails';
import type { PhotoAsset } from './photoShared';
import DuplicateDeleteModal from './DuplicateDeleteModal';
import EmptyState from './EmptyState';
import FaceThumbnailAvatar from './FaceThumbnailAvatar';
import InfiniteScrollSentinel from './InfiniteScrollSentinel';
import PersonMergeModal from './PersonMergeModal';
import PlacesView from './PlacesView';
import { clearPlacesDetailHistory } from './placesShared';
import MapAreaPicker from './MapAreaPicker';
import PhotoFilterBar from './PhotoFilterBar';
import type { PhotoCameraOption, PhotoFilterValues } from './PhotoFilterBar';
import AlbumsView, { AlbumPickerModal } from './AlbumsView';
import { getAlbumIdFromUrl, setAlbumIdInUrl } from './albumShared';
import { usePhotoMultiSelect } from './usePhotoMultiSelect';
import PhotoSelectionToolbar from './PhotoSelectionToolbar';
import type { PhotoSelectionToolbarAction } from './PhotoSelectionToolbar';
import PhotoLabelChips from './PhotoLabelChips';
import PeopleWorkspace from './PeopleWorkspace';
import { useGalleryZoom } from './utils/useGalleryZoom';
import { useDuplicateDelete } from './utils/useDuplicateDelete';

import { PHOTO_PAGE_SIZE, buildGalleryColumns, buildPhotoSearchPayload, dateLabel, matchFrameMs, previewPosterUrl, sortPhotoAssets, timecodeLabel, upsertPhotoAsset } from './photoGallery';
import type { AssetFilterSnapshot, PhotoSearchFilters } from './photoGallery';
import type { PhotoUiHistoryEntry } from './photoUiHistory';
import {
  CLUSTER_QUERY_PARAM,
  PERSON_QUERY_PARAM,
  PHOTO_QUERY_PARAM,
  clearPhotoUiHistoryEntry,
  getPhotoIdFromUrl,
  getPhotoSubjectFromUrl,
  getPhotoUiHistoryEntry,
  setPhotoIdInUrl,
  setPhotoSubjectInUrl,
  updatePhotoUiHistoryTarget,
  writePhotoUiHistoryEntry,
} from './photoUiHistory';

import type { PhotoAssetDetail, PhotoPerson, SimilarityGroup, FaceCluster } from './photoTypes';
import { visiblePhotoPersonName } from './photoTypes';
import { BREAKPOINT } from '../../theme/breakpoints';

type PhotoTab = 'timeline' | 'albums' | 'people' | 'search' | 'similar' | 'places';

interface PhotoSearchResponse {
  assets?: PhotoAsset[];
  resolved_people?: PhotoPerson[];
  cluster_keys?: string[];
  // サーバーがACLフィルタ後に消費したDBオフセット。返却件数はフィルタで
  // ページサイズを下回り得るため、続きはこの値から要求する。
  next_offset?: number;
  has_more?: boolean;
  // どの retriever が何件返したか / この 1 回で落ちたのはどれか。
  // `degraded` に "clip" があれば意味検索が効いていない。
  search_meta?: {
    retrievers?: Record<string, number>;
    degraded?: string[];
  };
}

/** 「似た写真」は近傍 N 件だけ。ページングは無い (サーバーも返さない)。 */
const SIMILAR_SEARCH_LIMIT = 120;

interface PhotoSummaryResponse {
  asset_count?: number;
}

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
    }
  | {
      // The derivative cache was dropped as a whole (a preview setting
      // changed); every asset is `generating` again until the preview worker
      // rebuilds it and sends `asset_changed` with reason `preview_ready`.
      type: 'derivatives_invalidated';
      count: number;
      reason: string;
    };

interface PhotoExplorerProps {
  onMenuClick?: () => void;
  apiBase?: string;
  shareToken?: string;
}

const PhotoExplorer: React.FC<PhotoExplorerProps> = ({ onMenuClick, apiBase = api.fs('photos'), shareToken }) => {
  const { t, i18n } = useTranslation();
  const isMobile = useIsMobile();
  const selectionToolbarAlignRight = !useIsMobile(BREAKPOINT.WIDE);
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
  // 直近の検索で落ちた retriever 名 ("clip" / "text" / "lexical")。
  const [searchDegraded, setSearchDegraded] = useState<string[]>([]);
  const [clusters, setClusters] = useState<FaceCluster[]>([]);
  const [similarGroups, setSimilarGroups] = useState<SimilarityGroup[]>([]);
  const [cameraOptions, setCameraOptions] = useState<PhotoCameraOption[]>([]);
  const [mapPickerOpen, setMapPickerOpen] = useState(false);
  // 絞り込みの UI は <PhotoFilterBar> に出してあるが、値はここが持つ:
  // ペイロード生成 / SSE 差分の再判定 / イベント購読スコープが同じ値を読む。
  // 検索の入口は 1 本 (`POST {apiBase}/search`) で、共有ギャラリーにも同名の
  // public ルートがあるため、モードによる出し分けはもう無い。
  const [filterValues, setFilterValues] = useState<PhotoFilterValues>(() => ({
    query: '',
    camera: '',
    dateFrom: '',
    dateTo: '',
    gpsBounds: null,
    selectedPersonIds: [],
    personMatch: 'any',
    selectedClusterId: '',
    selectedLabels: [],
  }));
  // 「似た写真」モード: 画像ベクトルの近傍を検索タブに出している間だけ非 null。
  // 値と ref を同時に更新するのは、条件が変わったときにモードを抜ける判定を
  // `updateFilterValues` (deps を増やしたくない) から読むため。
  const [similarSource, setSimilarSource] = useState<PhotoAsset | null>(null);
  const similarSourceRef = useRef<PhotoAsset | null>(null);
  const setSimilarMode = useCallback((asset: PhotoAsset | null) => {
    similarSourceRef.current = asset;
    setSimilarSource(asset);
    // モードを出入りしたら、同じ条件でも通常検索を取り直す。
    lastAssetsKeyRef.current = null;
  }, []);
  const updateFilterValues = useCallback((patch: Partial<PhotoFilterValues>) => {
    setFilterValues((current) => ({ ...current, ...patch }));
    // 条件に触ったら「似た写真」は終わり、通常の検索に戻る。
    if (similarSourceRef.current) setSimilarMode(null);
  }, [setSimilarMode]);
  const {
    query,
    camera,
    dateFrom,
    dateTo,
    gpsBounds,
    selectedPersonIds,
    personMatch,
    selectedClusterId,
    selectedLabels,
  } = filterValues;
  const toggleLabel = useCallback((key: string) => {
    updateFilterValues({
      selectedLabels: selectedLabels.includes(key)
        ? selectedLabels.filter((item) => item !== key)
        : [...selectedLabels, key],
    });
  }, [selectedLabels, updateFilterValues]);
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
  // With generation switched off every asset stays `pending` for good; that
  // is not "busy", so the badge below must not say so.
  const configContext = useOptionalConfig();
  const photoDerivativeGenerationEnabled = configContext?.config?.photo_derivative_generation_enabled ?? true;
  const [previewItems, setPreviewItems] = useState<PhotoAsset[]>([]);
  // 検索でその動画を当てたキーフレームの時刻。プレビューを**その位置から**開く
  // ためだけの値で、資産ごとに 1 回しか意味を持たない (次の資産へ送ったら消す)。
  const [previewStartMs, setPreviewStartMs] = useState<number | null>(null);
  const [regeneratingPreviewIds, setRegeneratingPreviewIds] = useState<Set<number>>(() => new Set());
  const [photoSelectionMode, setPhotoSelectionMode] = useState(false);
  const [selectedPhotoIds, setSelectedPhotoIds] = useState<Set<number>>(() => new Set());
  const [albumPickerOpen, setAlbumPickerOpen] = useState(false);
  const photoEventTimerRef = useRef<NodeJS.Timeout | null>(null);
  const pendingPhotoEventsRef = useRef<PhotoEvent[]>([]);
  const assetsNextOffsetRef = useRef(0);
  const hasMoreAssetsRef = useRef(false);
  const loadMoreLockRef = useRef(false);
  const lastAssetsKeyRef = useRef<string | null>(null);
  const assetsRequestSeqRef = useRef(0);
  const cameraOptionsRequestIdRef = useRef(0);
  const galleryScrollRef = useRef<HTMLElement | null>(null);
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

  // 検索タブの条件一式。他のタブ (タイムライン) は絞り込みを持たないので
  // null を渡し、ページだけのペイロードになる。
  const searchFilters = useMemo<PhotoSearchFilters | null>(() => (
    tab === 'search'
      ? {
        query,
        camera,
        dateFrom,
        dateTo,
        gpsBounds,
        selectedPersonIds,
        personMatch,
        selectedClusterId,
        selectedLabels,
      }
      : null
  ), [camera, dateFrom, dateTo, gpsBounds, personMatch, query, selectedClusterId, selectedLabels, selectedPersonIds, tab]);

  const loadAssets = useCallback(async (force = false) => {
    // 入口は 1 本。`query` が空ならサーバーが時系列の SQL 経路に委譲するので、
    // タイムラインも検索もここを通る。
    const payload = buildPhotoSearchPayload(searchFilters);
    const fusedOrder = typeof payload.query === 'string';
    // Re-renders retrigger this loader (e.g. while typing); skip the request
    // when nothing about it changed.
    const requestKey = JSON.stringify(payload);
    if (!force && lastAssetsKeyRef.current === requestKey) return;
    lastAssetsKeyRef.current = requestKey;
    // 応答の順序は保証されない。遅れて届いた古い応答が新しい結果を
    // 上書きしないよう、最新リクエストの応答だけを反映する。
    const requestId = ++assetsRequestSeqRef.current;
    const isStale = () => requestId !== assetsRequestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const { data } = await apiClient.post<PhotoSearchResponse>(`${apiBasePath}/search`, payload);
      if (isStale()) return;
      const batch = Array.isArray(data?.assets) ? data.assets : [];
      // クエリがあるときの並びは融合 (CLIP / テキスト / 語彙の RRF) の成果物
      // なので、そのまま出す。空クエリのときだけ、日付見出しが単調になるよう
      // captured_at/modified_at の同じ優先順で並べ直す。
      setAssets(fusedOrder ? batch : sortPhotoAssets(batch));
      assetsNextOffsetRef.current = typeof data?.next_offset === 'number' ? data.next_offset : batch.length;
      setHasMoreAssets(typeof data?.has_more === 'boolean' ? data.has_more : batch.length >= PHOTO_PAGE_SIZE);
      setSearchPeopleCandidates(tab === 'search' && Array.isArray(data?.resolved_people) ? data.resolved_people : []);
      setSearchDegraded(Array.isArray(data?.search_meta?.degraded) ? data.search_meta.degraded : []);
    } catch (e: unknown) {
      if (isStale()) return;
      lastAssetsKeyRef.current = null;
      setError(readError(
        e,
        fusedOrder
          ? t('photos.errors.search', 'Search failed')
          : t('photos.errors.loadAssets', 'Failed to load photo assets'),
      ));
    } finally {
      if (!isStale()) setLoading(false);
    }
  }, [apiBasePath, searchFilters, tab, t]);

  const loadMoreAssets = useCallback(async () => {
    if (loadMoreLockRef.current || !hasMoreAssetsRef.current) return;
    loadMoreLockRef.current = true;
    setLoadingMoreAssets(true);
    // ページ要求中にフィルタが変わって loadAssets が走ったら、この応答は
    // 旧フィルタの結果なので捨てる。
    const requestId = assetsRequestSeqRef.current;
    try {
      const payload = buildPhotoSearchPayload(searchFilters, assetsNextOffsetRef.current);
      const fusedOrder = typeof payload.query === 'string';
      const { data } = await apiClient.post<PhotoSearchResponse>(`${apiBasePath}/search`, payload);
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
          if (fresh.length === 0) return prev;
          // 融合順のページは後ろに継ぐだけ。並べ替えると次ページで崩れる。
          return fusedOrder ? [...prev, ...fresh] : sortPhotoAssets([...prev, ...fresh]);
        });
      }
    } catch (e: unknown) {
      if (requestId !== assetsRequestSeqRef.current) return;
      setError(readError(e, t('photos.errors.loadAssets', 'Failed to load photo assets')));
    } finally {
      setLoadingMoreAssets(false);
      loadMoreLockRef.current = false;
    }
  }, [apiBasePath, searchFilters, t]);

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

  const reloadAfterDuplicateDelete = useCallback(async () => {
    await Promise.all([loadAssets(true), loadSimilarity(), loadPeopleAndClusters()]);
  }, [loadAssets, loadSimilarity, loadPeopleAndClusters]);

  const duplicateDelete = useDuplicateDelete({
    onGroupsChange: setSimilarGroups,
    onDeleted: reloadAfterDuplicateDelete,
    onError: setError,
    t,
  });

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

  /**
   * 「似た写真」— 画像ベクトルの近傍を検索タブに出す。所有者マウント限定
   * (共有側に `/assets/:id/similar` は無い)。検索欄は空にしてチップだけを
   * 出し、× で通常の検索に戻る。
   */
  const runSimilarSearch = useCallback(async (asset: PhotoAsset) => {
    if (isSharedGallery) return;
    // 走っている通常検索の応答は捨てる (応答順は保証されない)。
    const requestId = ++assetsRequestSeqRef.current;
    setPhotoSelectionMode(false);
    setSelectedPhotoIds(new Set());
    setActivePersonId(null);
    setActiveClusterId(null);
    setDetail(null);
    setFilterValues((current) => ({ ...current, query: '' }));
    setSimilarMode(asset);
    setTab('search');
    setSearchPeopleCandidates([]);
    setSearchDegraded([]);
    setLoading(true);
    setError(null);
    try {
      const { data } = await apiClient.get<{ assets?: PhotoAsset[] }>(
        `${apiBasePath}/assets/${asset.id}/similar`,
        { params: { limit: SIMILAR_SEARCH_LIMIT } },
      );
      if (requestId !== assetsRequestSeqRef.current) return;
      const batch = Array.isArray(data?.assets) ? data.assets : [];
      // 近い順がそのまま成果物。並べ替えない。ページングも無い。
      setAssets(batch);
      assetsNextOffsetRef.current = batch.length;
      setHasMoreAssets(false);
    } catch (e: unknown) {
      if (requestId !== assetsRequestSeqRef.current) return;
      setError(readError(e, t('photos.errors.similarSearch', 'Failed to find similar photos')));
    } finally {
      if (requestId === assetsRequestSeqRef.current) setLoading(false);
    }
  }, [apiBasePath, isSharedGallery, setSimilarMode, t]);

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
    // 「似た写真」の結果は自前で入れてある。抜けた瞬間 (similarSource が
    // null に戻る) にこの effect が通常検索を取り直す。
    if (similarSource) return;
    loadAssets();
  }, [activeClusterId, activePersonId, loadAssets, similarSource, tab]);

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
    // 検索タブだけ。他のタブの資産は同じ型を使い回しているだけで、
    // サーバーは `match_frame_ms` を載せていない。
    setPreviewStartMs(tab === 'search' ? matchFrameMs(asset) : null);
    void openDetail(asset);
  };

  const closeFullPreview = useCallback(() => {
    setPreviewAsset(null);
    setPreviewItems([]);
    setPreviewStartMs(null);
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
      // URL 復元は検索結果を経由していないので、当たった時刻は無い。
      setPreviewStartMs(null);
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
    replaceVisibleAsset({ ...asset, derivative_status: 'pending', derivative_error: null });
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
    if (!photoDerivativeGenerationEnabled) return null;
    const status = asset.derivative_status || '';
    // The schema knows three states: `pending` (ingested or queued for
    // (re)generation — the worker's preview run takes seconds), `ready` and
    // `error` (with the message; a missing original is one of those). The
    // old "generating" / "missing" values never passed the column's CHECK,
    // so this badge never actually showed until now.
    const busy = regeneratingPreviewIds.has(asset.id) || status === 'pending';
    const failed = status === 'error';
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
            borderRadius: 'var(--radius-1)',
            // Both badges below sit on the thumbnail, so their plate, hairline
            // and glyph come from the on-media family: --border-strong reads as
            // a dark line on a near-black plate once the chrome goes light.
            background: 'var(--on-media-plate)',
            border: '1px solid var(--on-media-border)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--on-media-text)',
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
          borderRadius: 'var(--radius-1)',
          // A destructive plate over media. There is no on-media danger *fill*,
          // so this takes the solid, which carries --on-solid in both themes;
          // the ring stays on-media because the plate is red either way.
          background: 'var(--danger-solid)',
          border: '1px solid var(--on-media-border)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--on-solid)',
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
    // 前の資産の時刻は持ち越さない。送った先が自分のヒット時刻を持っているなら
    // そこから始める — サムネイルに出ている時刻とプレイヤーの開始位置が食い違うと、
    // バッジが何を指しているのか分からなくなる。この項は検索の応答にしか付かないので、
    // 他のタブから開いたプレビューでは常に null になる。
    setPreviewStartMs(matchFrameMs(nextAsset));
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
      videoStartMs={previewStartMs}
      onPrev={hasPreviewPrev ? () => movePreview(-1) : undefined}
      onNext={hasPreviewNext ? () => movePreview(1) : undefined}
      hasPrev={hasPreviewPrev}
      hasNext={hasPreviewNext}
      shareToken={shareToken}
      shareSubPath={previewAsset.share_path || previewAsset.virtual_path.replace(/^\/+/, '')}
      onFindSimilarPhotos={isSharedGallery ? undefined : () => {
        const source = previewAsset;
        requestCloseFullPreview();
        void runSimilarSearch(source);
      }}
    />
  ) : null;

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

  // 融合検索と近傍検索の並びはサーバーの成果物。SSE の差分で並べ替えない。
  const serverOrderedAssets = tab === 'search' && (similarSource !== null || query.trim().length > 0);

  const assetFilterSnapshot = useMemo<AssetFilterSnapshot>(() => ({
    query: tab === 'search' ? query : '',
    camera: tab === 'search' ? camera : '',
    gpsBounds: tab === 'search' ? gpsBounds : null,
    dateFrom: tab === 'search' ? dateFrom : '',
    dateTo: tab === 'search' ? dateTo : '',
    selectedClusterId: tab === 'search' ? selectedClusterId : '',
  }), [camera, dateFrom, dateTo, gpsBounds, query, selectedClusterId, tab]);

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
        case 'derivatives_invalidated':
          // Every asset's derivative status changed at once; a reload shows
          // the `generating` badges instead of preview URLs that now 404.
          needsAssetsReload = true;
          needsFocusedAssetsReload = activePersonId !== null || activeClusterId !== null;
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
        setAssets((prev) => updatedAssets.reduce((next, asset) => (
          serverOrderedAssets
            // 並びが成果物のときは、その場で差し替えるだけ。
            ? next.map((item) => (item.id === asset.id ? asset : item))
            : upsertPhotoAsset(next, asset, assetFilterSnapshot)
        ), prev));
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
    if (needsAssetsReload && activePersonId === null && activeClusterId === null && similarSource === null) {
      void loadAssets(true);
    }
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
    serverOrderedAssets,
    similarSource,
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

  const { zoom: galleryZoom } = useGalleryZoom({
    scrollRef: galleryScrollRef,
    // 人物詳細と通常ギャラリーは別の <main> を描くので、切り替わったら
    // ホイール / ピンチのリスナーを新しいノードに貼り直す。
    containerKey: activeFocusPerson,
  });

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

  /** 選択 1 件から「似た写真」へ。カードがこの画面に無い (場所タブなど) 場合は
   *  ファイル名のために詳細を 1 回引く。 */
  const findSimilarToSelection = useCallback(async () => {
    const [onlyId] = Array.from(selectedPhotoIds);
    if (onlyId == null) return;
    const known = assets.find((item) => item.id === onlyId)
      ?? personAssets.find((item) => item.id === onlyId);
    if (known) {
      await runSimilarSearch(known);
      return;
    }
    try {
      const { data } = await apiClient.get<PhotoAssetDetail>(`${apiBasePath}/assets/${onlyId}`);
      await runSimilarSearch(data.asset);
    } catch (e: unknown) {
      setError(readError(e, t('photos.errors.similarSearch', 'Failed to find similar photos')));
    }
  }, [apiBasePath, assets, personAssets, runSimilarSearch, selectedPhotoIds, t]);

  const photoSelectionActions: PhotoSelectionToolbarAction[] = [{
    key: 'add-to-album',
    label: t('photos.albums.addSelected', {
      count: selectedPhotoIds.size,
      defaultValue: 'Add {{count}} to album',
    }),
    icon: <FolderOpen size={18} />,
    onClick: () => setAlbumPickerOpen(true),
    tone: 'accent',
  }];
  if (!isSharedGallery) {
    photoSelectionActions.push({
      key: 'find-similar',
      label: t('photos.similar.action', 'Find similar photos'),
      icon: <Sparkles size={18} />,
      onClick: () => void findSimilarToSelection(),
      // 近傍は 1 枚の画像ベクトルからしか引けない。
      disabled: selectedPhotoIds.size !== 1,
    });
  }

  const photoSelectionToolbar = (
    <PhotoSelectionToolbar
      open={canSelectPhotos && photoSelectionMode}
      selectedCount={selectedPhotoIds.size}
      alignRight={selectionToolbarAlignRight}
      closeLabel={t('common.cancel', 'Cancel')}
      onClose={photoSelection.clearSelection}
      actions={photoSelectionActions}
    />
  );

  const handleTabNavigation = (nextTab: PhotoTab) => {
    photoSelection.clearSelection();
    setAlbumPickerOpen(false);
    setSimilarMode(null);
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
      className={tab === id ? 'ui-primary-action photo-tab' : 'ui-secondary-action photo-tab'}
    >
      {icon}
      {label}
    </button>
  );

  const photoNavigationHeader = (
    <div className="photo-nav-header">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-5)', marginBottom: 'var(--space-5)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', minWidth: 0 }}>
          {onMenuClick && (
            <button onClick={onMenuClick} className="mobile-only-flex glass ui-drawer-button">
              <Menu size={20} />
            </button>
          )}
          <div>
            <h2 style={{ fontSize: 'var(--text-page-title)', fontWeight: 'var(--weight-bold)', margin: 0, display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
              <ImageIcon size={24} /> {t('sidebar.menu.photos', 'Photos')}
            </h2>
            <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', marginTop: 'var(--space-2)' }}>
              {summaryText}
            </div>
          </div>
        </div>
      </div>

      <div
        className="photo-tabs"
        style={{ gridTemplateColumns: `repeat(${isSharedGallery ? 4 : 6}, minmax(100px, 1fr))` }}
      >
        {tabButton('timeline', <CalendarDays size={16} />, t('photos.tabs.timeline', 'Timeline'))}
        {!isSharedGallery && tabButton('albums', <FolderOpen size={16} />, t('photos.tabs.albums', 'Albums'))}
        {tabButton('people', <Users size={16} />, t('photos.tabs.people', 'People'))}
        {!isSharedGallery && tabButton('places', <MapPin size={16} />, t('photos.tabs.places', 'Places'))}
        {tabButton('search', <Search size={16} />, t('photos.tabs.search', 'Search'))}
        {tabButton('similar', <Layers size={16} />, t('photos.tabs.similar', 'Similar'))}
      </div>

      {error && (
        <div style={{ marginBottom: 'var(--space-5)', padding: 'var(--space-5)', borderRadius: 'var(--radius-2)', color: 'var(--danger)', background: 'var(--danger-soft)', border: '1px solid var(--danger-border)' }}>
          {error}
        </div>
      )}
    </div>
  );

  const assetTile = (asset: PhotoAsset, items: PhotoAsset[]) => {
    const selected = selectedPhotoIds.has(asset.id);
    // 当たった時刻は検索タブにしか無い (他のタブは同じ型を別の経路で埋めている)。
    const matchMs = tab === 'search' ? matchFrameMs(asset) : null;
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
        // The floor the photo sits on, and the label color anything drawn over
        // it inherits; neither follows the theme.
        background: 'var(--media-ground)',
        color: 'var(--on-media-text)',
        textAlign: 'left',
        aspectRatio: '1 / 1',
        display: 'block',
        minWidth: 0,
        backdropFilter: 'none',
      }}
      title={asset.filename}
      aria-label={asset.filename}
    >
      <div style={{ position: 'relative', width: '100%', height: '100%', background: 'var(--media-ground)', overflow: 'hidden', borderRadius: 0 }}>
        <SmartThumbnailImage
          src={galleryThumbnailUrl(asset)}
          alt=""
          fallback={
            <span className="status-pane">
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
        {matchMs !== null && (
          <span
            className="photo-match-badge"
            title={t('photos.search.matchedAt', { time: timecodeLabel(matchMs), defaultValue: 'Matched at {{time}}' })}
            aria-label={t('photos.search.matchedAt', { time: timecodeLabel(matchMs), defaultValue: 'Matched at {{time}}' })}
          >
            <Play size={10} fill="currentColor" strokeWidth={0} aria-hidden />
            {timecodeLabel(matchMs)}
          </span>
        )}
        {/* On the thumbnail: the unselected plate, its ring and the glyph are
            on-media (identical in every theme). The selected fill is a solid
            and carries its own label color, so it stays. */}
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
              background: selected ? 'var(--info-solid)' : 'var(--on-media-plate)',
              border: '2px solid var(--on-media-border)',
              color: 'var(--on-media-text)',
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
          padding: 'var(--space-4)',
          borderRadius: 'var(--radius-2)',
          background: 'var(--surface-hover)',
          color: 'var(--text-primary)',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          gap: 'var(--space-4)',
          textAlign: 'left',
        }}
      >
        <FaceThumbnailAvatar faceId={faceId} label={accessibleName} size={52} apiBasePath={apiBasePath} />
        <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <span className="ui-text-ellipsis" style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-bold)' }}>
            {personName || '\u00a0'}
          </span>
          <span className="ui-text-ellipsis" style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>
            {t('photos.personView.photosCount', { count: person.asset_count, defaultValue: '{{count}} photos' })}
          </span>
        </span>
      </button>
    );
  };

  if (activeFocusPerson) {
    const activePerson = activeFocusPerson;
    const activePersonName = visiblePhotoPersonName(activePerson);
    const activePersonAccessibleName = activePersonName || t('photos.unknown.face', 'Unknown face');
    const isClusterView = activeFocusType === 'cluster';
    const activeSubjectId = isClusterView ? activeCluster?.id : activePerson.id;
    return (
      <div style={{ height: '100%', overflow: 'hidden', color: 'var(--text-primary)', display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        {photoNavigationHeader}

        <div className="photo-view-body" style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: '1fr', gap: 'var(--space-5)' }}>
          <main className="photo-view-scroll"
            ref={galleryScrollRef}
            style={{
              overflowY: 'auto',
              minWidth: 0,
              touchAction: 'pan-y',
            }}
          >
            <section className="glass" style={{ borderRadius: 'var(--radius-2)', padding: 'var(--pad-card)', marginBottom: 'var(--space-5)' }}>
              <div style={{ display: 'flex', gap: 'var(--space-5)', alignItems: 'center', minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)', flexWrap: 'wrap' }}>
                  <FaceThumbnailAvatar
                    faceId={getPersonAvatarFaceId(activePerson)}
                    label={activePersonAccessibleName}
                    size={80}
                    apiBasePath={apiBasePath}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', marginBottom: 'var(--space-4)' }}>
                      {t('photos.personView.name', 'Name')}
                    </div>
                    {canEditPeople ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', minWidth: 0 }}>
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
                          style={{ minWidth: 0 }}
                          placeholder={t('photos.placeholders.name', 'Name')}
                        />
                        <div style={{ display: 'flex', gap: 'var(--space-4)', alignItems: 'center', flexWrap: 'nowrap' }}>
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
                          padding: 'var(--space-5)',
                          borderRadius: 'var(--radius-3)',
                          background: 'var(--surface-hover)',
                          color: 'var(--text-primary)',
                          fontSize: 'var(--text-3)',
                          fontWeight: 'var(--weight-bold)',
                          lineHeight: 'var(--leading-tight)',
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
                gap: 'var(--space-3) var(--space-4)',
                marginTop: 'var(--space-5)',
              }}>
                <div className="glass" style={{ borderRadius: 'var(--radius-2)', padding: 'var(--space-3) var(--space-4)', display: 'inline-flex', alignItems: 'baseline', gap: 'var(--space-2)' }}>
                  <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-1)' }}>{t('photos.personView.photos', 'Photos')}</span>
                  <strong style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-bold)' }}>{activePerson.asset_count}</strong>
                </div>
                <div className="glass" style={{ borderRadius: 'var(--radius-2)', padding: 'var(--space-3) var(--space-4)', display: 'inline-flex', alignItems: 'baseline', gap: 'var(--space-2)' }}>
                  <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-1)' }}>{t('photos.personView.clusters', 'Clusters')}</span>
                  <strong style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-bold)' }}>{activePerson.cluster_ids.length}</strong>
                </div>
                <div className="glass" style={{ borderRadius: 'var(--radius-2)', padding: 'var(--space-3) var(--space-4)', display: 'inline-flex', alignItems: 'baseline', gap: 'var(--space-2)' }}>
                  <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-1)' }}>ID</span>
                  <strong style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-bold)' }}>{activeSubjectId ?? '—'}</strong>
                </div>
              </div>
            </section>

            <section className="glass" style={{ borderRadius: 'var(--radius-2)', padding: 'var(--space-5)' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-4)', marginBottom: 'var(--space-4)', flexWrap: 'wrap' }}>
                <strong style={{ fontSize: 'var(--text-3)' }}>{t('photos.personView.photosTitle', 'Photos')}</strong>
                <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>
                  {t('photos.personView.photosCount', { count: personAssets.length, defaultValue: '{{count}} photos' })}
                </span>
              </div>
              {loadingPersonAssets && personAssets.length === 0 ? (
                <EmptyState icon={<Loader2 size={22} className="animate-spin" />} label={t('photos.loading.photos', 'Loading photos...')} />
              ) : personAssets.length === 0 ? (
                <EmptyState icon={<ImageIcon size={42} />} label={t('photos.personView.noPhotos', 'No photos for this person')} />
              ) : (
                <div className="photo-person-grid" style={{ display: 'grid', gridTemplateColumns: personGridColumns }}>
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

      <div className="photo-gallery-body" style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: '1fr', gap: 'var(--space-5)' }}>
        <main className="photo-gallery-scroll"
          ref={galleryScrollRef}
          style={{
            overflowY: 'auto',
            minWidth: 0,
            touchAction: 'pan-y',
          }}
        >
          {tab === 'search' && (
            <>
              <PhotoFilterBar
                values={filterValues}
                onChange={updateFilterValues}
                people={people}
                cameraOptions={cameraOptions}
                getAvatarFaceId={getPersonAvatarFaceId}
                apiBasePath={apiBasePath}
                onOpenMapPicker={() => setMapPickerOpen(true)}
              />
              {/* CLIP 側だけが落ちた回は、語彙・テキストの結果は出ている。
                  「何も出ない」ではなく「意味検索が今は効いていない」と言う。 */}
              {searchDegraded.includes('clip') && (
                <div
                  role="status"
                  style={{
                    marginBottom: 'var(--space-5)',
                    padding: 'var(--space-4) var(--space-5)',
                    borderRadius: 'var(--radius-2)',
                    border: '1px solid var(--warning-border)',
                    background: 'var(--warning-soft)',
                    color: 'var(--text-primary)',
                    fontSize: 'var(--text-2)',
                  }}
                >
                  {t('photos.search.degradedClip', 'Semantic (image) search is temporarily unavailable; only text matching is in use.')}
                </div>
              )}
              {!isSharedGallery && (
                <PhotoLabelChips
                  apiBasePath={apiBasePath}
                  selected={selectedLabels}
                  onToggle={toggleLabel}
                />
              )}
            </>
          )}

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
                    <div className="photo-gallery-bar"
                      style={{
                        position: 'sticky',
                        // Stick 2px above the scrollport edge: sticky +
                        // backdrop-filter rounds fractionally in Chromium and
                        // otherwise leaves a slit where photos peek through.
                        top: '-2px',
                        zIndex: 30,
                        display: 'flex',
                        alignItems: 'baseline',
                        gap: 'var(--space-4)',
                        // Chrome, not on-media: the labels in this bar are
                        // --text-primary / --text-muted, so the bar has to
                        // invert with them even though photos scroll under it.
                        background: 'var(--panel-strong)',
                        backdropFilter: 'blur(10px)',
                        WebkitBackdropFilter: 'blur(10px)',
                      }}
                    >
                      <span style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-bold)' }}>{label}</span>
                      <span style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>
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
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
              {similarSource && (
                <section
                  className="glass"
                  style={{
                    borderRadius: 'var(--radius-2)',
                    padding: 'var(--space-4) var(--space-5)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 'var(--space-4)',
                  }}
                >
                  <Sparkles size={16} style={{ flex: '0 0 auto', color: 'var(--accent-primary)' }} />
                  <span className="ui-text-ellipsis" style={{ minWidth: 0, flex: 1, fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)' }}>
                    {t('photos.similar.chip', {
                      filename: similarSource.filename,
                      defaultValue: 'Similar to {{filename}}',
                    })}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSimilarMode(null)}
                    className="ui-icon-button"
                    aria-label={t('photos.similar.clear', 'Back to search')}
                    title={t('photos.similar.clear', 'Back to search')}
                  >
                    <X size={14} />
                  </button>
                </section>
              )}
              {searchPeopleCandidates.length > 0 && (
                <section className="glass" style={{ borderRadius: 'var(--radius-2)', padding: 'var(--space-5)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-4)', marginBottom: 'var(--space-4)', flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 'var(--text-3)' }}>{t('photos.search.peopleCandidates', 'People matches')}</strong>
                    <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>
                      {t('photos.counts.items', { count: searchPeopleCandidates.length, defaultValue: '{{count}} items' })}
                    </span>
                  </div>
                  <div className="photo-candidate-grid"
                    style={{
                      display: 'grid',
                      gap: 'var(--space-4)',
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
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
              {similarGroups.map((group) => {
                const groupAssets = group.items.map((item) => item.asset);
                return (
                  <section key={group.id} className="glass" style={{ borderRadius: 'var(--radius-2)', padding: 'var(--space-5)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-4)', marginBottom: 'var(--space-4)' }}>
                      <div>
                        <strong>{translateSimilarityReason(group.reason)}</strong>
                        <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)', marginLeft: 'var(--space-4)' }}>
                          {typeof group.score === 'number' ? `${Math.round(group.score * 100)}%` : ''}
                        </span>
                      </div>
                      {!shareToken && (
                        <button onClick={() => duplicateDelete.open(group)} className="ui-secondary-action">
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
        apiBasePath={apiBasePath}
        onApply={(next) => {
          updateFilterValues({ gpsBounds: next });
          setMapPickerOpen(false);
        }}
        onClear={() => {
          updateFilterValues({ gpsBounds: null });
          setMapPickerOpen(false);
        }}
        onClose={() => setMapPickerOpen(false)}
      />

      {photoSelectionToolbar}

      <DuplicateDeleteModal
        isOpen={!!duplicateDelete.group}
        group={duplicateDelete.group}
        keepIds={duplicateDelete.keepIds}
        deleting={duplicateDelete.deleting}
        onToggleKeep={duplicateDelete.toggleKeep}
        onClose={duplicateDelete.close}
        onConfirm={duplicateDelete.confirm}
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
