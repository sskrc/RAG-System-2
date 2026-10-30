# Netron のタイトル・XSLT の取得・接頭辞付きの根の章 (47c)

方針: [security-leftovers-fixes-2026-10-30.md](../plan/open/security-leftovers-fixes-2026-10-30.md) の 47c。元の調査: [security-leftovers-remaining-2026-10-31.md](../research/open/security-leftovers-remaining-2026-10-31.md) の 47。前の段: [security-review-fixes-2026-10-12.md](security-review-fixes-2026-10-12.md) の SE-44・SE-47・SE-48。

## 欠陥と直し

- **Netron のサイドバーのタイトル** (`public/netron/view.js` の `Sidebar._update`): `entry.title` を `innerHTML` に入れていた。今の呼び手は固定の文字列だけだが、モデル由来の文字列を渡す呼び手が増えると、SE-47 と同じ形になる。`textContent` にし、`scripts/patches/netron-hardening.patch` に同じ変更を足した。
- **XSLT の取得** (`files.rs`): `guard_user_content_with` は組みかけの答えだけを見て、要求の `Sec-Fetch-Dest` を見られない。`pages.rs` の公開ページだけが `xslt` を断っていて、ファイル・共有・WebDAV・アーカイブの取り出しは断っていなかった。要求の側を 1 か所で見るため、`middleware::refuse_xslt_fetch` を router 全体にかけた。`Sec-Fetch-Site: same-origin` かつ `Sec-Fetch-Dest: xslt` なら、ハンドラの前に 403 を返す。見出しを送らない古いブラウザは断らない。方針は「`guard_user_content_with` が拒む」だったが、そこには要求が無く、呼び手を 6 か所直すと足し忘れが起きるので、層に置いた。
- **接頭辞付きの根の章** (`utils/bookSanitize.ts`): `<h:html xmlns:h=...>` のように根に名前空間の接頭辞が付いた XHTML では、DOMPurify が「root node is forbidden」で例外を投げ、本の表示が壊れていた。HTML でも SVG でもない根も同じ。DOMPurify は何も変える前に断るので、その文書は捨てて HTML として直す (整形式でない章と同じ道)。

## 確かめ方

- `netronSinks.test.ts` に「sidebar title」2 件。直す前は 1 件が落ち、直して 12 件通る。
- `cargo test -p fs --lib xslt_fetch` (層の単体)・`an_unknown_route` (本物の router で 403 になること) が通る。
- `bookSanitize.test.ts` に 2 件。直す前は 2 件とも落ち、直して 34 件通る。tsc・eslint は 0 件。
- パッチは、元の版に戻してから当て直すと、作業ツリーの `view.js`・`browser.js`・`index.html` と `cmp` で一致する。

## 残ったこと

- 接頭辞付きの章は、HTML として直すので、接頭辞付きの要素の書式 (段落など) は失われ、本文は残る。
- clippy の全体は、`subtitle_translate.rs` の既存の指摘 1 件 (この変更の外) で止まる。
- dev のバックエンドの作り直しは、まとめて最後に行う (下の 47e の後)。
