# セキュリティの精査で残ったもの (38〜47) の残り (2026-10-26)

[security-leftovers-remaining-2026-10-19.md](security-leftovers-remaining-2026-10-19.md) の残り。2026-10-26 に、方針 [open-research-priority-fixes-2026-10-26.md](../../plan/done/open-research-priority-fixes-2026-10-26.md) で直したもの (39 の一部・41・43・44・45 の一部・46 の一部) を元の名前の文書に残して `done/` に移し、直していない分を分けた。

2026-10-31 に、方針 [security-leftovers-fixes-2026-10-30.md](../../plan/done/security-leftovers-fixes-2026-10-30.md) の 39 と、46 の 7z の差し替えを直した ([prs/parsers-to-rag-parse-2026-10-31.md](../../prs/parsers-to-rag-parse-2026-10-31.md))。その分をこの文書に残し、残りは [security-leftovers-remaining-2026-10-31.md](../open/security-leftovers-remaining-2026-10-31.md) に分けた。

---

## 39. バックエンド (root) のプロセスの中で、アップロードされたファイルを解析するライブラリ (残り)

> **済み (2026-10-31)。** 下の「残っているのは」の分は、yrs を除いて `rag_parse` に出した (prs `parsers-to-rag-parse-2026-10-31.md`)。yrs は外に出さない: セッションの状態がバックエンドのメモリにあり、更新を受けて木を持ち続けるので、1 回ごとに子へ渡す形にならない。量の上限 (SR-28・SR-30・SR-31・SR-33) と作業量の上限で抑える。残る検査 (`read_string`・`Range<u32>::decode`・`Any::decode`) は 46 の共同編集 (46c) で直す。

2026-10-26 に、C / C++ で書かれたもの (RAR の一覧と展開の libunrar・SQLite のプレビュー・zip の zstd など Rust でない圧縮の項目) と 7z の見出しの一覧を、変換用の利用者の子 `rag_parse` に出した ([prs/open-research-priority-fixes-2026-10-26.md](../../prs/open-research-priority-fixes-2026-10-26.md) の段 9)。

残っているのは、Rust で書かれ、作業量の予算で抑えたもの。いずれも root のバックエンドの中で読む。
- 7z の項目の展開 (`sevenz-rust2`、`extract_sevenz_entry`)。1 つのブロックを 1 本のスレッドで復号する。
- yrs の復号 (共同編集の更新)。セッションの状態がバックエンドのメモリにあり、外へ出せない。
- `image` の各形式・`delharc`・`cab`・`icns`・PE のアイコン。

メモリの安全は言語が持つ。論理の欠陥と資源の食い潰しは残る (量の上限は SR-28・SR-30・SR-31・SR-33 で付けた)。


## 46 のうち、7z (段 10)

- **7z** (段 10): 前検査と crate の読みの間にファイルを差し替えられると前検査をすり抜ける (SD-2 から続く作りの限界)。`Any::decode` の入れ子の深さにも上限が無い (確認役の指摘で見つかり、調査・方針に項目が無い)。

> **前検査と読みの間の差し替えは済み (2026-10-31)。** 7z の一覧と項目の展開は、`rag_parse` が作業場所の写し (helper だけが持つ) を読む。前検査 (`sevenz_open::read`・`check_block`) と crate の読みが同じ写しを見るので、差し替えられない。`Any::decode` の入れ子の深さは、46 の共同編集に移した。
