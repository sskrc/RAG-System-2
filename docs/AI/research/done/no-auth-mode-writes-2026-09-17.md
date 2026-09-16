# 無認証モードで書き込みができない (2026-09-17)

`FS_AUTH_ENABLED = false` の dev コンテナで「アップロードなどができない」件の調査記録。
**事実のみ**。直した内容は [no-auth-operator-is-admin-2026-09-17.md](../../prs/no-auth-operator-is-admin-2026-09-17.md)。

## 結論

無認証モードには**管理者が 1 人もいない**。権限モデルは「どこかに管理者がいる」前提で
組まれているので、書き込み系と設定系が全部 403 になる。UID の設定ミスではなく、
**モードそのものが成立していなかった**。

## 1. 再現 (rag-system-dev, 2026-09-17 実測)

コンテナ内から素の API を叩いた結果。無認証なので資格情報は付けていない。

| 操作 | 結果 |
| --- | --- |
| `GET /api/v1/internal/user/info` | `{"is_admin":false,"uid":1000,"username":"ubuntu"}` |
| `POST /api/v1/internal/fs/upload` (`parent_id=1`) | **403** `Write access denied` |
| `GET /api/v1/internal/config` | **403** |
| `GET /api/v1/internal/system/services` | 200 (管理者ゲートが無い経路) |

同じアップロードを `X-Internal-Token` + `X-User-ID: 0` で送ると **201**。
つまり**壊れているのは認可だけ**で、アップロード経路自体は動いている。

## 2. なぜそうなるか

三つが噛み合っている。

**(a) root ディレクトリは uid 0 のもの。** `metadata_store_sqlite.rs` が初回起動時に作る
inode 1 は `owner_uid: 0` / `mode: 0o755` で、ACL は `*` に `Read` と `Execute` だけ。
`Write` は誰にも無い。一方 dev の inode ツリーは root 1 個だけ (`/api/v1/internal/files`
が `[".", ...]` の 1 件しか返さない)。**書ける場所が 1 つも無い状態**から始まる。

**(b) 管理者は「ログイン」からしか生えない。** `main.rs` の
`let admin_uids = HashSet::new();` にコメントで
`Static FS_ADMIN_USERS / admin_uids are intentionally disabled.` とあり、
`ApiState::is_admin_uid` が見るのは

1. `uid == 0`
2. 空の静的集合
3. `oidc_admin_uids` — `api/auth.rs:716` の OIDC コールバックでしか書かれない
4. `admin_groups::resolver()` — NSS 経由の Authentik グループ

無認証モードには**ログインが無い** (3 が永久に空) し、UID 1000 は
`ubuntu` なので Authentik グループにも属していない (4 も false)。
バックエンドには**管理者が現れる経路が無い**。

**(c) 最初の管理者がツリーを作る設計。** `bootstrap/setup.rs` は inode を 1 つも作らない
(`create_dir` / `mkdir` / `Acl` の参照が 0 件)。認証ありの運用では
RAG-Admin グループの初回ログイン者が (a) の root に書いてトップ階層と ACL を作る。
無認証モードはその 1 人が居ないまま (a) の状態で止まる。

## 3. 波及範囲

`is_admin_uid` のゲートは 33 箇所。無認証モードで落ちるのは書き込みだけではない。

- `api/config.rs:175` / `:320` … 設定画面の `GET` / `PATCH` (= UI から何も変えられない)
- `api/mod.rs:894` … ブランディング favicon のアップロード
- `api/logs.rs:32` … ログストリーム
- `api/tasks.rs:568` … タスクキューの管理操作

`check_writable` / `check_visible` (`api/util.rs:191`, `:225`) は
`is_admin_uid` を最初に見るので、**root 直下の書き込みは全部ここで止まる**。

## 4. 無関係だったもの

念のため潰した線。

- **`X-User-ID` の注入は効いている。** ミドルウェアの無認証分岐は
  `FS_NO_AUTH_UID` (既定 1000) を毎リクエストに入れており、`user/info` が
  `uid: 1000` を返しているのでここは正常。
- **UID が存在しないわけでもない。** コンテナの 1000 は `ubuntu` で解決でき、
  `resolve_user_default_gid` も 1000 を返す。
- **リバースプロキシは無罪。** Caddy は `/api/fs*` を
  `/api/v1/internal` に書き換えて素通しし、`X-User-ID` / `X-User-Is-Admin` /
  `X-Internal-Token` を落としている。`:3000` を直接叩いても同じ 403 が出る。
- **FUSE も無罪。** `/mnt/rag` への書き込みはカーネル由来の uid で通っていた。
