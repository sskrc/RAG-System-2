# 監査の段 2: 「読めるなら許す」をやめた (2026-09-27)

方針: [project-audit-fixes-2026-09-26.md](../plan/done/project-audit-fixes-2026-09-26.md) の段 2。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) の PA-152・155・51・177・9・113・160・161・21・23・14・114 (直したので本文から消した)。

`check_visible` はゴースト可視 (子孫に見えるものがあるディレクトリも見える) を含む。それなのに、公開ページの発行・共有トークンの開示・
dead property の書き込み・名前の配信の判定に使われていた。この段では「見えること」で許していた操作に、それぞれ本来の権利を要求した。

## 入ったもの

| 項目 | 何を変えたか | どこ |
| --- | --- | --- |
| PA-152 | 公開ページの発行は `check_writable` (共有リンクの作成と同じ)。同じ slug の再発行は元の所有者か管理者だけ。配信は根・各段・index・一覧を発行者の `check_visible` で絞り、発行者が見えなくなったページは 404。`list_pages` は自分のページだけ | `api/pages.rs` |
| PA-155 | 共有の一覧は、token を作成者と管理者にだけ返す。他人の共有には取り消し用の不透明な `handle` を返し、`DELETE /shares/:id` は token か handle を受ける。ダッシュボードの一覧は自分の共有だけ | `api/shares.rs`、`common/util.rs` の `share_handle`、`ShareSection.tsx` |
| PA-51 | 解錠 Cookie の HMAC に保存中のパスワードのハッシュを混ぜた。パスワードを変えると古い Cookie は通らない | `common/util.rs` の `sign_access_token(token, binding)` |
| PA-177 | 公開共有の `/metadata` は名前・大きさ・mtime・uuid・MIME だけ。公開ギャラリーの `virtual_path` は共有内の相対パスにする | `api/shares.rs` |
| PA-9 | PROPPATCH に書き込み権を要求し、名前 255B・値 64KiB・1 資源 64 個までにした。同じ要素での xmlns の二重宣言を止めた | `api/webdav.rs` |
| PA-113 | PROPFIND は、保存値が整形式の XML 断片のときだけ生 XML で出し、それ以外はテキストとしてエスケープする | `api/webdav.rs` |
| PA-160 | ディスク使用量のツリーから、見えない子をノードごと落とす | `api/system.rs` |
| PA-161 | FS イベントの SSE を、閲覧者ごとの射影にした。作成・改名は子そのものが見えるときだけ。削除は親が見えるときに、名前と uuid を空にして流す | `api/system.rs` の `fs_event_for_viewer` |
| PA-21 | 写真 SSE の問い合わせに、クライアントが指定できない `scope_root` を足した。公開共有は閲覧者の `dir_prefixes` を捨て、範囲を AND で先に判定する | `api/photos/events.rs`、`api/photos/mod.rs`、`api/shares.rs` |
| PA-23 | 写真 SSE は、出す直前にパス・uuid を落とす (`redact_photo_event_for_client`)。範囲付きの購読者には、範囲内の移動だけを流す | `api/photos/events.rs`、`api/shares.rs` |
| PA-14 | OIDC 由来の管理者を「uid → 期限」の表 (`OidcAdminGrants`) にした。期限はその admin セッションが切れる時刻。ログアウトで取り消す。FUSE も同じ表を読む | `common/admin_grants.rs`、`api/mod.rs`、`api/auth.rs`、`vfs/def.rs` |
| PA-114 | 初回セットアップの defaults は秘密を返さず、「設定済みか」だけを返す。空欄の送信は既存の値を残す | `bootstrap/setup.rs`、`main.rs`、`configService.ts`、`UnifiedConfigForm.tsx` |

## 判断

- **公開ページの発行に要る権利は `check_writable` にした。** 方針では `can_manage` を新しく作るつもりだった。しかし共有リンクの作成が既に
  `Inode::can_write` を要求しており、「匿名に渡すものは書き込み権」で揃えれば足りた。配信の各段の検査は、共有の `share_scope` と同じく
  発行者の `check_visible` (ゴースト可視を含む) にした。穴は発行の入口で塞がるので、配信の側は「発行者に見えるものだけ」で共有と揃う。
- **他人の共有トークンは見せず、取り消しは handle で残した。** token を持つと作成者の権利で動けるので、書き込み権がある人にも渡さない。
  一方でファイルの所有者や書き込み権のある人が、他人の作った共有を取り消せる挙動は残したかった。handle は token の HMAC (解錠 Cookie とは別の文脈) で、
  削除のときに `list_all_shares` から探す。
- **FS イベントの削除は名前を消して流す。** 削除された子はもう無いので、見えていたかを確かめられない。フロントは `parent_ino` で再取得するだけで、
  名前を使っていないので、名前と uuid を空にした。そのため `check_visible_direct` は作らなかった。
- **写真 SSE のログイン済みの購読者には、削除・移動を id だけで届ける。** 方針では「移動先の親が見えるときだけ」にするつもりだった。
  しかしパスを落とせば漏れるのは番号だけになり、利用者は自分の一覧を正しく更新できる方がよい。公開共有 (範囲付き) の購読者は範囲内だけに絞った。
- **PA-14 のフロントチャネルログアウトは対象外。** IdP の iframe からの要求には SameSite=Lax の Cookie が付かないので、誰のログアウトか分からない。
  付与はセッションの期限で切れるので、最長でも admin セッションの寿命 (既定 1 時間) で外れる。

## 監査に無かった不具合

WebDAV の `serialize_xml_node` は、子を持つ要素の開始タグを `>` で閉じていなかった。`<x:tag><x:inner>v</x:inner></x:tag>` のような値は
`<ns:tag xmlns:ns="…"<ns:inner …` と壊れて保存され、その資源を含む PROPFIND の応答も壊していた。最初の子の前に `>` を出すようにした。
PA-9 の xmlns の二重宣言のテストを書いていて見つけた。

## 確認

- 単体テスト 19 本を足した: 公開ページ 4、共有 3 (token の非開示・handle での取り消し・パスワード変更後の Cookie)、公開の開示 2、WebDAV 3、
  FS イベントとディスク使用量 2、写真 SSE 3、`OidcAdminGrants` 2。`cargo test --lib` は 495 件通過。
- フロントは `tsc -p tsconfig.app.json --noEmit` が通過。
- rag-system-dev に release ビルドを入れて rag-backend を再起動し、応答することを確かめた。
- 実画面での確認はしていない (共有の dev では共有・公開ページを作らない)。共有の一覧で「他のユーザーのリンク」と表示される行は、他人の共有がある環境で見る必要がある。
