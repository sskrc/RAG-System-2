# 設定画面のプルダウンを 1 つの部品にする (2026-09-22)

設定画面の「AI サービス エンドポイント」のサービス欄 (`ollama` / `openai` / `whisper` …) が
**素の `<select>` に `.glass-input` を着せたもの**だった。見た目はテキスト欄で、右端に
OS の 10px の矢印が押し込まれ、開くと OS のリストがガラスの上に出る。
すぐ上の「インデックス デバイスポリシー」は同じ「どれか 1 つ選ぶ」を**自前のプレート**で
描いていて、1 行離れた 2 つのコントロールが別物に見えていた。

プレート側 (`UnifiedConfigForm.tsx` 内のローカル `CustomDropdown`、`any` 3 個・インライン
スタイルのみ・キーボード操作なし) を共有部品に作り直し、`<select>` を全部それに寄せた。

## 追加

- **`components/common/SelectMenu.tsx`** (新規)。型付き。プレート版から引き継いだのは
  回るシェブロン・ポインタのプレート・選択肢のアイコン。足したのは:
  - **2 行目** (`meta`)。サービス名は固有名詞 6 個で、`yomitoku` と書かれても
    フォームを埋める人には OCR のことだと分からない。
  - **現在値のチェック**と、色は**インクだけ** (`--accent-primary`)。塗りにすると
    `.file-context-menu-item:hover` と競合する。
  - **キーボード操作**: ↓/↑ で開く、Home/End/↑/↓ で移動、Enter/Space で決定、
    Esc で閉じて trigger にフォーカスを戻す、Tab で閉じる。`<select>` が無料で持っていて
    自前プレートが落としていた部分。キーは**ラッパの onKeyDown だけ**で処理し、
    グローバルのショートカット層 (`src/shortcuts/`) には載せない (チャットのモデル切替と同じ)。
  - **上開き**: 開く瞬間に trigger の矩形を測り、下に入らず上の方が広ければ
    `.ui-select-menu--above`。監査ログの欄 (ページ下端) がこれに当たる。
  - 行は **`.file-context-menu-item`** を再利用 (エクスプローラのコンテキストメニュー /
    チャットのモデル切替と同じ行)。
- **`.ui-select-*` (index.css)**: `.ui-select` / `-trigger` (+`--compact`) / `-value` /
  `-icon` / `-chevron` / `-menu` (+`--above`) / `-option.is-selected` / `-option-text` /
  `-option-meta` / `-option-mark`。trigger は `.glass-input` の形のまま
  (エンドポイント表ではテキスト欄と同じグリッドに並ぶので、高さと角を合わせる必要がある)。
  `.ui-select-trigger` は自前の `:hover` を持つので、`button:not(:where(…)):hover` の
  除外リストに登録した (`hoverFeedback.test.ts` が一致を検査する)。

## 置き換えた 4 か所

| 場所 | 前 | 後 |
| --- | --- | --- |
| AI サービス エンドポイントのサービス欄 | `<select>` + `.glass-input` | `SelectMenu compact` (アイコン + 2 行) |
| インデックス デバイスポリシー | ローカル `CustomDropdown` | `SelectMenu` |
| 個人の言語設定 | ローカル `CustomDropdown` | `SelectMenu` |
| FUSE 監査ログの粒度 | `<select>` + `.glass-input` | `SelectMenu` (アイコン付き 3 行) |

`UnifiedConfigForm.tsx` に `<select>` は残っていない。

## 行のグリッドをクラスに出した

インラインの `gridTemplateColumns` だった 2 つを `index.css` に移し、幅で変わる指定を
1 か所に寄せた (`style-responsive-single-mechanism-2026-09-19.md`)。

- **`.config-endpoint-row`** (サービス / url / グループ / 削除)。サービス列は
  `minmax(120px, 170px)` — ドロップダウンのラベル + シェブロンの幅。
- **`.config-endpoint-key-row`** (openai 行の API キー) と既存の
  **`.config-endpoint-model-row`** の 1 列目も同じ `minmax(120px, 170px)` に揃えた。
  url とモデル欄の左端が **553px で一致**する (CDP 実測)。
- 768px 以下: url が 1 行占め、サービス / グループ / 削除がその上に並ぶ。
  サービス列は **`minmax(0, 1fr)`**。素の `1fr` は min-content の床を残すので、
  ラベルの長さで行ごとに 98 / 103 / 109 / 116px と**列がずれた**。
  グループ列を 84px に詰めて 124px を確保し、390px 幅でどのラベルも省略されない
  (Ollama 41 / Whisper 47 / Yomitoku 54px)。

## i18n

`settings.ai.endpointServices.<service>.{label,meta}` と `settings.ai.aiEndpointService`
(aria-label) を ja / en 両方に追加。`openai` は既存の
`providers.options.openai` と同じ言い方に合わせ、長い列挙は `meta` 側へ:
ラベル「OpenAI 互換」/ meta「llama-server / OpenAI / Gemini / Claude」。

## 検証

- `tsc --noEmit` / eslint (新規 warning 0。残る `any` 5 件は既存箇所) / `pnpm test` **558 passed**
  (`hoverFeedback` / `styleConventions` / `dimensionScale` / `translationKeys` を含む)。
- 実機 (無認証 dev + CDP、`light-theme-refinement-2026-09-17.md` の手順): ダーク / ライト、
  1500px / 390px、閉/開、上開き (trigger 下端 1076 / viewport 1100 → 上に出て収まる)、
  キーボードで Whisper → OpenAI 互換に変更 → API キー行が現れる、Esc で戻る。
  - 罠: 選択で行の `key` (= `entry.id`) が変わり React が行ごと作り直すので、
    **クリック前に掴んだ行の DOM ノードを後から読むと古い値が返る**。
    検証スクリプトは毎回 document から引き直す。

## 残り

他の素の `<select>` は今回の範囲外 (`PeopleWorkspace` / `ConversionModal` /
`UtaformatixModal` / `VensimPreview`)。ビューア側は `viewers.css` の `.vw-field` 語彙なので、
寄せるなら `.vw-*` 側の判断が先。
