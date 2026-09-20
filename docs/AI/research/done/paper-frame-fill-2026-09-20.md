# HTML の「プレート」表示が上端 150px の帯しか描かない (2026-09-20)

調査だけ。修正は [prs/paper-frame-fill-2026-09-20.md](../../prs/paper-frame-fill-2026-09-20.md) に入った。

依頼: テキストエディタで HTML ファイルを開き「プレート」タブ (レンダリング表示) に切り替えても機能しない。

## 現象

dev (`100.89.33.65:28080`、無認証) に 650 B のマーカー付き HTML を上げ、`?file=<uuid>&preview=1` で開いて
「プレート」を押し、headless Chrome + CDP で計測した。

| 要素 | 高さ |
| --- | --- |
| `.text-editor-content` (data-mode=preview) | 683 px |
| `.text-editor-pane--preview .text-editor-pane-body` | 683 px |
| その中の `<iframe>` | **150 px** (`getComputedStyle` も `150px`) |

iframe は幅いっぱいだが高さがブラウザ既定値 (置換要素の固有寸法 300×150) のまま。上端の帯だけ
描かれ、下の 533 px は `--viewer-canvas` の空白。スクリプトは動いている (sandbox は
`allow-scripts allow-popups` で変わっていない)。「機能しない」の実体は**枠が伸びていない**こと。

## 原因

`b48f90b` (2026-09-16、ビューア共有語彙 段 4-A) が iframe のインライン
`style={{ width: '100%', height: '100%', border: 'none', background: '#fff' }}` を
`className="vw-paper-frame"` に置き換えた。同じコミットで `viewers.css` の `.vw-paper-frame` は
`height: 100%` を**外し**、`.vw-paper-frame--fill` に分けている (ノートブックの出力フレームは
内容で高さが決まるので、基底クラスに高さを持たせられない)。置き換えた側に `--fill` が付かなかった。

```diff
 .vw-paper-frame {
   width: 100%;
-  height: 100%;
   border: none;
   background: var(--bg-elevated);
 }
+.vw-paper-frame--fill {
+  height: 100%;
+}
```

## 影響範囲

`vw-paper-frame` を `--fill` 無しで使う iframe は 6 つ。うち 4 つが同じ壊れ方:

| ファイル | 前 (b48f90b 以前) | 状態 |
| --- | --- | --- |
| `Viewers/Code/TextEditor.tsx` HTML プレート | inline `height: 100%` | **壊れ** |
| `Viewers/Code/TextEditor.tsx` TSX プレビュー | inline `height: 100%` | **壊れ** |
| `Viewers/Code/AsciidocPreview.tsx` | inline `height: 100%` | **壊れ** |
| `Viewers/Image/EmbeddedImagePreview.tsx` (埋め込み PDF) | inline `height: 100%` | **壊れ** |
| `Viewers/Specialized/MhtmlPreview.tsx` | `flex: 1` (残っている、コメントで `--fill` 不要と明記) | 正常 |
| `Viewers/Code/IpynbPreview.tsx` | 内容から測った `height` (残っている) | 正常 (設計通り) |

`--fill` を付けている 7 つ (Epub / Document / Drawio / Email / Msg / Pdf / AiPdf) は無事。

## 見つからなかった理由

`viewerColors.test.ts` / `styleConventions.test.ts` は色とホバーの規約を見る。`iframeSandbox.test.ts` は
`sandbox` 属性を見る。「高さを言っているか」を見る検査は無かった。段 4-A の検証は `.vw-*` 全クラスの
ギャラリー撮影と `getComputedStyle` の色解決で、iframe を実際にビューアの枝に置いた寸法は見ていない。

関連: [plan/done/frontend-style-plan-2026-09-15.md](../../plan/done/frontend-style-plan-2026-09-15.md) (段 4-A)
