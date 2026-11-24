# WebDAV の Basic のサインインの名前の食い違い (42d)

方針: [security-leftovers-fixes-2026-10-30.md](../plan/done/security-leftovers-fixes-2026-10-30.md) の 42d。
調査: [security-leftovers-remaining-2026-10-31.md](../research/done/security-leftovers-remaining-2026-10-31.md) の 42。
前提の直し: [security-review-fixes-2026-10-12.md](security-review-fixes-2026-10-12.md) の SE-12・SE-13。

## 読んだこと

`api/webdav_login.rs` の `authenticate_with_ldap_via` は、次の順で決める。

1. 名前を `trim` し、`@`・バックスラッシュ・制御文字を含むものは断る。
2. `cn=<名前>,ou=users,<ベース>` に bind する。
3. NSS が同じ文字列のアカウントを返したら、その pw_name が名前とバイト単位で同じで、uid が bind した項目の `uidNumber` と同じときだけ通す (SE-12・SE-13)。NSS が知らない名前は、bind した項目の `uidNumber` を採る。

食い違いのうち、uid の食い違い (NSS の答えと bind した項目) は SE-13 が断っていて、残りの穴は 1 つだった。

- LDAP の bind は DN の値を、サーバーの照合規則で比べる (大文字小文字・空白・Unicode の形をサーバーが畳みうる)。NSS (sssd) は設定どおりに比べる (本リポジトリの設定は `use_fully_qualified_names = False`、`re_expression = ^(?P<name>.+)$`、`case_sensitive` は既定)。
- 入力が `Victim` で項目が `cn=victim` のとき、bind は通る。NSS が `Victim` を知らなければ (大文字小文字を区別する既定)、「NSS が知らない名前」の枝に入り、bind した項目の `uidNumber` で通った。uid の食い違いは無いが、入力した名前と項目の名前が違うまま通る。
  この形を許すと、同じアカウントの別の綴りが、名前ごとの失敗の数え方 (`webdav_attempt_keys` は `trim` と小文字化だけ) の外に出る余地と、名前を前提にするどの段 (監査の行・将来の名前ベースの判定) でも、名前の食い違いを呼ぶ。
- 失敗の数え方の抜けは、下の直しで塞がる。別の綴りでの bind は、パスワードが合っていても合っていなくても同じ拒否になり、推測する側は成功を見分けられない。

## 変えたこと

- bind した項目を `uidNumber` と `cn` の両方で読み (`bound_uid`)、`cn` が入力した名前と**一字一句同じ**ときだけ、その uid を採る (`cn_is`)。`cn` を返さない項目も採らない。
  どれも `Rejected` で、数える失敗になる。NSS の答えがある枝もない枝も、同じ関門を通る。
- 利用者から見える変わり方: 大文字小文字などが項目の名前と違う綴りでは、WebDAV に入れなくなる。項目どおりの名前で入れる。`docs/sharing.md` に書いた。
- `common/directory_accounts.rs` の `directory_uid_for_name` (OIDC) は変えていない。名前は IdP が返した綴りそのもので、`pw_name` との一致はバイト単位で見ている (SE-12)。

## 確かめたこと

- `cargo test -p fs --lib webdav_login`: 15 件が通る。新しい `a_bind_under_another_spelling_of_the_name_is_refused` は、`cn=victim` の項目に `Victim` で bind したもの (NSS が答える・答えない両方)、合成形と分解形が違う Unicode の名前、`cn` を返さない項目を断り、同じ綴りは通す。直す前の枝は、この 3 つを通す。
  試験の偽の LDAP サーバーは、bind の DN から名前を読み、`cn` を返すようにした (`Cn::Echo`・`Is`・`Missing`)。既存の 14 件はそのまま通る。
- 実機 (Authentik の LDAP アウトポスト・sssd) での確認はしていない。

## 次のセットアップで確かめること

- 本番の Authentik の LDAP アウトポストが、利用者の項目の base 検索で `cn` を返すこと (sssd が `ldap_user_name = cn` で同じ項目を引くので返すはずだが、この確認はしていない)。返さないと、WebDAV のサインインが全部断られる。WebDAV の Basic で正しい名前とパスワードを送って通ること、`ALICE` のように綴りを変えると 401 になることを確かめる。

## 残したこと

- 名前を畳む側の規則 (Authentik と sssd) はソースの外にあり、読んでいない。

- rag-system-dev の release を HEAD (6ce3e275) の clean-src から作り直し、`rag-backend` と `rag-index-worker` が起動することを確認した (サーバーの変更を含む 42a・42d の反映)。
