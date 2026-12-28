# GPU (CDI) のコンテナが起動しない件を直す (2026-11-30)

調査は `lxd-cdi-gpu-start-fails-2026-11-28.md` (research)。原因は、11-27 の LXD の自動更新 (snap rev 41505) が抱える
NVIDIA Container Toolkit 1.20.2 の CDI の spec の変更。

## 決め

- 11-30 の利用者の決め: 「GPU の問題を解決しないまま dev と demo を更新して」。dev と demo の設定に `ENABLE_GPU = "none"` を書いて、
  GPU なしで入れた (`dev-demo-update-2026-11-30.md`)。G1 (LXD を戻す) はしていない。

- **GPU は CDI のまま付ける** (利用者の指示、11-30)。旧来の `nvidia.runtime` への切り替えなど、方式を替える回避はしない。
  11-30 に使い捨てのコンテナで `nvidia.runtime` を試したが、当てずに消した。
- **LXD を、問題の無い rev 41296 (5.21.9、toolkit 1.20.1) に戻し、自動更新を止める。** root が要るので、利用者が行う。
- 上流が直った LXD が出たら、更新の止めを外して上げる。上流の報告は NVIDIA/nvidia-container-toolkit#2226。LXD の側の報告は
  まだ見つけていない。
- インストーラの、起動の失敗を GPU の失敗と見分ける判定 (`is_lxd_gpu_start_failure`) は、この失敗を拾えなかった。
  ここは別の不具合なので、段 G4 で直し方を決める。

## 2026-12-28 の今

- 上流は直った。NVIDIA Container Toolkit 1.20.3 (12-14) が、問題のマウントを spec から外した。
- LXD の `stable-5.21` の枝は 12-21 に 1.20.3 に上がった。出ている版では、5.21/edge (rev 41861) だけがそれを含む。
  いま入っている 5.21.11 (rev 41630) と、5.21/candidate の 5.21.12 (rev 41824) は 1.20.2 のまま。
  版は、入っているものはデーモンの中の文字列で、ほかはその版のソースの `go.mod` で見た。edge は動かしていない。
- 戻す先にしていた rev 41296 は、自動更新で手元から消えた (残っているのは 41505 と 41630 で、どちらも直っていない)。**G1 はもうできない。**
- **次の一手は G5**: `5.21/stable` が 5.21.12 より後の版になったら、`go version -m /snap/lxd/current/sbin/lxd | grep container-toolkit` で
  v1.20.3 以上かを見て、dev から GPU を付け直す (G2・G6)。それまで、GPU を付けたまま動いている AI-Router のコンテナは止めない。

## 段

| # | すること | 誰が | 状態 |
| --- | --- | --- | --- |
| G1 | `sudo snap revert lxd --revision=41296` と `sudo snap refresh --hold lxd` | 利用者 (root) | できなくなった (上の「今」) |
| G2 | dev に CDI の GPU を付け直す (`gpu`: `gputype=physical id=nvidia.com/gpu=all mode=0666`) → 再起動 → NVENC で 1 本変換できるか | Claude | |
| G3 | demo と example-ai-router は、次に止めたときに起動するかを確かめる (止めるのは更新のときに合わせる) | Claude | |
| G4 | インストーラの起動の失敗の判定を、この失敗も拾えるように直す方針を決める (`lxc info --show-log` を読むか、GPU を付けた起動の失敗を全部 GPU の失敗と見るか) | Claude が案を出し、利用者が決める | ✅ 2026-12-28 前者にした: 起動に失敗したら `lxc info --show-log` も読む (`40-lxd.sh`)。GPU を外して起動したときは、原因を直して流し直すよう警告を出す。偽の `lxc` で確かめた。本物の失敗では試していない |
| G6 | 11-30 に `rag-dev.toml`・`rag-demo.toml` へ書いた `ENABLE_GPU = "none"` を消し、インストーラで GPU を付け直す (G1 か G5 の後) | Claude | |
| G5 | 上流が直った LXD が出たら、hold を外して更新し、dev で起動を確かめる | Claude が見張り、更新は利用者 | |
