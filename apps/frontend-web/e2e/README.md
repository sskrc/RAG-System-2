# 画面の台本と比較 (e2e)

本物のブラウザで、ビルドしたアプリを動かして確かめる道具。API はすべて模擬で答えるので、
バックエンドも dev も要らない。要るのは Node 22 と `google-chrome` だけで、npm の依存は無い
(Chrome とは DevTools のプロトコルで、Node の組み込みの WebSocket で話す)。例外は `checks/preview.mjs` の `video-original`
(動画をプレビュー版からオリジナルへ替えるときの継ぎ目を測る) で、見本の動画を `ffmpeg` (libx264・libvpx-vp9・libopus) で作る。
ほかの重い処理と同時に流すと、測る値が揺れる。

`vitest` には混ぜていない。ブラウザを起こすので遅く、揺れのある比較を含むからである。

## 中身

| ファイル | 役目 |
| --- | --- |
| `lib.mjs` | Chrome の起動と操作、模擬の API (`mockApi`)、ファイルの行の組み立て (`makeInodes`) |
| `checks/*.mjs` | 振る舞いの台本。エクスプローラ・チャット・写真・プレビューの操作をして、結果を確かめる |
| `checks.mjs` | 台本を全部 (か名指しのものを) 順に流し、落ちたものを言う |
| `scenarios/*.mjs` | 画面ごとの模擬の API と、そこまでの操作 (台本と画面の比較が共有する) |
| `u4-probe.mjs` | ui-kit を解体したあとの実画面の確認 (同じ場面を明・暗で。コンソール・CSP・未定義の CSS 変数・ダイアログの Escape と焦点・`inert` の重なり・テーマの切り替え)。`APP` に dev の Vite を向けても使える |
| `viewer-smoke.mjs` | 新しいビューアを 1 つずつ本番ビルドで描く。表 `viewer-smoke.samples.json` の 1 行 = 見本 1 つ。選ばれたビューアの id (`data-viewer`)・`pageerror`/`console.error`・CSP 違反・失敗した要求・エラー表示・「未対応」・何も描かれない、を拾う。PNG は `out/<名前>/<id>.png` |
| `screens.mjs` | 画面を開き、全要素の計算されたスタイルと PNG を書き出す。場面ごとに `design.mjs` の採寸も出す |
| `design.mjs` | 画面の採寸。横のはみ出し (`overflow`)・隣と 1〜3px 違う高さ (`uneven`)・段に無い文字 (`type`)・小さすぎる押し先 (`small`)。決まりは直下の `DESIGN.md` |
| `compare.mjs` | 2 回の `screens.mjs` の結果を、要素ごとに比べる |
| `serve.mjs` | ビルドしたアプリを静的に配る |
| `build.sh` | コミット (か作業ツリー) をビルドする。作業ツリーと index には触らない。コミットは pnpm の workspace の分 (直下のファイルと `deploy/` と、`package.json` を持つ各アプリ) を取り出し、`node_modules` は作業ツリーのものを使う |
| `samples/` | 模擬の API が返すファイル (合成したもの) |

出力はどれも `e2e/out/<名前>/` に書く (git の外)。

## 流し方

アプリのディレクトリ (`apps/frontend-web`) で行う。

```sh
# 1. ビルドして配る (作業ツリーなら WORKTREE、コミットならその名前)
e2e/build.sh WORKTREE /tmp/dist-after
node e2e/serve.mjs /tmp/dist-after 28899 &

# 2. 振る舞いの台本 (全部で 4 組、落ちたら終了コード 1)
node e2e/checks.mjs after              # 全部
node e2e/checks.mjs after explorer     # 1 組だけ
node e2e/checks/photos.mjs after search-back   # 1 つだけ
SHARE=1 node e2e/words.mjs after               # 分けて読む辞書 (文言の鍵が見えないこと・最初に読む量)

# 3. 画面の比較: 前後の版を別のポートで配り、同じ場面を撮って比べる
e2e/build.sh HEAD /tmp/dist-before
node e2e/serve.mjs /tmp/dist-before 28898 &
APP=http://127.0.0.1:28898 THEMES=dark node e2e/screens.mjs before explorer photos dashboard
APP=http://127.0.0.1:28899 THEMES=dark node e2e/screens.mjs after explorer photos dashboard
node e2e/compare.mjs before after      # 差が無ければ TOTAL 0
```

```sh
# 4. ビューアを 1 つずつ開いて、描けるかを見る (見本は ~/preview-samples-2026-12-05/ の下。リポジトリには入れない)
ONLY=phylogeny,edf node e2e/viewer-smoke.mjs        # 絞る (ビューアの id か表示名)。無ければ全部。落ちた行があれば終了コード 1
```

- 表の行は `{ viewer, file, path, with?, folder? }`。`with` は隣に置く兄弟のファイル (BrainVision の `.eeg`・WFDB の `.dat` など)。`folder: true` は `path` がフォルダ (`x.ufo`・`x.gdb` のように 1 つのファイルとして開くフォルダ) の行で、その下の木を丸ごと子として模擬の API が返す (`relative` の経路もフォルダの中で解く)。見本が無い行は「見本なし」で飛ばす。新しいビューアを足したら 1 行足す。
- 1 行ごとに Chrome を起こし直すので、1 行 30 秒ほどかかる (全部で 1 時間弱)。
- `APP` は配っているアプリの URL (既定は `http://127.0.0.1:28899`)。
- `THEMES` は撮るテーマ (既定は `dark,light`)。
- `VIEW=820x1180` で、場面を別の大きさで撮る (幅が 1200 未満ならタッチの画面として扱う)。`-mobile` の場面と既定の 1440x1000 の間を見るときに使う。
- `node e2e/screens.mjs --list` で場面の名前 (255) が出る。全部を両方のテーマで撮ると数 GB になるので、比べ終えたら `out/` の PNG を消す。
- 比べるのは計算されたスタイルで、要素は木の中の位置で対応させる。PNG は人が見るためのもの。
- 同じビルドを 2 回撮ると差は 0 になる (日時と乱数はページの中で止めている)。

## 使い方の約束

- 分けるだけの変更は、前後の比較で差が 0 であること。不具合を直す変更は、差がその不具合の分だけであること。
- API の形を変えたら、`scenarios/` と `checks/` の模擬も合わせる。台本が落ちたら、まずアプリと模擬のどちらが変わったかを見る。
- dev の実物を相手にしない。書き込みの操作 (アップロード・移動・削除・承認) はここで模擬の API に対して確かめる。
- Chrome の拡張は無効で起動する (Fetch で止めた移動を拡張が取り消すことがある)。WebGL はソフトウェアで描く。GPU で見たいときは `GPU_ARGS` に Chrome の引数を渡す。
- Chrome が 30 秒で立ち上がらなければ (ビルドと並べたときなど)、止めて起こし直す。3 回で諦める。
- `serve.mjs` は 127.0.0.1 で配るので、ブラウザは安全な文脈として扱う。平文の HTTP (dev) の画面を見る場面は、場面の `init` (ページより先に流すスクリプト) で `isSecureContext` を偽にする。
