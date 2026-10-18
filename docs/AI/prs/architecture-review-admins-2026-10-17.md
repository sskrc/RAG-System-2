# 管理者の判定を AdminResolver の 1 つにし、書き換わる static の数を基準線にした (段 H9、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 H9 (AR-7)。前の段: `architecture-review-supervisor-2026-10-17.md`。

管理者の判定は 3 系統だった。OIDC の付与 (`OidcAdminGrants`) は `Arc`、NSS のグループの判定 (`admin_groups::RESOLVER`) と認証の切り替え (`no_auth::AUTH_DISABLED`) は static だった。認証の切り替えは、API の認証のミドルウェアが要求のたびに設定の表から static へ書き戻していた。そのため、設定で認証を変えても、次の HTTP の要求が来るまでマウント (FUSE・SMB) には届かなかった (設定の保存も書いていたが、ミドルウェアと二重だった)。試験では、要求ごとの書き戻しが並ぶ試験の切り替えを壊すので、切り替えをスレッドごとに持つ `cfg(test)` の差し替えが本番のコードに埋まっていた。

## 変えたこと

- `AdminResolver` が 3 つを持つ: OIDC の付与、NSS のグループ (`GroupAdminResolver`、static をやめた)、認証の切り替え (`AuthSwitch`)。API・マウント・ファイルの操作が同じ 1 つに聞く (`AppContext::admins`)。`AdminResolver::from_env` で作る。
- `common::no_auth` の切り替えは `AuthSwitch` (オンかオフか、オンに戻った回数) になった。
  - 起動 (`app::build`) と設定の保存 (`update_config`) だけが書く。ミドルウェアは読むだけで、設定の表を要求ごとに読まない。
  - 認証なしで開いた接続の束縛 (`NoAuthBinding`) は `AuthSwitch::binding`・`holds` で作って確かめる。チャットのターン・共同編集のソケット・ログとタスクの流れが、同じ切り替えに結ばれる (SE-30)。
  - スレッドごとの差し替え (`cfg(test)` の `flag` モジュール) は消えた。試験の状態はそれぞれ自分の切り替えを持つ。
- ディレクトリ (`Directory`) は、管理者のグループ (ディレクトリが答えるかを聞く) と認証の切り替え (オフなら何も聞かない) を `AdminResolver` から受ける。
- 試験の基準線: `lib.rs` の `mutable_statics_do_not_grow` が、本番のコードの書き換わる static (ロック・アトミック・セル・送り口) を数え、48 を超えると落ちる。減ったら基準線を下げる (数がずれても落ちる)。残りを持ち主の状態へ移すのは段 H9b。

## 確かめたこと

- 全体の試験 (Rust 1519 件)・clippy が通った。
  - 認証の切り替えの試験は、その試験の状態の切り替えを使う形にした (認証なしの操作者、束縛がオンになった後で切れる、オフのまま再び開かれた期間)。
  - 「設定の保存が切り替えを書いて流れに知らせる」ことを見る試験は、`update_config` の新しい書き方を読む。
