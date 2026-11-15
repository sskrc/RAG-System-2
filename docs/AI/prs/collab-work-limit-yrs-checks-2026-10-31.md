# 共同編集: 作業量の上限と yrs の検査 (46c)

方針: [security-leftovers-fixes-2026-10-30.md](../plan/done/security-leftovers-fixes-2026-10-30.md) の 46c。調査: [security-leftovers-remaining-2026-10-31.md](../research/open/security-leftovers-remaining-2026-10-31.md) の 46「共同編集」。前の段の記録は [security-review-fixes-2026-10-12.md](security-review-fixes-2026-10-12.md) の段 10 (SE-63・SE-64)。

## 1. 作業量の上限 (vendor/yrs)

欠陥: `work_limit` は走査の歩数 (兄弟・キーの鎖・move の範囲) だけを数えていた。`Item::integrate` の `conflicting_items.clear()`、ブロックの分割 (`ClientBlockList::insert` が右側の cell を動かす・`Item::splice` が文字列を写す) は数えず、削除集合の 1 文字ずつの範囲を並べた更新は、歩数を使わずに分割を重ねられた。

直し方: `work_limit::take_work(n)` を足し、同じ歩数から引く。`clear()` は集合の容量 / 16 + 1、`insert` は右に動く cell 数 / 32 + 1、`splice` は右に写す長さ / 64 + 1。歩数が尽きたら `Update::integrate` の各ブロックの前と `apply_delete` の各範囲の前で止まる (`UpdateError::WorkLimit`)。呼び手 (`integrate_updates`) は今までどおり `with` の戻り値で `DOCUMENT_TOO_COMPLEX` にする。

## 2. 使い切った文書が居座らない

欠陥: `DOCUMENT_TOO_COMPLEX` (と `DOCUMENT_NOT_TEXT`) の文書は、そのセッションが `oversized` のままテーブルに残った。接続は閉じられるが、再接続した参加者は同じ閉じたセッションに入り、全員が居なくなって猶予が過ぎるまで同じ拒否を受けた。書き込み権のある 1 人が、自分が開けるファイルの共同編集を落とせた。

直し方: 更新が文書を使えなくした拒否 (`is_document_spoiled`) では、`CollabManager::evict` がそのセッションをテーブルから外す (まだそのファイルのセッションであるときだけ)。次に開く人は、保存されたファイルから新しいセッションを得る。閉じられた接続の画面は今までどおりセッションなしで編集を続け、保存では手元の内容を使う。保存の経路 (`merge_client_state`) も同じ。サイズ超過 (`DOCUMENT_TOO_LARGE`) は文書が壊れたのでなく大きいだけなので、外さない。

## 3. yrs の検査 (vendor/yrs)

- `Read::read_string` と v2 の `StringDecoder::new` は `from_utf8_unchecked` だった。`from_utf8` に替え、不正な並びは `Error::UnexpectedValue`。(`lib.rs` の uuid の 16 進は ASCII を自分で書いた並びなので触らない。)
- `Range<u32>::decode` は `clock + len` を検査なしで足した (debug で panic、release で巻き戻って始点が終点より後の範囲)。`checked_add` にして、溢れたら `UnexpectedValue`。
- `Any::decode` の入れ子の深さの上限 (`MAX_ANY_DEPTH` 128) は SE-63 の df17599c で入っていた。調査の文面が古かったので、ここでは確かめただけで、試験 `a_value_nested_without_end_is_refused_not_recursed` が既にある。

直しは `scripts/patches/yrs-bounded-decode.patch` に足し、素の 0.24.0 に当てると `vendor/yrs` と同じになることを確かめた (取り込み直しても残る)。各行に `RAG-System patch (46c)` の印がある。上流への報告は所有者が行う (検査なしの `from_utf8_unchecked` と、検査なしの足し算の 2 件。作業量の上限は上流に無い仕組みなので報告の対象は前の 2 件)。

## 確かめ方

- `cargo test -p fs --lib editor_collab`: 47 件通過。
- 新しい試験 3 本。vendor の直しを外した状態では、`the_work_limit_covers_the_splits_of_a_delete_set` と `the_decoder_checks_utf8_and_the_end_of_a_range` が落ちることを見た。`a_spoiled_session_is_not_kept` は `evict` の試験 (別のセッションは外さない)。
- 既存の SE-64 の試験 (`an_update_that_takes_too_much_work_closes_the_document` など) は元のまま通る。

## 残ったこと

- 実機の WebSocket で、拒否の後に別の接続が新しいセッションに入るところは確かめていない (試験はテーブルの操作まで)。
- 上流への報告 (所有者)。
