# CI に ai-worker の試験・shellcheck・Python の依存の監査を足した (段 O2、2026-10-18)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 O2 (AR-107)。前の段: `architecture-review-setup-basics-2026-10-18.md` (O1)。

CI のジョブは backend・frontend・registry・audit の 4 つで、次を見ていなかった。

- `apps/ai-worker/tests` (11 ファイル)。全部の venv (数 GB) が要る作りと考えられていて、dev のコンテナでしか回していなかった。
- shellcheck。`async-setup.sh` には `bash -n` だけで、コンテナの側のインストーラ (`<<'INSTALL'`) と dev の手順 (`<<'CONTAINER'`) は、ホストのファイルの中の文字列なので、どの検査も中を見ていなかった。
- Python の依存の監査。`scripts/audit-deps.sh` は cargo と pnpm だけだった。

## 変えたこと

- **ai-worker の試験** (ジョブ `ai-worker`): 試験が要るのは Web の部分と画像の扱いだけで、モデルの読み込みは関数の中で import している (torch・yomitoku が要る試験は、無ければ飛ぶ)。`apps/ai-worker/requirements-test.in` (fastapi・httpx・requests・numpy・pillow・python-multipart) から、`requirements.lock` の版でハッシュ付きの `requirements-test.txt` を作り (`scripts/hashed-locks.sh`)、Python 3.14 の venv に `--require-hashes --only-binary :all:` で入れて `unittest` を回す。
- **shellcheck** (registry のジョブ): `scripts/check-shell.sh` が、追跡している `*.sh` の全部と、`async-setup.sh` のヒアドキュメントの中のスクリプト 4 つ (書き出して別に見る) に shellcheck を既定の厳しさで掛ける。版は `shellcheck-py==0.11.0.1` に固定した。指摘は 0 件にした。
  - **バッククォートが実行されていた**: sssd.conf を書く引用の無いヒアドキュメントの中のコメント (SE-12 の説明) が `` `victim@authentik` `` を書いていて、セットアップのたびにそれをコマンドとして実行していた (見つからずに標準エラーへ出て、コメントからその語が抜けていた)。引用符にした。
  - そのほか: 使わない変数と読み飛ばす欄 (`_` にした)、`trap` から呼ぶ関数 (理由付きの disable)、わざと単語に分けるユニットの一覧 (理由付きの disable、dev の止める一覧は配列の `stop_dev_units` にした)、実行時に読むファイルの `source` (`source=/dev/null`)、`A && B || C` の形の検査 (`if ! { A && B; }` にした)、ファイルの一覧を `$(cat …)` で渡していたところ (配列にした)、同じファイルを読みながら追記していたところ (一時のファイルを経る)、`ls` の出力を読んでいたところ (`find`)。
- **Python の依存の監査** (audit のジョブ): `scripts/audit-deps.sh python` が、セットアップが入れるハッシュ付きの一覧すべて (AI ワーカーの 7 つ・bootstrap・試験・run_code の像・yt-dlp) に pip-audit を掛ける (`--no-deps`: 依存はすべて一覧にある)。版は `pip-audit==2.10.1`。
  - 見つかった既知の脆弱性を直した: urllib3 2.7.0 (AI ワーカーの 7 つの一覧、PYSEC-2026-4175〜4177) を 2.8.0 に、run_code の像の pillow 12.1.0 (37 件) を 12.3.0 に。
- **一覧を作り直しても、ほかの版が動かないようにした**: `scripts/hashed-locks.sh` は、今ある一覧を uv の出力の種にする (uv はその版を保つ)。前は毎回まっさらに作っていたので、`requirements.lock` に無い依存 (huggingface-hub・pydantic-core など) が、そのときの最新に動いた。urllib3 を上げたときに動いたのは urllib3 だけ。

## 残したもの (AR-107 の残り)

- モバイルのアプリの試験 (Flutter の実行環境が要る)、`vite build` (ベンダリングした資産を取ってくる必要がある)、pub の死蔵の走査 (`scripts/dead-pub-scan.sh`)。ロックの一覧と入力の整合は段 O8 (uv のロック 1 つ)。フロントとバックエンドの経路の対応は、段 W12 の契約の試験 (`pnpm test` の中) が見るようになった。
- `async-setup.sh` をファイルに分けるのは段 O3。分けた後は、`check-shell.sh` がヒアドキュメントを書き出す部分が要らなくなる。

## 確かめたこと

- `scripts/check-shell.sh` (shellcheck 0.11.0) が 0 件。直したスクリプトの検査 (`check-settings-registry.sh` は全部 OK、`check-proxy-routes.sh` は前と同じ 4 件の OK) と `bash -n` が通った。
- ai-worker の試験: dev のコンテナの Python 3.14 で、CI と同じ手順 (新しい venv に `requirements-test.txt` をハッシュ付きで入れる) で 105 件が通った (10 件は torch・yomitoku が無いので飛ぶ)。
- `scripts/audit-deps.sh python` が 11 の一覧すべてで「既知の脆弱性なし」。
- バックエンドの試験 (セットアップのスクリプトを読む試験を含む) が通った。
