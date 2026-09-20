import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../../lib/api';

/**
 * ゼロショットラベル (`photo_asset_labels`) のチップ列。
 *
 * 語彙は backend の固定 42 語で、表示名は `photos.labels.<key>` (ja / en 両方)。
 * 件数は「その呼び出し元が見える範囲」の集計なので、共有ビューでは出さない
 * (所有者マウントにしか `GET {apiBase}/labels` が無い)。
 *
 * 取得は検索タブに入るたび 1 回。このコンポーネント自体が `tab === 'search'`
 * のときだけ描かれるので、マウント時の 1 回がそのまま「タブ入場ごと」になる。
 * 選択は複数可で、そのまま検索ペイロードの `labels[]` になる。
 */

interface PhotoLabelOption {
  key: string;
  asset_count: number;
}

interface PhotoLabelsResponse {
  labels?: PhotoLabelOption[];
}

interface PhotoLabelChipsProps {
  apiBasePath: string;
  selected: string[];
  onToggle: (key: string) => void;
}

const PhotoLabelChips: React.FC<PhotoLabelChipsProps> = ({ apiBasePath, selected, onToggle }) => {
  const { t } = useTranslation();
  const [labels, setLabels] = useState<PhotoLabelOption[]>([]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { data } = await apiClient.get<PhotoLabelsResponse>(`${apiBasePath}/labels`);
        if (cancelled) return;
        const rows = Array.isArray(data?.labels) ? data.labels : [];
        setLabels(rows.filter((row) => row && typeof row.key === 'string' && row.asset_count > 0));
      } catch {
        // ラベルは補助。付かない環境 (索引前・ai-worker 不在) では行ごと消える。
        if (!cancelled) setLabels([]);
      }
    })();
    return () => { cancelled = true; };
  }, [apiBasePath]);

  if (labels.length === 0) return null;

  return (
    <div className="photo-label-chips" role="group" aria-label={t('photos.labels.groupLabel', 'Categories')}>
      {labels.map((label) => {
        const isSelected = selected.includes(label.key);
        const name = t(`photos.labels.${label.key}`, label.key);
        return (
          <button
            key={label.key}
            type="button"
            onClick={() => onToggle(label.key)}
            aria-pressed={isSelected}
            title={name}
            className={isSelected ? 'photo-label-chip is-selected' : 'photo-label-chip'}
          >
            <span className="ui-text-ellipsis">{name}</span>
            <span className="photo-label-chip-count">{label.asset_count}</span>
          </button>
        );
      })}
    </div>
  );
};

export default PhotoLabelChips;
