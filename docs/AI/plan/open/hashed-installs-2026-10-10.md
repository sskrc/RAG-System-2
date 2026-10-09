# root が入れる Python と pnpm をハッシュで固定する (SC-72) の方針 (2026-10-10)

調査: [security-review-2026-10-07.md](../../research/open/security-review-2026-10-07.md) の SC-72。
元の計画: [security-review-fixes-2026-10-07.md](security-review-fixes-2026-10-07.md) の段 10 の SC-72 (AI ワーカーの venv はインデックスと GPU の組み合わせごとに固定が要り、規模 L なのでここに切り出した。結果は元の計画の SC-72 の行に書く)。

## 何を直すか

セットアップは root で次のものを取って入れる。どれもハッシュの照合が無いので、配布元か経路が侵害されると、その中身がコンテナの root で動く。

| 何を | 今 | 
| --- | --- |
| venv の pip・setuptools・wheel | `pip install --upgrade pip wheel setuptools` (版も無い) |
| AI ワーカーの venv | torch を GPU に合わせたインデックス (PyPI / pytorch の cu126・cpu) から、残りを requirements.txt と lock (`-c` の制約だけ) で、onnxruntime を種類に合わせたインデックス (Azure の CUDA 12 フィード) から。NVIDIA のランタイムは範囲指定で引き上げ |
| pnpm | `npm install -g pnpm@<版>` |
| run_code の像の pip | 版だけ |

## 決めたこと

- **pip は全部 `--require-hashes --only-binary :all:`** で入れる。ハッシュが合えば、どのインデックスから来ても中身は同じなので、複数のインデックスを並べても差し替えは起きない。sdist (入れるときにコードが動く) は取らない。
- **一覧は生成する**。手で書かない。`scripts/hashed-locks.sh` が uv (`uv pip compile --generate-hashes --universal`) で、入力 (`*.in`) から全部の推移的な依存を版とハッシュ付きで書き出す。uv は書き出すときだけ使い、入れるのは今までどおり venv の pip。
- **AI ワーカーは組み合わせごとに 1 つの一覧**。インストーラが選ぶ組み合わせは次の 4 つで、それぞれ x86_64 と aarch64 の両方を 1 つの一覧で持つ (`--universal`)。
  - `pypi-cuda`: NVIDIA (sm 7.5 以上)。torch は PyPI、onnxruntime-gpu も PyPI
  - `cu126`: NVIDIA (sm 7.5 未満)。torch は pytorch の cu126、onnxruntime-gpu は CUDA 12 フィード、NVIDIA のランタイムの引き上げも一覧に入れる
  - `pypi-openvino`: Intel の GPU / NPU。onnxruntime-openvino
  - `pypi-cpu`: どれも無い。onnxruntime (CPU)
  - 明示の上書き (`AI_WORKER_TORCH_INDEX_URL` など) は、この 4 つのどれかに当たるものだけを受ける。当たらないものは止める (一覧の無い取り方をしない)。
- 一覧は Python の版を書く (cp314 の wheel)。venv の Python が違えば止める。
- **pnpm は packageManager に `+sha512.<hex>`** を書き (corepack の形)、セットアップは `npm pack` で取った tarball の sha512 を照合してから `npm install -g <tarball>` する。コンテナの `corepack pnpm` も同じハッシュで確かめる。
- run_code の像は、同じ生成の一覧を `COPY` して `--require-hashes --only-binary :all:` で入れる。

## 段

| 段 | 内容 | 状態 |
| --- | --- | --- |
| 1 | venv の pip・setuptools・wheel を、ハッシュ付きの一覧 (`apps/ai-worker/requirements-bootstrap.txt`) で入れる (本番と dev) | ✅ 生成の道具 `scripts/hashed-locks.sh` もここで作った (uv 0.12.24)。dev の新しい venv で入ることを確かめた |
| 2 | pnpm: packageManager にハッシュ、セットアップは tarball を照合してから入れる (本番と dev) | ✅ 16 進は registry の dist.integrity と一致した。CI の pnpm/action-setup@v4 は packageManager をそのまま `pnpm install` に渡すので、ハッシュ付きの指定をその形で入れられることを dev で確かめた。コンテナの `corepack pnpm` もハッシュを照合して動く |
| 3 | run_code の像: ハッシュ付きの一覧で入れる。dev で像を作り直して確かめる | ✅ 像は「無ければ作る」だったので、Dockerfile と一覧が変わっても作り直されなかった。作った元のハッシュをラベルに持たせ、違えば作り直す。dev で作り直し、run_code の実物のテスト (19 件) が通った |
| 4 | AI ワーカー: 生成の道具 (`scripts/hashed-locks.sh`)、4 つの一覧、インストーラを一覧 1 つの `--require-hashes --only-binary :all: --no-deps` に。テスト (組み合わせの選び方、Python の版の照合) | ⬜ |
| 5 | dev で確かめる: dev の組み合わせ (`pypi-cuda`) で新しい venv を作り、AI のサービスが今の venv と同じに動くこと | ⬜ |
