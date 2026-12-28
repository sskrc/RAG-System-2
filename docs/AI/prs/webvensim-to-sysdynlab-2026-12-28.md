# WebVensim を SysDynLab に改名して公開し、束の取り元を替えた (2026-12-28)

利用者の指示 (名前を替えて公開・公開すべきでないものが無いか確認・文書を整える)。CI の画面のジョブは、非公開の WebVensim の
Release を読む鍵 (`WEB_ASSETS_TOKEN`) が無く、束を取る段で止まっていた。その後ろの `vite build` は流れていなかった。

## 決めたこと

- 名前は SysDynLab (system dynamics + lab)。Vensim は他社の商標なので外した。機能名の SyntheSim も商標なので「ライブ調整 (Live Tuning)」に替えた。
- 公開は新しいリポジトリ `sskrc/sysdynlab` で行う。履歴は作者の欄を noreply に直して移した。元のリポジトリは非公開のまま残し、触っていない。
- ライセンスは MIT。

## SysDynLab の側 (Release `v0.4.0`)

- 全履歴と、これまでの束の中身を検査した。秘密・内部のアドレス・利用者名は無かった。
- 取り決めの名は `sdl-embed/1`、メッセージは `sdl:*`。中身は `wv-embed/1` と同じ。束は `sysdynlab-embed.tar.gz` で、依存ライブラリのライセンス (`LICENSES.txt`) が入る。
- 公開の前後に見つけて直したもの: 本番で見本の `SESSION_SECRET` を断る・出力の多いノートブックのセルで画面が固まる・要求を送らない接続が残るとサーバーが終了できない。

## このリポジトリ

- `web-assets.manifest.json` の束を `sskrc/sysdynlab` の `v0.4.0` にした。展開先は `public/libs/sysdynlab/`。
- `VensimPreview` と `sysdynlabEmbed.ts` (前は `webvensimEmbed.ts`) を新しい取り決めに合わせた。CSP の変数と Caddy の規則も同じ名前に替えた。
- CI は `github.token` で束を取る。`WEB_ASSETS_TOKEN` は要らない (user-actions の U92 を閉じた)。
- 過去の記録 (`docs/AI/`) とそのファイル名は、書いた時の名前のまま残した。

- 束が取れるようになって、CI は `vite build` まで初めて進み、ヒープが足りずに落ちた。インストーラと同じ上限 (6,144 MB) にした。使う量そのものは `project-review-remaining-2026-12-26.md` の N6 に残る。

## 確かめたこと

- 束の取り決め・`VensimPreview`・CSP の規則・iframe・`assets-dist.py` の試験。
- 開発用サーバーと模擬の API で `.mdl` を開き、計算・編集・保存 (`vensim`) と、スマートフォンの配置 (`vensim-mobile`) を見た。
- 本番のビルドは手元で流していない (空きメモリが足りない)。CI で見る。

## 残り

- 動いているコンテナは、次の更新まで前の版のまま動く。更新すると新しい束と規則が一緒に入る。前の展開先 `public/libs/webvensim/` は使われずに残る。
