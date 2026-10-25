# チャットのシミュレーションが「接続が拒否されました」になるのを直した

## 症状

AI チャットのシミュレーションを実行すると、枠の中が「100.89.33.65 で接続が拒否されました」になる。
コンソールは `Refused to display 'http://100.89.33.65:28080/' in a frame because it set 'X-Frame-Options' to 'sameorigin'`。

## 原因

2026-10-24 にブラウザ向けの見出しとして Caddy が全応答に `X-Frame-Options: SAMEORIGIN` を付けるようにした。
シミュレーションは アプリ → `simulation-host.html` (sandbox、origin は不透明) → `simulation-frame.html` の 2 段。
内側の `simulation-frame.html` は親が不透明な origin のため SAMEORIGIN を満たせず、ブラウザが表示を拒む。

## 変更

`setup/container/80-caddy.sh`: `X-Frame-Options` を共通の見出しから外し、`/simulation-frame.html` 以外にだけ付ける (`@frame_guarded`)。
このページは何も持たず、親が渡したものだけを受けるので、枠に入れられても失うものは無い。

## 次のセットアップで確かめること

dev の Caddy は古く、CSP の個別の handle もまだ入っていない。セットアップをやり直したあと、
`curl -sI .../simulation-frame.html` に `X-Frame-Options` が無く、`/` には有ること、
チャットのシミュレーションが枠の中で動くことを確かめる。

## 反映したあとも直らないとき (ブラウザのキャッシュ)

修正前に `simulation-frame.html` を読んだブラウザは、`X-Frame-Options` 付きの応答を持っている。
ファイルの中身が同じなら ETag も同じで、再検証は `304` になる。`304` は保存済みの見出しを上書きするだけで消さないので、
`SAMEORIGIN` が残り続ける。枠はボタンを押してから作られるので、Ctrl+Shift+R でも迂回されない。
dev では 2026-10-25 にファイルの更新時刻を変えて ETag を変えた。本番は配備で更新時刻が変わるので同じことが起きる。
コンソールの URL が `/` なのは、Chrome が別 origin の枠の URL を origin だけに縮めて出すため。
