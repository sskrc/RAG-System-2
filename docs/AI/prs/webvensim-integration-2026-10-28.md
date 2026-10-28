# `.mdl` を WebVensim のエディタで開く (2026-10-28)

調査 [webvensim-integration-2026-10-28.md](../research/done/webvensim-integration-2026-10-28.md)、方針 [webvensim-integration-2026-10-28.md](../plan/done/webvensim-integration-2026-10-28.md) の U1〜U5・R1〜R5。

## 決めたこと (ユーザーの案のとおり)

- 持ってくるのは WebVensim のエディタだけ。AI の融合はしない。WebVensim のサーバーやホスティングには、実行時に一切つながない。
- `.mdl` に入るものだけを扱う。埋め込みではノートブックを出さない。
- 初めは 1 人で開く形 (同時編集は別の段)。
- 上流の更新は、上流でタグを打ったときだけ取り込む。

## 変えたこと

### WebVensim (sskrc/WebVensim、`df6ff4a`・`617328a`、Release `v0.2.1`)

- セッションを `EditorSession` に分けた。サーバーの `CollabSession` (Hocuspocus) と、ページの中だけの `LocalSession` の 2 つがある。
- エディタの殻 (`EditorShell`) を `EditorPage` から分けた。
  - 機能の旗 `EditorFeatures` で、出すものを切り替える: サーバー (共有・履歴・接続・アカウント)・ノートブック・言語とテーマのメニュー・ツアー。
  - 本体のアプリは `APP_FEATURES`、埋め込みは `EMBED_FEATURES`。
- `embed.html` と取り決め `wv-embed/1` を足した (`apps/web/src/embed/`)。
  - ファイルはバイト列で受け取り (`wv:load`)、保存のときに返す (`wv:save` → `wv:save-data`)。
  - 外で変わったファイル (`wv:external-change`) は、`packages/edit` の `alignIds` で読み直したモデルの要素を今の文書の要素に対応づけ、差分だけを当てる。対応は変数は名前、図の要素はビュー・種類・変数、雲は付いている流れ、矢印は両端で取る。
  - 未保存の他の変更・選択・取り消しの履歴は残る。自分が保存したバイト列は無視する。
- シミュレーションの Worker を `assets/sim-worker-<hash>.js` にした。CSP で eval をその 1 つだけに許せる。
- `pnpm build:embed` で `webvensim-embed.tar.gz` を作る。中身はアーカイブの直下で、`webvensim-embed.json` (取り決め・版・コミット) を含む。同じソースからは同じバイト列になる。
- `scripts/release-embed.sh <tag>`: ビルド → 出す束で契約テスト (`e2e/embed.spec.ts`) → Release に上げる。タグ `v*` の workflow もこれを呼ぶ。
- 説明は `docs/EMBEDDING.md`。

### RAG-System-2 (このコミット)

- `scripts/assets-dist.py`
  - 束の行に `repo` と `release_tag` があれば、そのリポジトリの Release から取る。
  - `pin <manifest> <name> --tag T`: 束を取り、tag・大きさ・sha256 を書き換える。
  - `pack`/`upload` はこの束に触らない。
- `web-assets.manifest.json` に `webvensim-embed.tar.gz` (`sskrc/WebVensim` の `v0.2.1`) を足した。展開先は `apps/frontend-web/public/libs/webvensim/` (git の外)。
- `VensimPreview` は WebVensim の `embed.html` を同じオリジンの iframe で開くホストになった。
  - 準備の知らせ (`wv:ready`) で取り決めの名を確かめ、違えば開かない。
  - 未保存の状態は、エディタの `wv:changed` に従う。保存はプレビューのヘッダのボタンと Ctrl+S が受け持つ (`registerSaveHandler`)。保存のあとはエディタの返事を 1 秒まで待つ。保存中に入った編集は未保存のまま残る。
  - ファイルの `content_version` が進んだら (チャットの編集・別の窓)、読み直して `wv:external-change` で渡す。
  - 960×560 より狭い箱では、その大きさで組んで外から縮める (Scratch と同じ)。
  - 20 秒たっても準備の知らせが無ければ、束が無いと言う。
- `.mdl` のうち Vensim でないもの (Simulink の `Model {`) は、レジストリの `sniff` (`vensim/mdlSniff.ts`) でテキストとして開く。
- 旧ビューア (`vensim/mdlModel.ts`・`mdlSim.ts`・`vensimDraw.ts`、計 1,545 行、とそのテスト) を消した。あわせて次も片づけた。
  - その翻訳キー
  - それだけが使っていた `.vw-plate-danger`
  - 番人の名簿の行 (`viewerColors`・`clickables`)
- CSP
  - `WEBVENSIM_CONTENT_SECURITY_POLICY`: `connect-src 'none'`・`script-src 'self'`。
  - `WEBVENSIM_WORKER_CONTENT_SECURITY_POLICY`: eval を足しただけ。
  - Caddy の `FRONTEND_OWN_POLICY_FILES` に 2 行を足した。
- 文書: `docs/frontend-preview.md` (Vensim の行) と `docs/native-stack-distribution.md` (別のプロジェクトが出す束と `pin` の手順)。

## 上流を更新するとき

```bash
scripts/assets-dist.py pin web-assets.manifest.json webvensim-embed.tar.gz --tag vX.Y.Z
scripts/assets-dist.py ensure web-assets.manifest.json
(cd apps/frontend-web && npx vitest run --configLoader runner src/components/FileExplorer/Viewers/Specialized/__tests__/webvensimEmbed.test.ts)
```

`webvensimEmbed.test.ts` は 3 つを確かめる。展開した束の取り決めの名が `wv-embed/1` か、版が manifest の tag か、`sim-worker-*.js` があるか。通れば manifest だけをコミットする。

## 確かめたこと

- WebVensim
  - 型検査・単体テスト: web 36 件、edit 23 件 (`align.test.ts` 5 件を含む)、ほか全部。
  - e2e 29 件: 埋め込みの契約テストを含み、ノートブック・同時編集・AI 連携も通った。
  - 契約テストは、ページの方針 (eval 無し・`connect-src 'none'`) と Worker の方針 (eval だけ) をかけて、次を通した: 読み込み・Worker でのシミュレーション・式の編集・保存・外の変更・自分の保存の無視・Ctrl+S・閲覧のみ・テーマと言語。コンソールのエラーは 0。
- RAG-System-2
  - `test_assets_dist.py` 16 件。`pin` と `ensure` は `v0.2.1` に対して実際に流した。
  - 新しいテスト:
    - `vensimPreview.test.tsx` 4 件: 渡す・保存する・外の変更・閲覧のみ・取り決めの不一致・よその知らせを無視する
    - `mdlSniff.test.ts` 3 件
    - `webvensimEmbed.test.ts` 3 件
  - 方針の番人 `caddyFrontendPolicy.test.ts` と `iframeSandbox.test.ts`。
  - フロントの全テストは 2,104 件中、1 件だけ落ちる。`styleConventions` の `PersonDetailView.tsx` で、このコミットは触っていない (HEAD で既に落ちている)。
  - e2e の台本 `preview` に `vensim` と `vensim-mobile` を足した。
    - `vensim`: ビルドしたアプリと模擬の API で、開く → 「モデル OK」 → 式を変えると「変更を保存」 → 押すと `{UTF-8}` から始まる編集後の `.mdl` が 1 回 PUT される → 「保存しました」。
    - `vensim-mobile`: 縮めたエディタが箱に収まる。
    - 画面写真は目で見た。

## 次のセットアップで確かめること

- 本番の Caddy で、`/libs/webvensim/assets/sim-worker-*` が `/libs/webvensim/*` より先に当たるか。Caddy は同じ指示子をパスの長い順に並べるはずで、STEP の Worker もこの前提で動いている。手元に caddy が無く、`caddy adapt` で確かめていない。
- 実機 (dev) で、チャットが `.mdl` を書き換えたときに、開いている図に反映されるか。ホスト側は単体テストで、エディタ側は上流の契約テストで確かめたが、FsEvent から `content_version` までの流れは通していない。

## 残したこと

- WebVensim の GitHub Actions は課金の問題 (支払いの失敗か使用上限) で起動しない。そのため Release は `scripts/release-embed.sh` を手元で流して作った。
  - タグ `v0.2.0` は Release の無いまま残っている。リモートのタグを消すのは許可されなかった。
  - WebVensim の CI (`ci.yml`) は `main` への push で動く設定だが、ブランチは `master`。
- 保存すると、ファイルは WebVensim の書き出しの形になる。Vensim で作ったファイルの細部 (スケッチの見た目・未対応の関数) がどこまで残るかは確かめていない。読めない部分は、ビューアのバーに件数が出る。
- スマホ幅の画面は縮めて見せているだけ。狭い幅に合わせた画面は上流の仕事。
