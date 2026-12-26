import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, Film, Image as ImageIcon, Images, MapPin, Search, Users, X } from 'lucide-react';

import SelectMenu from '../common/SelectMenu';
import { ShortcutModalScope } from '../../shortcuts';
import { useImeAwareDebouncedInput } from '../../hooks/useImeAwareDebouncedInput';
import { isImeComposing } from '../../utils/ime';
import FaceThumbnailAvatar from './FaceThumbnailAvatar';
import PhotoDatePicker from './PhotoDatePicker';
import type { GpsBoundsValue } from './MapAreaPicker';
import type { PhotoPerson } from './photoTypes';
import { visiblePhotoPersonName } from './photoTypes';
import type { PhotoMediaTypeFilter } from './photoGallery';
import { usePhotoCameras, type PhotoCameraOption } from './utils/usePhotoCameras';
import styles from './PhotoFilterBar.module.css';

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
  /** 人物のアバター候補は face クラスタを引くので、解決は親に置いたまま渡す。 */
  getAvatarFaceId: (person: PhotoPerson) => number | null;
  shareToken?: string;
  /** 地図モーダル自体は親が `<main>` の外に描くので、開く合図だけ受け取る。 */
  onOpenMapPicker: () => void;
  /** 同じ語でもう一度検索する (検索ボタン・Enter)。語が変わったときは onChange が検索する。 */
  onSearchAgain?: () => void;
}

const PhotoFilterBar: React.FC<PhotoFilterBarProps> = ({
  values,
  onChange,
  people,
  getAvatarFaceId,
  shareToken,
  onOpenMapPicker,
  onSearchAgain,
}) => {
  const { t } = useTranslation();
  const cameraOptions = usePhotoCameras(shareToken);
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
  // 検索ボタンと Enter: 打ちかけの語はすぐ渡し、同じ語なら読み直す。前は確定後の
  // Enter が何もせず、失敗・停止した検索をやり直す手が無かった (Issue #20、
  // github-issues-19-30-2026-12-04.md)。
  const submitQuery = () => {
    const draft = queryField.input.value;
    if (draft === query) onSearchAgain?.();
    else queryField.commitNow(draft);
  };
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
    document.addEventListener('pointerdown', closeOnPointerDown);
    return () => document.removeEventListener('pointerdown', closeOnPointerDown);
  }, [personPickerOpen]);

  const personFilterOptions: SearchPersonFilterOption[] = [
    { key: 'all', kind: 'all', id: null, label: t('photos.anyPerson'), count: null, faceId: null },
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
    ? t('photos.anyPerson')
    : selectedPersonFilters.length === 1
      ? selectedPersonFilters[0].label
      : t('photos.search.selectedPeople', { count: selectedPersonFilters.length });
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
    <section className={`glass ${styles.filterBar}`}>
      <div className={`photo-filter-grid ${styles.filterGrid}`}>
        <div className={styles.queryField}>
          <Search size={16} className={styles.queryIcon} />
          {/* 入口は 1 つ。内容・人物・場所・画像内の文字を同じ 1 本のクエリで
              引く (トグルは 2026-09-20 に撤去)。 */}
          <input
            {...queryField.input}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || isImeComposing(event)) return;
              event.preventDefault();
              submitQuery();
            }}
            className={`glass-input ${styles.queryInput}`}
            placeholder={t('photos.searchPlaceholder')}
          />
          <button
            type="button"
            className={`ui-icon-button ${styles.querySubmit}`}
            onClick={submitQuery}
            aria-label={t('photos.search.submit')}
            title={t('photos.search.submit')}
          >
            <Search size={14} aria-hidden="true" />
          </button>
        </div>
        <div ref={personPickerRef} className={styles.personPicker}>
          <button
            type="button"
            className={`glass-input ${styles.personTrigger}`}
            onClick={() => setPersonPickerOpen((open) => !open)}
            aria-haspopup="listbox"
            aria-expanded={personPickerOpen}
          >
            {!singleSelectedPerson ? (
              <span
                className={styles.personTriggerIcon}
              >
                <Users size={14} />
              </span>
            ) : (
              <FaceThumbnailAvatar faceId={singleSelectedPerson.faceId} label={singleSelectedPerson.label} size={24} shareToken={shareToken} eager />
            )}
            <span className={`ui-text-ellipsis ${styles.personTriggerLabel}`}>
              {personFilterLabel}
            </span>
            <ChevronDown
              size={16}
              className={styles.personTriggerChevron}
              style={{
                transform: `translateY(-50%) rotate(${personPickerOpen ? 180 : 0}deg)`,
              }}
            />
          </button>
          {personPickerOpen && (
            <div
              className={`ui-popup ${styles.personMenu}`}
              role="listbox"
            >
              <ShortcutModalScope onClose={() => setPersonPickerOpen(false)} />
              {selectedPersonIds.length > 1 && (
                <div className={styles.matchModeToggle}>
                  {(['any', 'all'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => onChange({ personMatch: mode })}
                      aria-pressed={personMatch === mode}
                      className={`${styles.matchModeButton} ${(personMatch === mode) ? styles.matchModeButtonSelected : styles.matchModeButtonUnselected}`}
                    >
                      {mode === 'any'
                        ? t('photos.search.matchAny')
                        : t('photos.search.matchAll')}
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
                    className={`${selected ? 'photo-picker-option is-selected' : 'photo-picker-option'} ${styles.personOption}`}
                    onClick={() => selectPersonFilter(option)}
                  >
                    {option.kind === 'all' ? (
                      <span
                        className={styles.anyPersonIcon}
                      >
                        <Users size={15} />
                      </span>
                    ) : (
                      <FaceThumbnailAvatar faceId={option.faceId} label={option.label} size={28} shareToken={shareToken} eager />
                    )}
                    <span className={styles.personOptionText}>
                      <span className={`ui-text-ellipsis ${styles.personOptionName}`}>
                        {option.label}
                      </span>
                      {option.count !== null && (
                        <span className={styles.personOptionCount}>
                          {t('photos.personView.photosCount', { count: option.count })}
                        </span>
                      )}
                    </span>
                    {selected && <Check size={14} className={styles.personOptionCheck} />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <div className={styles.cameraField}>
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
            placeholder={t('photos.cameraPlaceholder')}
            autoComplete="off"
          />
          {showCameraSuggestions && (
            <div
              className={`ui-popup ${styles.cameraSuggestions}`}
            >
              {cameraSuggestions.length === 0 ? (
                <div
                  className={styles.cameraEmpty}
                >
                  {t('photos.empty.noCameraMatches')}
                </div>
              ) : (
                cameraSuggestions.map((option) => {
                  return (
                    <button
                      key={option.key}
                      type="button"
                      className={`photo-picker-option ${styles.cameraOption}`}
                      onPointerDown={(event) => {
                        event.preventDefault();
                        selectCameraSuggestion(option);
                      }}
                      onClick={() => selectCameraSuggestion(option)}
                    >
                      <span className={`ui-text-ellipsis ${styles.cameraOptionLabel}`}>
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
            ? `${t('photos.mapFilter.active')} (${gpsBounds.min_lat.toFixed(2)}, ${gpsBounds.min_lon.toFixed(2)}) – (${gpsBounds.max_lat.toFixed(2)}, ${gpsBounds.max_lon.toFixed(2)})`
            : t('photos.mapFilter.button')}
          className={`glass-input ${styles.mapButton} ${gpsBounds ? styles.mapButtonActive : styles.mapButtonInactive}`}
        >
          {/* 有効時はボタン自体が --accent-soft なので、その上に乗るラベル色を使う
              (--accent-primary は自分のティントの中では沈む)。無効時はボタンの色を継ぐ。 */}
          <MapPin size={16} className={`${styles.mapButtonIcon} ${gpsBounds ? styles.mapButtonIconActive : ''}`} />
          <span className={`ui-text-ellipsis ${styles.mapButtonLabel}`}>
            {gpsBounds
              ? t('photos.mapFilter.active')
              : t('photos.mapFilter.placeholder')}
          </span>
        </button>
        <SelectMenu
          value={mediaType}
          onChange={(value) => {
            if (isMediaTypeFilter(value)) onChange({ mediaType: value });
          }}
          ariaLabel={t('photos.mediaFilter.label')}
          options={[
            { value: '', label: t('photos.mediaFilter.all'), icon: Images },
            { value: 'image', label: t('photos.mediaFilter.image'), icon: ImageIcon },
            { value: 'video', label: t('photos.mediaFilter.video'), icon: Film },
          ]}
        />
        <PhotoDatePicker value={dateFrom} onChange={(value) => onChange({ dateFrom: value })} max={dateTo || undefined} placeholder={t('photos.dateFromPlaceholder')} ariaLabel={t('photos.dateFromPlaceholder')} />
        <div className={styles.dateToRow}>
          <PhotoDatePicker value={dateTo} onChange={(value) => onChange({ dateTo: value })} min={dateFrom || undefined} placeholder={t('photos.dateToPlaceholder')} ariaLabel={t('photos.dateToPlaceholder')} />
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
              className={`glass ${styles.clearButton}`}
              aria-label={t('photos.buttons.clearFilters')}
              title={t('photos.buttons.clearFilters')}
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
