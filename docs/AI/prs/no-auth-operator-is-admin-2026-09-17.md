# 無認証モードの 1 ユーザーを運用者 (管理者) として扱う (2026-09-17)

調査: [no-auth-mode-writes-2026-09-17.md](../research/done/no-auth-mode-writes-2026-09-17.md)

`FS_AUTH_ENABLED = false` では管理者が 1 人も生えず、root ディレクトリ (uid 0 所有) に
書けないためアップロードも設定画面も 403 になっていた。ミドルウェアが全リクエストを
名乗らせている UID は定義上その環境の**唯一の運用者**なので、管理者として扱うようにした。

## 変えたもの

| ファイル | 内容 |
| --- | --- |
| `common/no_auth.rs` (新規) | モードの単一の窓口。`uid()` (旧 `api/mod.rs` の `no_auth_uid`)、`set_auth_disabled()`、`is_operator()`。単体テスト 2 本 |
| `common/mod.rs` | `pub mod no_auth;` |
| `api/mod.rs` | `ApiState::is_admin_uid` に `no_auth::is_operator` を追加。ミドルウェアで毎リクエスト `set_auth_disabled(!auth_enabled)`。無認証分岐で `X-User-Is-Admin` を自分で決め、`X-Role` を落とす。警告文に「管理者権限で」を明記 |
| `vfs/def.rs` | `is_admin_uid` に同じ判定を追加。`is_visible` / `check_acl` の非セッション側フォールバックを `self.is_admin_uid()` に寄せて 3 箇所の管理者判定を一致させた |
| `api/config.rs` | `PATCH /config` で `auth_enabled` を保存した直後にフラグを更新 (audit_level と同じ理由: FUSE が remount 無しで見る) |
| `main.rs` | マウント前にフラグを種付け |
| `async-setup.sh` / `docs/settings-reference.toml` | `FS_NO_AUTH_UID` の説明を「唯一の運用者になるため管理者として扱われる」に |
| `rag-dev.toml` (git 管理外) | 注意 2 としてその意味を明記し、公開バインド時の注意を「誰でも**管理者として**入れる」に強めた。手元だけなので、同じ注意は上の設定リファレンス側にも載せてある |

## 判断の理由

**なぜ「管理者にする」なのか。** 代案は root の ACL に `Write` を足すか、起動時に
UID 用のホームディレクトリを作ること。どちらも書き込みは通るが、`is_admin_uid` の
ゲート 33 箇所 (設定画面・ログ・タスク管理) は 403 のままで、モードの半分しか直らない。
権限モデルが「管理者がどこかに居る」前提なので、居ないことを埋めるのが筋。

**なぜ startup 一発読みにしないのか。** `auth_enabled` は `PATCH /config` で実行時に
切り替わる。そのためフラグは (1) `main` が種付け (マウントが最初のリクエストより先に
立つ)、(2) ミドルウェアが毎リクエスト更新、(3) `PATCH` が保存直後に更新 の 3 点で
同期する。ミドルウェアの config 読み取り失敗は従来どおり「認証あり」に倒れるので、
フラグも同時に降りる (fail closed の向きは変えていない)。

**`FS_NO_AUTH_UID = 0` は従来どおり不許可** (既定 1000 に落ちる)。uid 0 は無条件で
管理者なので、0 を許すとモードが有効かどうかの区別が消える。

**認証ありの環境には影響しない。** `is_operator()` は `auth_disabled` が立っていない限り
常に false なので、環境変数に `FS_NO_AUTH_UID` が残っていても何も与えない。単体テスト
`operator_only_while_auth_is_disabled` がこの向きを固定している。

## 検証 (rag-system-dev, リリースビルド + サービス再起動後)

無認証のまま素の API を叩いた結果。カッコ内は修正前。

| 操作 | 結果 |
| --- | --- |
| `GET /api/fs/user/info` | `{"is_admin":true,"uid":1000}` (false) |
| `POST /api/fs/fs/upload` (Caddy 経由) | **201** `owner_uid: 1000` (403) |
| `POST /api/v1/internal/fs/directories` | **201** `owner_uid: 1000` (403) |
| `POST /api/v1/internal/fs/upload/init` | 200 (未検証) |
| `GET /api/fs/config` | **200** (403) |
| `DELETE /api/v1/internal/fs/files/:ino` | 200 (未検証) |
| `/mnt/rag` への書き込み (uid 1000) | OK (元から OK) |

`cargo test --lib` **294 パス / 0 失敗**。検証で作ったファイルとディレクトリ、
チャンクアップロードの temp は全部削除して root を空に戻した。
