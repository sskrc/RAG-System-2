import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, Film, Image as ImageIcon, Images, MapPin, Search, Users, X } from 'lucide-react';

import SelectMenu from '../common/SelectMenu';
import { useImeAwareDebouncedInput } from '../../hooks/useImeAwareDebouncedInput';
import { isImeComposing } from '../../utils/ime';
import FaceThumbnailAvatar from './FaceThumbnailAvatar';
import PhotoDatePicker from './PhotoDatePicker';
import type { GpsBoundsValue } from './MapAreaPicker';
import type { PhotoPerson } from './photoTypes';
import { visiblePhotoPersonName } from './photoTypes';
import type { PhotoMediaTypeFilter } from './photoGallery';

export interface PhotoCameraOption {
  key: string;
  label: string;
  search_text: string;
  asset_count: number;
}

/** 検索タブの絞り込み条件。値は `PhotoExplorer` が持つ — 資産リクエストの
 *  ペイロード生成 (`buildPhotoSearchPayload`)、SSE 差分の再判定
 *  (`assetFilterSnapshot`)、イベント購読のスコープ (`photoEventQuery`) が
 *  同じ値を読むため。ここで閉じるのは「開いている / フォーカスされている」
 *  という表示だけの状態。 */
export interface PhotoFilterValues {
  query: string;
  camera: string;
  dateFrom: string;
  dateTo: string;
  gpsBounds: GpsBoundsValue | null;
  selectedPersonIds: number[];
  personMatch: 'any' | 'all';
  selectedClusterId: number | '';
  mediaType: PhotoMediaTypeFilter;
}

const isMediaTypeFilter = (value: string): value is PhotoMediaTypeFilter =>
  value === '' || value === 'image' || value === 'video';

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
  onOpenMapPicker,
}) => {
  const { t } = useTranslation();
  const {
    query,
    camera,
    dateFrom,
    dateTo,
    gpsBounds,
    selectedPersonIds,
    personMatch,
    selectedClusterId,
    mediaType,
  } = values;
  const [cameraInputFocused, setCameraInputFocused] = useState(false);
  // The two free-text fields each send a search, so they reach the owner
  // only when the typing pauses and never mid-composition (PA-241). The
  // owner's `query` / `camera` are the values searched for; the inputs show
  // what is being typed.
  const queryField = useImeAwareDebouncedInput(query, (next) => onChange({ query: next }));
  const cameraField = useImeAwareDebouncedInput(camera, (next) => onChange({ camera: next }));
  const cameraDraft = cameraField.input.value;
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
    const needle = cameraDraft.trim().toLowerCase();
    if (!needle) return cameraOptions;
    return cameraOptions.filter((option) => option.search_text.toLowerCase().includes(needle));
  }, [cameraDraft, cameraOptions]);
  const showCameraSuggestions = cameraInputFocused;
  const selectCameraSuggestion = (option: PhotoCameraOption) => {
    cameraField.commitNow(option.label);
    setCameraInputFocused(false);
  };

  return (
    <section className="glass" style={{ position: 'relative', zIndex: 100, overflow: 'visible', padding: 'var(--space-5)', borderRadius: 'var(--radius-2)', marginBottom: 'var(--space-5)' }}>
      <div className="photo-filter-grid" style={{ display: 'grid', gap: 'var(--space-4)', alignItems: 'center' }}>
        <div style={{ position: 'relative' }}>
          <Search size={16} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
          {/* 入口は 1 つ。内容・人物・場所・画像内の文字を同じ 1 本のクエリで
              引く (トグルは 2026-09-20 に撤去)。 */}
          <input
            {...queryField.input}
            className="glass-input"
            style={{ paddingLeft: 'var(--space-9)' }}
            placeholder={t('photos.searchPlaceholder', 'Search photos')}
          />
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
                    className={selected ? 'photo-picker-option is-selected' : 'photo-picker-option'}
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
            {...cameraField.input}
            onChange={(e) => {
              cameraField.input.onChange(e);
              setCameraInputFocused(true);
            }}
            onFocus={() => setCameraInputFocused(true)}
            onBlur={() => setCameraInputFocused(false)}
            onKeyDown={(e) => {
              // Escape cancels a conversion and Enter confirms one; neither is
              // meant for the suggestions (PA-282).
              if (isImeComposing(e)) return;
              if (e.key === 'Escape') {
                setCameraInputFocused(false);
                return;
              }
              if (e.key === 'Enter' && cameraDraft.trim().length > 0 && showCameraSuggestions && cameraSuggestions.length > 0) {
                e.preventDefault();
                selectCameraSuggestion(cameraSuggestions[0]);
                return;
              }
              cameraField.input.onKeyDown(e);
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
        <SelectMenu
          value={mediaType}
          onChange={(value) => {
            if (isMediaTypeFilter(value)) onChange({ mediaType: value });
          }}
          ariaLabel={t('photos.mediaFilter.label', 'Type')}
          options={[
            { value: '', label: t('photos.mediaFilter.all', 'All'), icon: Images },
            { value: 'image', label: t('photos.mediaFilter.image', 'Photos'), icon: ImageIcon },
            { value: 'video', label: t('photos.mediaFilter.video', 'Videos'), icon: Film },
          ]}
        />
        <PhotoDatePicker value={dateFrom} onChange={(value) => onChange({ dateFrom: value })} max={dateTo || undefined} placeholder={t('photos.dateFromPlaceholder', 'From')} ariaLabel={t('photos.dateFromPlaceholder', 'From')} />
        <div style={{ display: 'flex', gap: 'var(--space-4)' }}>
          <PhotoDatePicker value={dateTo} onChange={(value) => onChange({ dateTo: value })} min={dateFrom || undefined} placeholder={t('photos.dateToPlaceholder', 'To')} ariaLabel={t('photos.dateToPlaceholder', 'To')} />
          {(queryField.input.value || cameraDraft || gpsBounds || dateFrom || dateTo || selectedPersonIds.length > 0 || selectedClusterId || mediaType) && (
            <button
              onClick={() => {
                // Through the fields, so an edit still waiting for its pause
                // is dropped instead of landing after the reset.
                queryField.commitNow('');
                cameraField.commitNow('');
                onChange({
                  gpsBounds: null,
                  dateFrom: '',
                  dateTo: '',
                  selectedPersonIds: [],
                  personMatch: 'any',
                  selectedClusterId: '',
                  mediaType: '',
                });
              }}
              className="glass"
              aria-label={t('photos.buttons.clearFilters', 'Clear filters')}
              title={t('photos.buttons.clearFilters', 'Clear filters')}
              style={{ width: '42px', borderRadius: 'var(--radius-2)', color: 'var(--text-primary)', cursor: 'pointer' }}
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
