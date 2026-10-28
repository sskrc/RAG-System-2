# Ollama を 0.40.12 に上げた (2026-10-28)

## 変えたこと

- `setup/container/60-builds.sh` の `PINNED_OLLAMA_VERSION` を 0.34.2 から 0.40.12 (2026-10-27 のリリース、この日の最新) にし、
  `PINNED_OLLAMA_SHA256` の 3 つ (amd64・arm64・amd64-rocm) を取り直した。
  - 値は、GitHub のリリースの asset の digest と、リリースの `sha256sum.txt` の 2 か所で同じであることを確かめた。
- 次のセットアップでは、印 (`/usr/local/lib/ollama/.rag-system-tarballs`) の版とハッシュが変わるので、tarball を取り直して入れ替える。

## 上流の変わったところで、こちらに関わるもの

- 0.40.2 から、古い版で取ったモデルは、初めて動かしたときに裏で llama.cpp の runner 向けに変換される。
  元の写しは、版を戻せるように控えとして残る (戻さないなら消してよい。消し方は v0.40.2 のリリースノート)。
  `/api/ps` の `runner` は `llamacpp` になる。
- 0.35.0 から、廃止された `typical_p` は失敗せず警告になる。0.35〜0.40 のリリースノートに、こちらが使う API (`/api/tags`・`/api/show`・`/api/pull`・`/api/chat`・`/api/ps`・`/api/version`) を壊す変更は無かった。
- runner の仕組みが変わっても、ループバックのガードは `system.slice/ollama.service` の cgroup で掛かるので、そのまま効く。

## dev で確かめたこと

- dev のコンテナ (RTX 2060、compute 7.5) で、`install_ollama_tarballs` と同じ手順 (取得 → 固定値で照合 → 展開 → 入れ替え → 印を書く) で amd64 の tarball を入れた。
  AMD の GPU は無いので rocm は入れていない。
- `ollama --version` と `/api/version` が 0.40.12。起動のログで CUDA (cuda_v13、driver 13.2) の GPU を見つけている。
- gemma4:e4b で `/api/chat` を 1 回流し、答えが返った。
  - 初回はモデルの変換込みで 1 分 41 秒かかった。
  - 43/43 層が GPU に載り、50.9 tok/s。
- バックエンドの `/api/fs/system/services` で ollama が `up`・版 0.40.12、`/api/fs/ai/status` で Ollama の行が `reachable`。
- モデルのディレクトリは 6.2 GB のまま (控えが増える分は、まだ見えていない)。
