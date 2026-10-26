# インデックスワーカーと whisper のユニットが SIGTERM で止まらない (2026-10-19)

> **2026-10-26: 直したので `done/` に移した。** 2 つの本体 (`rag_index_worker`・`whisper_service`) が SIGTERM のハンドラを置いた (`core/src/process.rs` の `stop_requested`)。`PrivatePIDs=yes` は外していない。
> dev で、新しい本体を入れて止めた時間を測った: インデックスワーカー 3 回 0.03〜0.04 秒、whisper 3 回 0.01〜0.96 秒。どれも `Result=success`・`ExecMainStatus=0` で、journal に `Killing`・`timed out` は出なかった。古い本体の 1 回目の再起動は、調査のとおり 90 秒かかった。
> 方針は [open-research-priority-fixes-2026-10-26.md](../../plan/done/open-research-priority-fixes-2026-10-26.md) の段 1、直した内容は [prs/open-research-priority-fixes-2026-10-26.md](../../prs/open-research-priority-fixes-2026-10-26.md)。

`rag-index-worker` と `rag-whisper` は、`systemctl stop` (`restart` の前半も同じ) で止まらない。systemd は `TimeoutStopSec` の 90 秒を待ち、そのあと SIGKILL で止める。

2026-10-19 の dev のセットアップ (`architecture-review-setup-verify-2026-10-19.md`) で、インデックスワーカーの停止が SIGKILL になったことから見つけた。この文書は調査なので、直し方は書かない。

## 起きていること

rag-system-dev で、起動の 5 秒後に止めて測った。

| ユニット | 回数 | 止まるまで | 結果 (`Result`) |
| --- | --- | --- | --- |
| rag-index-worker | 3 | 90.28 秒・90.18 秒・90.28 秒 | timeout |
| rag-whisper | 1 | 90.27 秒 | timeout |

- journal には `State 'stop-sigterm' timed out. Killing.` が出て、終わりの状態は `code=killed, status=9/KILL` になる。
  - SIGTERM で終わり始めていたなら、状態は 15 になるはずである。9 なので、SIGTERM ではまったく終わり始めていない。
- 2026-10-18 の dev では、同じインデックスワーカーの停止 (5 回) は同じ秒で終わっていた。
  - dev のユニットは、10-19 のセットアップで今のインストーラのものに書き直された。それより前のユニットが `PrivatePIDs` を持っていたかは確かめていない。

## 原因

- **2 つのユニットは自分の PID 名前空間を持つ**。`PrivatePIDs=yes` は `ai_unit_sandbox_lines` (`setup/container/85-users-and-storage.sh`) が書く。
  - 加えたのは SE-38 (2026-10-13、2573a293) で、rag-ai の利用者を共有するユニットが互いにシグナルを送れないようにするためだった。
  - インデックスワーカーのユニットも、同じ行を使う (`setup/container/95-units.sh`)。
- **そのため、本体は名前空間の PID 1 (init) になる**。`/proc/<pid>/status` の `NSpid` は、2 つとも「ホストの番号、1」だった。
- **名前空間の init は、ハンドラを置いていないシグナルを受けない**。カーネルは、名前空間の init に向けたシグナルのうち、init がハンドラを置いていないものを捨てる (親の名前空間からの SIGKILL と SIGSTOP は除く)。
  - 既定の動作 (終了) に任せている SIGTERM は、届いても何も起きない。
- **2 つの本体は SIGTERM のハンドラを置いていない**。
  - `rag_index_worker` と `whisper_service` は、Rust の 2 つのクレート (`src/`・`core/src/`) のどこでも、`tokio::signal`・`sigaction` などでシグナルを受けていない。
  - 実行中のプロセスの `SigCgt` は `0000000100000440` (SIGBUS・SIGSEGV・33 だけ) で、`SigIgn` は SIGPIPE だけ、`SigBlk` は 0 だった。

## 同じ形のほかのユニット

dev で、`rag-*` のユニットを全部見た (2026-10-19)。

| ユニット | `PrivatePIDs` | 本体 | SIGTERM のハンドラ | 止まり方 |
| --- | --- | --- | --- | --- |
| rag-index-worker | yes (PID 1) | rag_index_worker | 無い | 90 秒後に SIGKILL |
| rag-whisper | yes (PID 1) | whisper_service | 無い | 90 秒後に SIGKILL |
| rag-llama-embedding | yes (PID 1) | llama-server (起動役が exec する) | ある | すぐ止まる |
| rag-clip・rag-face・rag-yomitoku | yes (PID 1) | python | ある | すぐ止まる |
| rag-backend | no (ホストの名前空間) | fs | 無い | SIGTERM の既定の動作ですぐ終わる |
| rag-frontend-dev | no | node | ある | すぐ止まる |

## 影響

- このユニットを再起動するたびに、90 秒待つ。次のどれでも起きる。
  - セットアップ
  - `apply-config` が、変わった設定ファイルの読み手として再起動するとき
  - 運用者の `systemctl restart`
  - 機械の停止
- 待つ間も、プロセスは動き続ける。インデックスワーカーは、その間もタスクを取りうる。
- 90 秒後の SIGKILL は、処理の途中で止める。
  - インデックスワーカーが取っていたタスクは、次の起動が取り戻す (`reset_worker`)。途中まで取得したファイルは、次の起動が作業用のディレクトリごと消す。
  - whisper の文字起こしは、途中で失われる。
