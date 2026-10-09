# root が入れる Python と pnpm をハッシュで固定する (SC-72) の方針 (2026-10-10)

調査: [security-review-2026-10-07.md](../../research/open/security-review-2026-10-07.md) の SC-72。
元の計画: [security-review-fixes-2026-10-07.md](../open/security-review-fixes-2026-10-07.md) の段 10 の SC-72 (AI ワーカーの venv はインデックスと GPU の組み合わせごとに固定が要り、規模 L なのでここに切り出した。結果は元の計画の SC-72 の行に書く)。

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
| 4 | AI ワーカー: 生成の道具 (`scripts/hashed-locks.sh`)、4 つの一覧、インストーラを一覧 1 つの `--require-hashes --only-binary :all: --no-deps` に。テスト (組み合わせの選び方、Python の版の照合) | ✅ 一覧は 7 つ (`pypi-cuda`・`pypi-cpu`・`cpu` を x86_64 と aarch64、`cu126` を x86_64)。下の「結果」の 3 つの違いがある |
| 5 | dev で確かめる: dev の組み合わせ (`pypi-cuda`) で新しい venv を作り、AI のサービスが今の venv と同じに動くこと | ✅ dev の venv をこの形で作り直した。下の「結果」 |

## 結果 (2026-10-10)

全部の段を入れた。記録は [security-review-fixes-2026-10-07.md](../../prs/security-review-fixes-2026-10-07.md) の段 10 の SC-72。

方針から変えたところ:

- **sdist を 1 つだけ許す**。yomitoku が使う omegaconf は `antlr4-python3-runtime==4.9.3` を求め、これは sdist しか無い (純 Python)。`--only-binary :all: --no-binary antlr4-python3-runtime` にし、ほかは wheel だけ。sdist もハッシュで固定し、`--no-build-isolation` で venv の (ハッシュで入れた) setuptools で作る。build isolation のままだと、作るための道具がハッシュ無しで入る。許すものは `SDIST_PACKAGES` (インストーラ) と `ai_sdists` (生成の道具) の 2 か所に同じ名前で書く。
- **openvino は一覧が無い**。onnxruntime-openvino には Python 3.14 の wheel が 1 つも無い。自動の選び方は、Intel のアクセラレータがあっても CPU 版にする (今までも、ここで sdist を作ろうとして失敗していたはず)。明示して選んだときは止める。
- **`cpu` (pytorch の cpu インデックス) の一覧も作った**。`AI_WORKER_TORCH_INDEX_URL=cpu` は今もある上書きで、CUDA のライブラリを持たない小さな venv になる。自前のインデックスの URL は、一覧が無いので受けない。
- cu126 は 3 つのインデックス (pytorch cu126・Azure の CUDA 12 フィード・PyPI) から解決する。onnxruntime-gpu 1.29.0 は PyPI にも同じファイル名 (別の中身、CUDA 13) があるので、uv は `unsafe-first-match` でフィードを先に見る。一覧のハッシュはフィードのものだけで、PyPI の同名のファイルのハッシュは 1 つも入っていない (確かめた)。pip はハッシュの合う候補しか取らないので、PyPI の方は入らない。

dev で確かめたこと:

- 新しい venv (`pypi-cuda-x86_64`): torch 2.14.0+cu130 が RTX 2060 で CUDA を使い、onnxruntime-gpu 1.30.0 に CUDA の実行プロバイダがあり、torchvision の C の演算 (nms) が動く。ai-worker のテスト 109 件が通った。前の venv との違いは cuda-bindings と cuda-pathfinder のパッチ版だけ (前の lock の制約の外だったもの)。
- dev の venv をセットアップと同じ手順で作り直して、yomitoku・face・clip を動かした。CLIP の文の埋め込み (768 次元)、Yomitoku の OCR (CUDA で「HELLO 2026」を読んだ)、insightface の読み込み (CUDA) が通った。
- `cpu` の一覧も捨てる venv に入れ、torch 2.14.0+cpu が pytorch の cpu インデックスからハッシュの照合つきで入ることを見た。cu126 は実機 (Pascal) が無いので入れていない。解決とハッシュの出どころだけを確かめた。

