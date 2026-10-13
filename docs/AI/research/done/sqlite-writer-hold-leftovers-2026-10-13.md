# 共有 writer を長く握る書き込みの残り (4)

SQLite の書き込み接続 (`Database::writer()` の 1 本) を、誰かが長く握る問題の、直した後に残ったもの。直したものは本文と各 prs にある。

> **顔のクラスタの照合は 2026-10-13 に書き込み接続の外へ出した** ([face-cluster-match-outside-writer-2026-10-13.md](../../prs/face-cluster-match-outside-writer-2026-10-13.md))。残り (ディスクの待ち) は [sqlite-writer-hold-leftovers-remaining-2026-10-13.md](../open/sqlite-writer-hold-leftovers-remaining-2026-10-13.md) に分けた。以下は、分ける前の本文に、2 つの残りの行き先を足したもの。

2026-10-13 に、常設の残課題表 remaining.md を廃止してこの文書に移した (本文は移しただけで、書き換えていない)。remaining.md の項目番号は、それまでのコードのコメントと過去の文書が指していた番号で、[docs/AI/README.md](../../README.md) の「remaining.md の廃止」に対応を書いた。

---

## [~] 4. 共有 writer を長く握る書き込み

SQLite の書き込み接続は `Database::writer()` の 1 本なので、誰かが長く握ると、メタデータを書くほかの要求がその分待つ。
`GET /system/stats` の `database` に、待ち (`writer_wait`)・握った時間 (`writer_hold`。取った行ごとの合計と最大を `longest_in_total` に上位 15)・背後のチェックポイント (`checkpoint`) が出る。

2026-10-06 に直したもの: チェックポイントを書き込みの外へ ([sqlite-writer-checkpoint-2026-10-06.md](../../prs/sqlite-writer-checkpoint-2026-10-06.md))、写真検索の全文インデックスの併合 ([sqlite-fts-merge-2026-10-06.md](../../prs/sqlite-fts-merge-2026-10-06.md))、unlink のブロブの削除と監査ログ ([fuse-removals-and-audit-batching-2026-10-06.md](../../prs/fuse-removals-and-audit-batching-2026-10-06.md))、FUSE の要求の並列化 ([fuse-concurrent-dispatch-2026-10-06.md](../../prs/fuse-concurrent-dispatch-2026-10-06.md))。方針は [sqlite-writer-holds-2026-10-06.md](../../plan/done/sqlite-writer-holds-2026-10-06.md) と [fuse-concurrent-dispatch-2026-10-06.md](../../plan/done/fuse-concurrent-dispatch-2026-10-06.md)。

直した後に、最初の試験でホストを落としたのと同じ静止画 2,247 枚を、749 枚、続けて 1,498 枚と取り込んだ (2026-10-06、空きメモリで止まる監視つき。発動せず、空きは 11.9 GB 以上)。その間、FUSE で 1 バイトのファイルの作成と削除を 300 回ずつ 15 秒ごとに行い、取り込みと関係の無いフォルダを 20 ms ごとに読んだ。作成と削除の EIO は 0。unlink の p99 は回ごとに最大 71 ms (最初の試験の詰まる前の 4 分で 90〜330 ms)、作成の最大は 504 ms。関係の無いフォルダの読み取りが 100 ms 以上止まったのは 62,049 回のうち 13 回 (最大 223 ms)。11 回は 2 段目の複製の最中、2 回は 1 段目の複製が終わった 33 秒後。2 段目の複製の後の 10 分には 1 回も無かった。

**残り**:

- **ディスクの待ち**: 混んだディスクでは、1 行の書き込み (inode の作成・削除、メディアのメタデータ、タスクの登録) が数百 ms 書き込み接続を握り、背後のチェックポイントも 1 回に最大 2.6 秒かかる。FUSE は並列にしたので、これで止まるのはメタデータを書く要求と、その間ディスクを待つ DB の読み取りだけになった (上の 13 回はこれと見ている)。中身のあるファイルを O_TRUNC で上書きした後の close も、ext4 が書き出しを始めるので混んだディスクでは遅い (変える側のスレッドだけを止める)。dev の保存先は ext4 で使用率 95%、ホストのデスクトップと同じディスクなので、本番のディスクで同じかは分からない。 → [sqlite-writer-hold-leftovers-remaining-2026-10-13.md](../open/sqlite-writer-hold-leftovers-remaining-2026-10-13.md) に分けた。
- **顔のクラスタの照合がクラスタの数に比例する**: `apply_index_result` は、顔 1 つごとに有効なクラスタの埋め込みを全部読んで比べる (書き込み接続を握ったまま。読むのは写真の持ち主のクラスタだけ: SC-20)。今のクラスタ 176 個で顔 1 つ 0.12 ms。1 万個なら顔 1 つ約 7 ms、20 人の集合写真で 140 ms ほどになる見込み。今は長い書き込みの上位に入らない ([sqlite-writer-holds-2026-10-06.md](../../plan/done/sqlite-writer-holds-2026-10-06.md) の 2 は「行わない」にした)。 → 2026-10-13 に直した ([face-cluster-match-outside-writer-2026-10-13.md](../../prs/face-cluster-match-outside-writer-2026-10-13.md))。

---

## VFS の回帰確認 (dev、修正前は 100% 失敗 / 22 回目で EIO だったもの)

```bash
cd /mnt/rag && rm -rf _t && mkdir _t && cd _t && git init -q repo \
  && (cd repo && touch a && git add . && git -c user.email=t@t -c user.name=t commit -qm i) \
  && git clone -q /mnt/rag/_t/repo c1 && echo "clone OK"
python3 - <<'PY'
import os, time
lat = []; eio = 0
for i in range(300):
    p = f"f{i}"; open(p, "wb").write(b"x")
    t = time.perf_counter()
    try: os.unlink(p)
    except OSError: eio += 1; continue
    lat.append((time.perf_counter() - t) * 1000)
lat.sort(); print(f"eio={eio} p99={lat[int(len(lat)*0.99)-1]:.2f}ms")
PY
cd / && rm -rf /mnt/rag/_t
```
