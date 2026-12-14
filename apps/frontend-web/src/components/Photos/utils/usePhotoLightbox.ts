import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient, apiUrl, routes } from '../../../lib/api';
import useEventCallback from '../../../hooks/useEventCallback';
import { currentUrl, goBack, onHistoryPop } from '../../../router';
import { readError, type PhotoAsset } from '../photoShared';
import type { PhotoAssetDetail } from '../photoTypes';
import { matchFrameMs } from '../photoGallery';
import { patchAssetIn, usePhotoAssetPatches, usePhotoEvents, type PhotoEventHub } from '../photoEvents';
import { previewAssetIdFromLocation, subjectTarget, type PhotoSubject } from '../photoRoute';
import {
  PHOTO_QUERY_PARAM,
  getPhotoUiHistoryEntry,
  setPhotoIdInUrl,
  updatePhotoUiHistoryTarget,
  writePhotoUiHistoryEntry,
  type PhotoUiHistoryEntry,
} from '../photoUiHistory';

interface UsePhotoLightboxOptions {
  shareToken?: string;
  isShared: boolean;
  /** The person or cluster open under the photo: its entry carries it, for Back in a shared gallery. */
  subject: PhotoSubject | null;
  /** The view's stream: the hook runs in the view, above the stream's context. */
  hub: PhotoEventHub;
  onError: (message: string | null) => void;
}

/** The focus would stay on the tile under the preview, and its keys would go there. */
const blurActiveElement = () => {
  const activeElement = document.activeElement;
  if (activeElement instanceof HTMLElement && activeElement !== document.body && activeElement !== document.documentElement) {
    activeElement.blur();
  }
};

/**
 * The photo open over a photo view, and the list it steps through.
 *
 * The open photo is in the URL (`?photo=`, or the history entry's marker in
 * a shared gallery), so Back closes it rather than leaving the gallery and a
 * reload opens it again. The detail (faces) is read after the photo opens;
 * until then the preview shows the photo alone.
 */
export const usePhotoLightbox = ({ shareToken, isShared, subject, hub, onError }: UsePhotoLightboxOptions) => {
  const { t } = useTranslation();
  const [asset, setAsset] = useState<PhotoAsset | null>(null);
  const [items, setItems] = useState<PhotoAsset[]>([]);
  const [detail, setDetail] = useState<PhotoAssetDetail | null>(null);
  // 検索でその動画を当てたキーフレームの時刻。プレビューを**その位置から**開く
  // ためだけの値で、資産ごとに 1 回しか意味を持たない (次の資産へ送ったら消す)。
  const [startMs, setStartMs] = useState<number | null>(null);
  const historyEntryRef = useRef<PhotoUiHistoryEntry | null>(null);
  const openIdRef = useRef<number | null>(null);
  // ?photo= の URL 同期。復元が終わるまでは書き込みを止めて、
  // マウント直後に asset=null でパラメータを消してしまわないようにする。
  const urlSyncReadyRef = useRef(isShared);

  const loadDetail = useCallback(async (target: PhotoAsset) => {
    onError(null);
    try {
      const { data } = await apiClient.get<PhotoAssetDetail>(apiUrl(routes.photoAsset, { id: target.id }, { share: shareToken }));
      setDetail(data);
    } catch (e: unknown) {
      onError(readError(e, t('photos.errors.loadDetail')));
    }
  }, [shareToken, onError, t]);

  /** Opens `target` among `list`; `startAt` is where a video starts (the search's match). */
  const open = useEventCallback((target: PhotoAsset, list: PhotoAsset[] = [target], startAt: number | null = null) => {
    blurActiveElement();
    const currentEntry = getPhotoUiHistoryEntry();
    if (currentEntry?.kind === 'preview' && currentEntry.pathname === window.location.pathname) {
      historyEntryRef.current = currentEntry;
    }
    const alreadyHasPreviewHistory = currentEntry?.kind === 'preview'
      && currentEntry.pathname === window.location.pathname
      && currentEntry.id === historyEntryRef.current?.id;
    if (!alreadyHasPreviewHistory) {
      const previewUrl = currentUrl();
      if (!isShared) previewUrl.searchParams.set(PHOTO_QUERY_PARAM, String(target.id));
      historyEntryRef.current = writePhotoUiHistoryEntry('push', 'preview', String(target.id), previewUrl, {
        subject: subject ? subjectTarget(subject) : undefined,
      });
    }
    setDetail(null);
    setItems(list.length > 0 ? list : [target]);
    setAsset(target);
    setStartMs(startAt);
    void loadDetail(target);
  });

  const close = useCallback(() => {
    setAsset(null);
    setItems([]);
    setStartMs(null);
    setDetail(null);
  }, []);

  /** The close button and Escape: Back when the preview pushed the entry, so the next Back is not a dead one. */
  const requestClose = useCallback(() => {
    const historyEntry = historyEntryRef.current;
    if (historyEntry && getPhotoUiHistoryEntry()?.id === historyEntry.id) {
      goBack();
      return;
    }
    historyEntryRef.current = null;
    close();
    if (!isShared) setPhotoIdInUrl(null);
  }, [close, isShared]);

  /** Leaves the preview for an entry that replaces its own (a face opens the person): no Back. */
  const dismiss = useCallback(() => {
    historyEntryRef.current = null;
    close();
  }, [close]);

  // URL の ?photo= からの復元 (マウント時/popstate 時) に使う
  const openById = useCallback(async (assetId: number) => {
    try {
      const { data } = await apiClient.get<PhotoAssetDetail>(apiUrl(routes.photoAsset, { id: assetId }, { share: shareToken }));
      blurActiveElement();
      setDetail(data);
      setItems([data.asset]);
      setAsset(data.asset);
      // URL 復元は検索結果を経由していないので、当たった時刻は無い。
      setStartMs(null);
      return true;
    } catch {
      return false;
    }
  }, [shareToken]);

  const index = useMemo(() => (asset ? items.findIndex((item) => item.id === asset.id) : -1), [asset, items]);
  const hasPrev = index > 0;
  const hasNext = index !== -1 && index < items.length - 1;

  const move = useCallback((offset: -1 | 1) => {
    if (index === -1) return;
    const next = items[index + offset];
    if (!next) return;
    setDetail(null);
    setAsset(next);
    // 前の資産の時刻は持ち越さない。送った先が自分のヒット時刻を持っているなら
    // そこから始める — サムネイルに出ている時刻とプレイヤーの開始位置が食い違うと、
    // バッジが何を指しているのか分からなくなる。この項は検索の応答にしか付かないので、
    // 他のタブから開いたプレビューでは常に null になる。
    setStartMs(matchFrameMs(next));
    void loadDetail(next);
  }, [index, items, loadDetail]);

  useEffect(() => {
    openIdRef.current = asset?.id ?? null;
    const currentEntry = getPhotoUiHistoryEntry();
    if (asset && currentEntry?.kind === 'preview' && currentEntry.id === historyEntryRef.current?.id) {
      updatePhotoUiHistoryTarget('preview', String(asset.id));
    }
    if (isShared || !urlSyncReadyRef.current) return;
    setPhotoIdInUrl(asset?.id ?? null);
  }, [asset, isShared]);

  useEffect(() => {
    const restore = async () => {
      const initialEntry = getPhotoUiHistoryEntry();
      if (initialEntry?.kind === 'preview') historyEntryRef.current = initialEntry;
      const assetId = previewAssetIdFromLocation(initialEntry, window.location.search, isShared);
      if (assetId != null && !(await openById(assetId)) && !isShared) setPhotoIdInUrl(null);
      urlSyncReadyRef.current = true;
    };
    void restore();

    const onPopState = () => {
      const entry = getPhotoUiHistoryEntry();
      const current = entry?.pathname === window.location.pathname ? entry : null;
      historyEntryRef.current = current?.kind === 'preview' ? current : null;
      const assetId = previewAssetIdFromLocation(current, window.location.search, isShared);
      if (assetId == null) {
        if (openIdRef.current != null) close();
      } else if (openIdRef.current !== assetId) {
        void openById(assetId);
      }
    };
    return onHistoryPop(onPopState);
  }, [close, isShared, openById]);

  // Closed when its photo goes; brought up to date when it changes.
  usePhotoEvents((batch) => {
    if (batch.anyDeleted) {
      setDetail((prev) => (prev && !batch.isDeleted(prev.asset) ? prev : null));
      setAsset((prev) => (prev && !batch.isDeleted(prev) ? prev : null));
      setItems((prev) => prev.filter((item) => !batch.isDeleted(item)));
    }
    const openId = openIdRef.current;
    // Who is in a photo changed (a face moved, a person named), or anything may have: the open
    // photo's detail is read again (live-sync-photos-2026-12-15.md P5). Which photo a people change
    // is about never reaches the page (`redact_photo_event_for_client`, SR-62), so any of them does.
    if (openId !== null && !batch.changedAssetIds.has(openId) && (batch.resync || batch.has('people_changed'))) {
      void apiClient.get<PhotoAssetDetail>(apiUrl(routes.photoAsset, { id: openId }, { share: shareToken }))
        .then(({ data }) => setDetail((prev) => (prev?.asset.id === openId ? data : prev)))
        .catch(() => undefined);
      return;
    }
    if (openId === null || !batch.changedAssetIds.has(openId)) return;
    void batch.details().then((details) => {
      const changed = details.get(openId);
      if (!changed || changed === 'gone') return;
      setDetail((prev) => (prev?.asset.id === openId ? changed : prev));
      setAsset((prev) => (prev?.id === openId ? changed.asset : prev));
      setItems((prev) => prev.map((item) => (item.id === openId ? changed.asset : item)));
    });
  }, hub);

  usePhotoAssetPatches((patch) => {
    setItems((prev) => patchAssetIn(prev, patch));
    setAsset((prev) => (prev?.id === patch.id ? { ...prev, ...patch } : prev));
    setDetail((prev) => (prev?.asset.id === patch.id ? { ...prev, asset: { ...prev.asset, ...patch } } : prev));
  }, hub);

  return {
    asset,
    /** The detail of the open photo once read; before that the photo with no faces. */
    detail: asset ? (detail?.asset.id === asset.id ? detail : { asset, faces: [] }) : null,
    startMs,
    open,
    requestClose,
    dismiss,
    move,
    hasPrev,
    hasNext,
  };
};

export type PhotoLightboxState = ReturnType<typeof usePhotoLightbox>;
