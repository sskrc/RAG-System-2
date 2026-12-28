# yt-dlp に JavaScript の実行系を渡し、版を上げた (2026-12-28)

調査は [yt-dlp-youtube-bot-check](../research/done/yt-dlp-youtube-bot-check-2026-12-18.md)。

## 変えたもの

- `ai_chat/turns/ytdlp.rs`: yt-dlp に `--js-runtimes node` を渡す。node は、セットアップがもう入れているコンテナのもの。yt-dlp は node をその権限の仕組み (`--permission`) の下で動かし、全体は前と同じ変換用の利用者の閉じ込めの中にある。
- `deploy/yt-dlp`: 2026.8.19 → 2026.12.12。

前は JS の実行系が無かったので、yt-dlp は YouTube に 1 種類の client でしか聞けず、そこで「Sign in to confirm you're not a bot」と断られると必ず失敗した。
実行系があると、2 つ目の client と、JS の問題を解く道を使える。

## 確かめたことと、分かっていないこと

- 2026-12-28 に、変換用の利用者・CONNECT の中継ありで、版 (古い・新しい) と node (あり・なし) を変えて 8 回動かし、8 回とも通った。
- つまり **12-18 の失敗は再現しなかった**。中継を挟むと断られやすくなった理由も分かっていない。今回の変更で直ったと言い切れるものではなく、断られたときに試せる道を増やしたもの。
- また失敗したら、理由は会話と記録の両方に出る (`code-leftovers-2026-12-20.md` の L4)。
