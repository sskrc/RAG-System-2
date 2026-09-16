import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, MapPin, Search, Sparkles, Users, X } from 'lucide-react';

import FaceThumbnailAvatar from './FaceThumbnailAvatar';
import PhotoDatePicker from './PhotoDatePicker';
import type { GpsBoundsValue } from './MapAreaPicker';
import type { PhotoPerson } from './photoTypes';
import { visiblePhotoPersonName } from './photoTypes';

export interface PhotoCameraOption {
  key: string;
  label: string;
  search_text: string;
  asset_count: number;
}

/** 検索タブの絞り込み条件。値は `PhotoExplorer` が持つ — 資産リクエストの
 *  ペイロード生成 (`buildAssetSearchPayload`)、SSE 差分の再判定
 *  (`assetFilterSnapshot`)、イベント購読のスコープ (`photoEventQuery`) が
 *  同じ値を読むため。ここで閉じるのは「開いている / フォーカスされている」
 *  という表示だけの状態。 */
export interface PhotoFilterValues {
  query: string;
  camera: string;
  aiSearch: boolean;
  dateFrom: string;
  dateTo: string;
  gpsBounds: GpsBoundsValue | null;
  selectedPersonIds: number[];
  personMatch: 'any' | 'all';
  selectedClusterId: number | '';
}

type SearchPersonFilterOption =
  | { key: 'all'; kind: 'all'; id: null; label: string; count: null; faceId: null }
  | { key: string; kind: 'person'; id: number; label: string; count: number; faceId: number | null };

interface PhotoFilterBarProps {
  values: PhotoFilterValues;
  /** 変更した項目だけを渡す。呼び出し側が 1 つの状態にまとめて反映する。 */
  onChange: (patch: Partial<PhotoFilterValues>) => void;
  people: PhotoPerson[];
  cameraOptions: PhotoCameraOption[];
  /** 人物のアバター候補は face クラスタを引くので、解決は親に置いたまま渡す。 */
  getAvatarFaceId: (person: PhotoPerson) => number | null;
  apiBasePath: string;
  isMobile: boolean;
  isSharedGallery: boolean;
  /** 地図モーダル自体は親が `<main>` の外に描くので、開く合図だけ受け取る。 */
  onOpenMapPicker: () => void;
}

const PhotoFilterBar: React.FC<PhotoFilterBarProps> = ({
  values,
  onChange,
  people,
  cameraOptions,
  getAvatarFaceId,
  apiBasePath,
  isMobile,
  isSharedGallery,
  onOpenMapPicker,
}) => {
  const { t } = useTranslation();
  const {
    query,
    camera,
    aiSearch,
    dateFrom,
    dateTo,
    gpsBounds,
    selectedPersonIds,
    personMatch,
    selectedClusterId,
  } = values;
  const [cameraInputFocused, setCameraInputFocused] = useState(false);
  const [personPickerOpen, setPersonPickerOpen] = useState(false);
  const personPickerRef = useRef<HTMLDivElement | null>(null);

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

  const personFilterOptions: SearchPersonFilterOption[] = [
    { key: 'all', kind: 'all', id: null, label: t('photos.anyPerson', 'Any person'), count: null, faceId: null },
    ...people.map((person) => ({
      key: `person-${person.id}`,
      kind: 'person' as const,
      id: person.id,
      label: visiblePhotoPersonName(person),
      count: person.asset_count,
      faceId: getAvatarFaceId(person),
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
      onChange({
        selectedPersonIds: selectedPersonIds.includes(option.id)
          ? selectedPersonIds.filter((id) => id !== option.id)
          : [...selectedPersonIds, option.id],
        selectedClusterId: '',
      });
    } else {
      onChange({ selectedPersonIds: [], selectedClusterId: '' });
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
    onChange({ camera: option.label });
    setCameraInputFocused(false);
  };

  return (
    <section className="glass" style={{ position: 'relative', zIndex: 100, overflow: 'visible', padding: 'var(--space-5)', borderRadius: 'var(--radius-2)', marginBottom: 'var(--space-5)' }}>
      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '2fr 1fr 1fr 140px 140px 140px', gap: 'var(--space-4)', alignItems: 'center' }}>
        <div style={{ position: 'relative' }}>
          <Search size={16} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
          <input
            value={query}
            onChange={(e) => onChange({ query: e.target.value })}
            className="glass-input"
            style={{ paddingLeft: 'var(--space-9)', paddingRight: isSharedGallery ? undefined : 'var(--space-12)' }}
            placeholder={aiSearch
              ? t('photos.searchPlaceholderAi', 'AI search')
              : t('photos.searchPlaceholder', 'Search photos')}
          />
          {!isSharedGallery && <button
            type="button"
            onClick={() => {
              onChange({ aiSearch: !aiSearch });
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
              padding: '0 var(--space-4)',
              borderRadius: 'var(--radius-1)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 'var(--space-2)',
              fontSize: 'var(--text-2)',
              fontWeight: 'var(--weight-bold)',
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
              padding: 'var(--space-3) var(--space-9) var(--space-3) var(--space-4)',
              display: 'flex',
              alignItems: 'center',
              gap: 'var(--space-4)',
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
                  borderRadius: 'var(--radius-pill)',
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
            <span className="ui-text-ellipsis" style={{ minWidth: 0 }}>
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
                transition: 'transform var(--duration-base) var(--ease-standard)',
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
                borderRadius: 'var(--radius-2)',
                padding: 'var(--space-3)',
                border: '1px solid var(--border-color)',
                background: 'var(--panel-strong)',
                boxShadow: 'var(--shadow-lg)',
                backdropFilter: 'blur(18px)',
              }}
            >
              {selectedPersonIds.length > 1 && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-2)', padding: 'var(--space-1) var(--space-1) var(--space-3)' }}>
                  {(['any', 'all'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => onChange({ personMatch: mode })}
                      aria-pressed={personMatch === mode}
                      style={{
                        minHeight: '34px',
                        border: personMatch === mode ? '1px solid var(--accent-primary)' : '1px solid var(--border-color)',
                        borderRadius: 'var(--radius-1)',
                        background: personMatch === mode ? 'var(--info-soft)' : 'var(--surface-color)',
                        color: 'var(--text-primary)',
                        cursor: 'pointer',
                        fontSize: 'var(--text-2)',
                        fontWeight: 'var(--weight-bold)',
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
                      gap: 'var(--space-4)',
                      padding: 'var(--space-3) var(--space-4)',
                      border: 'none',
                      borderRadius: 'var(--radius-1)',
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
                          borderRadius: 'var(--radius-pill)',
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
                      <span className="ui-text-ellipsis" style={{ display: 'block', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)' }}>
                        {option.label}
                      </span>
                      {option.count !== null && (
                        <span style={{ display: 'block', marginTop: 'var(--space-1)', color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>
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
              onChange({ camera: e.target.value });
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
                onChange({ camera: cameraSuggestions[0].label });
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
                borderRadius: 'var(--radius-2)',
                padding: 'var(--space-3)',
                border: '1px solid var(--border-color)',
                background: 'var(--panel-strong)',
                boxShadow: 'var(--shadow-lg)',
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
                    padding: 'var(--space-5)',
                    color: 'var(--text-muted)',
                    fontSize: 'var(--text-2)',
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
                        gap: 'var(--space-4)',
                        padding: 'var(--space-4)',
                        border: 'none',
                        borderRadius: 'var(--radius-2)',
                        background: 'transparent',
                        color: 'var(--text-primary)',
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <span className="ui-text-ellipsis" style={{ minWidth: 0, flex: 1, fontSize: 'var(--text-3)', fontWeight: 'var(--weight-bold)' }}>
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
          onClick={onOpenMapPicker}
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
            gap: 'var(--space-4)',
            cursor: 'pointer',
            textAlign: 'left',
            border: gpsBounds ? '1px solid var(--accent-primary)' : undefined,
            background: gpsBounds ? 'var(--accent-soft)' : undefined,
            color: gpsBounds ? 'var(--text-primary)' : 'var(--text-muted)',
          }}
        >
          {/* 有効時はボタン自体が --accent-soft なので、その上に乗るラベル色を使う
              (--accent-primary は自分のティントの中では沈む)。無効時はボタンの色を継ぐ。 */}
          <MapPin size={16} style={{ flex: '0 0 auto', color: gpsBounds ? 'var(--accent-on-soft)' : undefined }} />
          <span className="ui-text-ellipsis" style={{ minWidth: 0 }}>
            {gpsBounds
              ? t('photos.mapFilter.active', 'Map area filter active')
              : t('photos.mapFilter.placeholder', 'Location (pick on map)')}
          </span>
        </button>
        <PhotoDatePicker value={dateFrom} onChange={(value) => onChange({ dateFrom: value })} max={dateTo || undefined} placeholder={t('photos.dateFromPlaceholder', 'From')} ariaLabel={t('photos.dateFromPlaceholder', 'From')} />
        <div style={{ display: 'flex', gap: 'var(--space-4)' }}>
          <PhotoDatePicker value={dateTo} onChange={(value) => onChange({ dateTo: value })} min={dateFrom || undefined} placeholder={t('photos.dateToPlaceholder', 'To')} ariaLabel={t('photos.dateToPlaceholder', 'To')} />
          {(query || camera || gpsBounds || dateFrom || dateTo || selectedPersonIds.length > 0 || selectedClusterId) && (
            <button
              onClick={() => onChange({
                query: '',
                camera: '',
                gpsBounds: null,
                dateFrom: '',
                dateTo: '',
                selectedPersonIds: [],
                personMatch: 'any',
                selectedClusterId: '',
              })}
              className="glass"
              aria-label={t('photos.buttons.clearFilters', 'Clear filters')}
              title={t('photos.buttons.clearFilters', 'Clear filters')}
              style={{ width: '42px', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-2)', color: 'var(--text-primary)', cursor: 'pointer' }}
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>
    </section>
  );
};

export default PhotoFilterBar;
