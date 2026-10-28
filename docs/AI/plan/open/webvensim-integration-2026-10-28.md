# WebVensim のエディタを `.mdl` のビューア兼エディタとして取り込む (2026-10-28)

事実は [webvensim-integration-2026-10-28.md (research)](../../research/open/webvensim-integration-2026-10-28.md)。

## 前提 (利用者の指示)

- 欲しいのは **WebVensim の優れたエディタの部分だけ**。AI 機能の融合は主目的ではない。
- WebVensim も利用者のプロジェクトなので、埋め込みやすい形に上流を変えてよい。
- **WebVensim 側のホスティングに頼らない。** 実行時に WebVensim のサーバーへつながない。
- 上流が更新されたら、大きな手間なくこちらにも入る。

## 方針の骨

1. **WebVensim のサーバーは使わない。** 使うのはエディタの画面 (と、その中で動く model/engine/mdl/edit) だけ。
   正本はこちらのファイル (`.mdl`) のまま。認証・権限・保存はこちらのもの。
2. **上流に「埋め込み用のエディタ」の成果物を作る。** サーバー無しで動く静的ビルド `webvensim-embed` を、
   こちらは iframe に入れる。こちらで WebVensim のソースはビルドしない。
3. **iframe で受ける。** WebVensim は Tailwind のグローバルな CSS・Radix・自前の React と i18n を持ち、
   こちらの CSS Modules と `@layer global` とは混ぜられない。シミュレーションの Worker は `'unsafe-eval'` が要り、
   その Worker だけに許すには別のファイルの方が扱いやすい。Scratch と同じ理由と同じ形になる。
4. **取り込みは Scratch と同じ仕組み。** 上流の GitHub Release の束を、専用の manifest で tag と sha256 で固定し、
   `scripts/assets-dist.py` で取る。取るのはセットアップのとき 1 回で、ハッシュで照合する。実行時は外へ出ない。
5. **更新が軽く済むように、境界を版付きの取り決めにする。** postMessage の取り決めに版 (`wv-embed/1`) を付け、
   束の `manifest.json` に書く。版が同じなら、こちらの作業は manifest の tag を上げるだけ。

### 採らなかった案

- **WebVensim のサーバーを別のサービスとして立てて iframe でつなぐ。** 利用者と保存先が 2 つになる (プロジェクトの DB とファイル)。
  前提の「ホスティングに頼らない」にも合わない。
- **エディタを React の部品 (ライブラリのビルド) としてこちらの木に直接マウントする。** CSS・React・i18n が衝突し、
  上流の画面の変更のたびにこちらの見た目の番人 (styleConventions・controlNames など) と当たる。iframe なら境界は postMessage だけ。
- **git submodule でソースを取り込み、こちらでビルドする。** WebVensim の pnpm workspace 全体をこちらのセットアップで組むことになり、
  更新のたびにビルドの壊れを抱える。成果物で受ける方が更新が軽い。

## 上流 (WebVensim) で変えること

| # | 内容 |
| --- | --- |
| U1 | `CollabSession` の裏を差し替えられるようにする (Hocuspocus / 手元の Y.Doc)。エディタの殻が `api.*` と `useMe` を直接呼ばない形にする |
| U2 | 埋め込みの入口 `embed.html` と postMessage の取り決め `wv-embed/1` (下の表)。サーバーへつながず、`connect-src` 無しで動く |
| U3 | 埋め込みでは、アカウント・共有・スナップショット・API トークン・AI 連携の設定・ノートブックを出さない (機能の旗) |
| U4 | タグを打つと、GitHub Actions が `webvensim-embed-<tag>.tar.gz` を Release に上げる。束の中の `manifest.json` に取り決めの版を書く |
| U5 | シミュレーションの Worker を、こちらの CSP で `'unsafe-eval'` をその Worker だけに許せる形 (決まったパス) で出す |

`wv-embed/1` の取り決め (案):

| 向き | メッセージ |
| --- | --- |
| host → embed | `load {mdl, name, readOnly, lang, theme}`・`save {requestId}`・`saved`・`external-change {mdl}` (差分のパッチで今の文書に当てる。取り消しの履歴は残す) |
| embed → host | `ready {protocol}`・`loaded {warnings}`・`changed {dirty}`・`save-data {requestId, mdl}`・`save-shortcut` |

## こちら (RAG-System-2) で変えること

| # | 内容 |
| --- | --- |
| R1 | `webvensim.manifest.json` (repo `sskrc/WebVensim`) を作り、`assets-dist.py` で `public/libs/webvensim/` に取る |
| R2 | `VensimPreview` を iframe のホストに置き換える (Scratch と同じ形: `registerSaveHandler`・`onDirtyStateChange`・PUT で保存・共有の訪問者は `readOnly`)。今の `vensim/` の 3 モジュールは消す |
| R3 | CSP: embed のページとシミュレーションの Worker の方針を `deploy/content-security-policies.env` に足す |
| R4 | 開いているファイルが外で変わったら (FsEvent)、`external-change` で embed に渡す。チャットが今のツールで `.mdl` を書き換えても、開いている図にすぐ出る |
| R5 | 更新の手順を 1 つにする: `assets-dist.py` で tag を上げる → 取り決めの版の照合と契約のテスト (e2e の台本で `ready`・サンプルの `.mdl` の読み込みと保存) → commit |

## AI について (この plan の外)

融合は主目的ではないので、この plan では R4 (外の変更を開いている図に反映) だけにとどめる。
今のチャットは `.mdl` をテキストとして読み書きでき、それが図にすぐ出れば足りる。
WebVensim の編集の操作 (`applyOps` と自動配置) をチャットのツールにする案は、要るとわかったときに別の plan にする
(上流で MCP の処理をモデルへの純粋な関数に分け、Node の 1 ファイルとツール定義の JSON を Release に足す形が候補。
WebVensim の MCP をそのまま載せると、確認待ち・バックアップの層を通らずにファイルが書かれるので採らない)。

## 決めること (利用者)

1. **`.mdl` に入らないもの** (ノートブック・スライダーの値・シナリオの一部) をどうするか。
   案: `.mdl` に入るものだけを扱い、埋め込みではノートブックを出さない。
2. **同時編集。** 案: 初めは 1 人で開く形。こちらの同時編集のサーバーは Y.Text 1 本の前提なので、Y.Map の文書を通すのは別の段にする。
3. **上流の更新をどの単位で取るか。** 案: 上流でタグを打ったときだけ (main の push ごとではない)。

## 段と進捗

| 段 | 項目 | 状態 |
| --- | --- | --- |
| 1 | U1・U2・U3・U4・U5 (上流で埋め込みのビルドを出す) | |
| 2 | R1・R2・R3・R5 (ビューアを置き換える) | |
| 3 | R4 (外の変更を開いている図に反映) | |
