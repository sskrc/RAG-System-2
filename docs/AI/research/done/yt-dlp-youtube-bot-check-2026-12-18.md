# チャットの yt-dlp が YouTube で失敗する (2026-12-18)

**閉じた (2026-12-28)**: 同じ条件で 8 回動かして 8 回とも通り、失敗は再現しなかった。node を JS の実行系として渡し、版も上げた ([ytdlp-js-runtime](../../prs/ytdlp-js-runtime-2026-12-28.md))。なぜ中継を挟むと断られやすかったのかは、分からないまま。

## 起きていること

チャットの `yt_dlp_info`・`yt_dlp_download` が、YouTube の動画で毎回「yt-dlp が失敗しました」になる。
1 つの会話で 10 回続けて失敗し、どれも 1〜2 秒で終わっていた。同じ会話の `yt_dlp_search` (検索) は通っていた。
バックエンドの記録には `yt-dlp failed code=1` しか残らない。

入っている版は `deploy/yt-dlp` で固定した yt-dlp 2026.8.19 で、yt-dlp 自身が「90 日より古い」と警告する。

## 確かめたこと

dev の中で、同じ動画に対して、バックエンドと同じ引数 (`--dump-single-json --no-playlist --skip-download --no-warnings`) で動かした。

| 動かし方 | 結果 |
| --- | --- |
| root・プロキシなし | 通る |
| まっさらな HOME・TMPDIR、`env -i` | 通る |
| 変換用の利用者 (rag-convert)・プロキシなし | 通る |
| 変換用の利用者・ログを取るだけの CONNECT の中継を `--proxy` に | `Sign in to confirm you're not a bot` で失敗 (exit 1) |
| プロキシなしと中継ありを交互に 6 組 (古い版) | プロキシなし 6/6・中継あり 1/6 |
| 最新の yt-dlp 2026.12.12 (使い捨ての venv)・中継あり | 0/5 |
| 最新の yt-dlp 2026.12.12・プロキシなし | 3/3 |
| 古い版・中継あり・`--compat-options prefer-legacy-http-handler` (urllib) | 1/6 |

- 失敗の中身は、`visionos` の player API が `playability status: LOGIN_REQUIRED` を返すこと。手前の動画のページは取れている。
- JS の実行系が無い (`JS runtimes: none`) ので、yt-dlp は `visionos` の 1 つの client しか使っていない。
  yt-dlp は「JS の実行系なしの YouTube の取り出しは非推奨」と警告する。
- HTTP の要求 (`--print-traffic`) は、プロキシのありなしで同じ (違うのは YouTube が毎回変えるクッキーと UA の版だけ)。
  SYN の TCP のオプションも同じ。TLS の ClientHello (暗号の並び・拡張の並び・ALPN) も同じだった。
  ただし ClientHello を比べた回は、プロキシの側も成功した回だった。
- 出ていく先はどちらも IPv4 (この機械から IPv6 では YouTube に届かない)。
- バックエンドの記録の失敗の前後に、中継 (`EgressProxy`) が断った・上限に当たったという行は無い。

## 分かったこと・分かっていないこと

- **版を上げても直らない。** 最新版でもプロキシ経由では通らない。
- **失敗はプロキシの経路に結び付いている。** 同じ機械・同じ出口の IP・同じ要求で、プロキシを挟むと YouTube のボットの判定にかかる率が大きく上がる。
  HTTP・TCP の SYN・TLS の ClientHello に違いは見つからず、なぜ挟むと判定が変わるのかは分かっていない。
- **バックエンドの本当のエラーは、まだ見ていない。** 試験に使った中継はバックエンドの `EgressProxy` ではない。
  13:28 の失敗も同じ「Sign in to confirm」だと推測しているだけ。
- 試験で同じ出口の IP から 30 分に 70 回ほど取り出したので、それ自体が判定を強めた可能性がある。

## 調べていないこと

- JS の実行系 (deno) を `--js-runtimes` で渡したとき、プロキシ経由で通るか (このセッションでは deno を取ってこられなかった)。
  deno を変換器の閉じ込めの下で動かすかどうかは、方式の判断になる。
- `EgressProxy` の上流の接続のソケットの設定 (`TCP_NODELAY` ほか) と、中継のしかたの違い。

## 記録の欠け

`apps/backend-rs/src/ai_chat/turns/ytdlp.rs` の `run` は、doc コメントでは「失敗の理由を、終わりの最初の言葉として記録する」と言っている。
実際の `tracing::warn!` は終了コードだけを出し、stderr (`said`) を捨てている。
このため、バックエンドで何が起きたかを記録から読めない。

**2026-12-20 直した** (`code-leftovers-2026-12-20.md` の L4): 最後の `ERROR:` の行を、抜き出し器の名前と動画の id、URL を外して記録し、モデルへの答えにも付ける (`failure_reason`)。


## 自動更新について

毎日 yt-dlp を上げるタイマー (`rag-ytdlp-update.timer`) は、2026-10-06 の SR-80 (`security-review-fixes-2026-10-06.md`) で外した。
root で動かすものを確かめずに外から取らないように、版と依存をハッシュで固定したため。
版を上げる道は、`deploy/yt-dlp/pyproject.toml` を直して `scripts/hashed-locks.py lock`、それからセットアップの `install_yt_dlp` を流すこと (docs/setup.md)。
