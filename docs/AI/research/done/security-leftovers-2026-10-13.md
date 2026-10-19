# セキュリティの精査で残ったもの (38〜47)

**2026-10-19 に分けた**。40 の全部と 44 の一部が、設計の監査の修正 (2026-10-16〜19) で済んでいた。この文書には済んだ部分だけを残し、残りは [security-leftovers-remaining-2026-10-19.md](../open/security-leftovers-remaining-2026-10-19.md) に移した (番号は元のまま)。

見送ると決めたもの・範囲の外に置いたもの・見ていない範囲・直した後に残った別の問題。

2026-10-13 に、常設の残課題表 remaining.md を廃止してこの文書に移した (本文は移しただけで、書き換えていない)。remaining.md の項目番号は、それまでのコードのコメントと過去の文書が指していた番号で、[docs/AI/README.md](../../README.md) の「remaining.md の廃止」に対応を書いた。

---

17 までは 2026-10-05 に閉じた (フロントの `pnpm audit --prod --audit-level high` は 0 件で、CI で失敗扱い)。
2026-10-06 の精査 (security-review-2026-10-06.md) は 2026-10-07 にすべて直した。ここには、その方針で見送ると決めたもの (38) と、範囲の外に置いたもの (39) を置く。
2026-10-12 の 4 回目の精査 ([security-review-2026-10-12.md](../done/security-review-2026-10-12.md)、SE-1〜SE-80) の修正は、SE-23 を除いて 2026-10-13 に全部入った。直しで残ったもの (SE-15・SE-38 の 40・41)、見ていない範囲 (42)、別の問題 (43〜47) は、ここに置く。
同じ日の 2 回目の精査 ([security-review-2026-10-07.md](../done/security-review-2026-10-07.md)、SC-1〜SC-80) は、その文書で扱う。
2026-10-10 の 3 回目の精査 ([security-review-2026-10-10.md](../done/security-review-2026-10-10.md)、SD-1〜SD-95) も、その文書で扱う。

## 40. AI ワーカーは、バックエンドのループバックの相手を確かめない (SE-15 の残り)

[security-review-2026-10-12.md](../done/security-review-2026-10-12.md) の SE-15 (AI ワーカーの `fetch_remote_config` が、バックエンドのループバックのポートで答えた相手の応答の全キーを型も見ずに設定へ重ねる) は、2026-10-13 に**採るキーを 5 つに絞る**ところまで直した (9f0430ab)。
モデルの場所・`trust_remote_code`・アイドルの時間は、応答では変わらなくなった。
方針の「着手前に決めること」2 の推奨は 2 段で、後ろの**相手がバックエンドであることを確かめる手段**は、まだ無い。

- バックエンドの再起動の隙にそのポートを取った別の uid は、今も 4 つの bool (OCR・顔検出・類似検出・意味検索の無効化) と `AI_OCR_DEVICE` の文字列 (`ocr_worker.py` で `YomitokuOcrProvider` に渡る) を決められる。
- AI ワーカーが AI トークンをそのポートへ送るので、相手にトークンが渡る。トークンが通るのは worker-config だけなので、被害は設定の取得に限られる。
- 索引ワーカー側には、同じ問いに `loopback_owner` (`/proc/net/tcp` で待ち受けの持ち主の uid を見る。SE-80) がある。AI ワーカーの Python 側には無い。

**残り**: 相手の確認を足す。`/proc/net/tcp` の持ち主の確認を Python に移すか、root 所有の Unix ソケット (か root 所有の秘密) でバックエンドと話す。トークンを渡す側 (AI ワーカーから rag-ai の 3000 へ) にも同じ確認が要る。

**2026-10-17 に無くなった**。AI ワーカーは、バックエンドに設定を聞かなくなった (`fetch_remote_config`・`DEFAULT_REMOTE_CONFIG`・バックエンドの URL を消した。設定は env から読み、機能のスイッチはバックエンドだけが持つ。prs `architecture-review-ai-node-settings-2026-10-17.md`)。AI ワーカーの AI トークンは、要求を受けるときに照らすだけになり、どこへも送らない。相手を確かめる必要のある取得そのものが無い。

## 44. 応答の読みと redirect の方針が、AI サービス以外に残る (SE-60 の残り) のうち済んだもの

元の項目のうち、次の 3 つが済んだ。上限なしの読み・`download_to_temp`・pull がチャットの停止を見ないことは、残りの文書の 44 に残した。

- redirect の方針 (`redirect(Policy::none())`) は rag_index_worker の `BackendClient` (SE-43) にだけ入れた。`workers/media_jobs.rs` の内部 API のクライアント・`common/embedding_native.rs` の埋め込みクライアント・`workers/rag_index_worker/whisper.rs` の起動待ちにも、方針が無い。
  - **2026-10-17 に直った**。HTTP のクライアントは宛先の種類ごとの `common::http::Clients` だけになり、どれもリダイレクトに従わない (prs `architecture-review-clients-2026-10-17.md`)。
- 直読み禁止のテストは、`AI_SERVICE_FILES` と `BOUNDED_READ_FILES` に載るファイルだけを走査する。`ai_client` を使わず自前の reqwest で AI サービスを呼ぶファイルは、一覧に足さない限り走査の外にある。
  - **2026-10-17 に直った**。`common/http.rs` の外でクライアントを作ると、試験 `clients_are_made_here_and_the_token_header_is_named_here` が落ちる。自前の reqwest で呼ぶファイルは作れない (prs `architecture-review-clients-2026-10-17.md`)。2026-10-18 から、AI サービスへは `common::ai_service_client` だけが行く (prs `architecture-review-ai-worker-2026-10-18.md`)。
- 同じモデルの pull が重なりうる (`PullRegistration::start` は登録を上書きするだけ)。
  - **2026-10-18 に直った**。同じ (Ollama, モデル) を 2 人が頼むと、2 人目は 1 本目を待つ。インデックスワーカーも自分では pull せず、バックエンドに頼む (prs `architecture-review-ollama-2026-10-18.md`)。
