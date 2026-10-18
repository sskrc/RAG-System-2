# 画面の台本と比較をリポジトリに入れた (段 A1、2026-10-18)

方針: [frontend-structure-followups-2026-10-15.md](../plan/done/frontend-structure-followups-2026-10-15.md) の段 A1。

10-15 の巨大コンポーネントの分割は、操作の台本 (4 組) と画面の比較で確かめた。その道具はセッションの一時ディレクトリにあり、リポジトリに入っていなかった。次に誰かが同じ所に触れても、同じ確認ができない。設計の監査のフロントエンドの段 (W) は、この比較を前提にしている。

## 変えたこと

`apps/frontend-web/e2e/` に入れた。要るのは Node 22 と `google-chrome` だけで、npm の依存は無い。`vitest` には混ぜていない。流し方は `e2e/README.md` に書いた。

| ファイル | 役目 |
| --- | --- |
| `lib.mjs` | Chrome の起動と操作 (DevTools のプロトコル)、模擬の API、ファイルの行の組み立て |
| `checks/{explorer,chat,photos,preview}.mjs` と `checks.mjs` | 振る舞いの台本 37 件 (エクスプローラ 15・チャット 9・写真 9・プレビュー 4)。落ちたら終了コード 1 |
| `scenarios/*.mjs` | 画面ごとの模擬の API と操作 (255 場面) |
| `screens.mjs`・`compare.mjs` | 全要素の計算されたスタイルと PNG を撮り、2 回分を要素ごとに比べる |
| `serve.mjs`・`build.sh` | ビルドを配る。コミットを `git archive` で書き出してビルドする (作業ツリーと index に触らない) |
| `samples/` | 模擬の API が返す合成のファイル (2.4 MB) |

一時ディレクトリの版から、次の点を直した。

- 共有のフォルダの一覧は `/children` になっていた (段 H6b)。模擬は `/content` で一覧を返していたので、共有の台本 (`shared-keyboard`) が開けなかった。
- rich metadata の GET は `{ state }` を返す (段 J)。模擬は中身をそのまま返していたので、詳細のサイドバーの場面 (`ex-sidebar-photo`) にカメラの行が出ず、どの版でも撮れなかった。`{ state: 'ready', metadata }` (無ければ `{ state: 'none' }`) にした。
- 失敗の文は `message` の欄で返る (API は文でなくコード)。模擬が `error` に文を入れていたので、フォルダの削除の失敗の台本 (`folder-error`) は文を見つけられなかった。
- `search-back` は、検索の候補から人物のページを開いて戻ったとき、検索をやり直さないことを数える。10-16 (cc2a8ec7) から、人物のページ自身が `POST /search` で写真を読むようになった。前の台本は、ページを開く前から数えていたので、ページの検索を「やり直し」と数えていた。
  - 版を分けて流して確かめた。b8bdc997 と 6a117197 で通り、cc2a8ec7 から落ちていた。
  - アプリは戻ったときに検索をやり直していない。数え始めを、ページが開いた後にした。
- Chrome のプロファイルを、閉じるたびに消すようにした。前は起動ごとに `out/` に残り、1 回で 700 MB を超えた。Chrome はプロセスグループごと止める (補助のプロセスが書き続けない)。
- ビルドは `vite build --configLoader runner` で行う。既定の読み込みは `node_modules/.vite-temp` に書くが、node_modules は入れた人 (root) のものなので、ホストからは書けない。コミットのビルドには `deploy/` も書き出す (CSP を vite の設定が読む)。
- パスはリポジトリの中で相対にした (前は `/home/...` と一時ディレクトリの道具を指していた)。`screens.mjs --list` で場面の名前を出す。知らない場面は名前を言って飛ばす。
- ESLint は `e2e/samples/` を見ない (MPEG-TS の断片が `.ts` という名前)。

## 確かめたこと

- 作業ツリー (= HEAD のフロント) のビルドで、台本 37 件が全部通った。
- 同じビルドを 2 回撮り、5 場面 (explorer・photos・people・dashboard・markdown) を比べた。差は 0 だった。
- 台本を流した後に、Chrome のプロファイルもプロセスも残らなかった。
