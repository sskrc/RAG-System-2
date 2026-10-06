# 監査 段 19: モバイルアプリ (2026-09-30)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/done/project-audit-fixes-remaining-2026-09-28.md) の段 19。
調査: [project-audit-2026-09-25.md](../research/done/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## PA-157 (high)・PA-173 (medium)・PA-174 (medium): 同期済みの記録が「名前が 409 だった」「端末の asset id」だけで、送っていない写真を自動削除できた

- PA-157: サーバーの 409 (同じ親に同じ名前がある) を受けると、中身を比べずに `(既存)` と記録して同期済みにしていた。同じ月の同じ名前 (2 台の iPhone の IMG_4210、Android の `image.jpg`) の 2 枚目は一度も送られず、自動削除の候補 (`store.contains(asset.id)` だけで決まる) になった。sync_state.json は非アトミックな `writeAsString` で書いていた。
- PA-173: 接続先を変えても (DB を作り直しても)、前のサーバーでの同期先 inode 番号と同期の記録をそのまま使った。新しいサーバーでは同じ番号が別のフォルダを指す。
- PA-174: 記録の鍵が asset id だけだった。Android の MediaStore の id は端末ごとの小さい連番で、sync_state.json は自動バックアップで新しい端末に戻るので、戻った記録が別の写真を同期済みとみなした。

| 何を変えたか | どこ |
| --- | --- |
| 記録を `SyncRecord` (サーバーの識別子・サーバーの inode・サーバーでの大きさ・端末での大きさ・作成日時・パス) にした。書くのは、アップロードの応答の inode の大きさが送った大きさと合ったときと、同じ名前・同じ大きさのファイルが月のフォルダに既にあったときだけ。形式は version 2 で、前の形式は読まずに捨てる (次の同期で全部をサーバーと照らし直す) | `lib/services/sync_store.dart`、`lib/services/sync_engine.dart` |
| 記録の照合は (asset id・大きさ・作成日時) とサーバーの識別子。大きさは `AssetEntity.fileSize` (コピーを作らない) で、作成日時まで合う記録のあるアセットにだけ、ページごとにまとめて聞く。同期の skip も自動削除の候補も同じ `syncedAssetIds` を使う | `lib/services/sync_engine.dart`、`lib/services/cleanup_service.dart` |
| 送る前に月のフォルダの一覧 (1 回の実行で 1 フォルダ 1 回、ページを最後まで読む) で同じ名前を探す。同じ大きさなら送らずに記録し、違えば `名前 (1).拡張子`、`(2)` … の空いている名前で送る (順番が決まっているので、次の実行も同じ名前に着く)。それでも 409 なら一覧を読み直して選び直す | `lib/services/remote_folder.dart`、`lib/services/sync_engine.dart`、`lib/services/api_client.dart` (`listChildren` のページ送り) |
| 記録の保存は `sync_state.json.tmp` に書いて (flush) から rename。書けなかった変更は次の保存に残る | `lib/services/sync_store.dart` |
| サーバーの識別子 `ServerIdentity` = uid とVFS のルートの作成日時。サーバーにインスタンスの id が無いので、既に返しているものから作った。ルートは DB と一緒に 1 回だけ作られるので、再起動やアドレスの違い (LAN と VPN) では変わらず、DB を作り直すと変わる | `lib/models/server_identity.dart`、`lib/services/api_client.dart` |
| 同期先は、選んだサーバーの識別子 (`destinationServer`) と一緒に保存する。起動・接続・ログインのたびに照らし、違えば (識別子の無い前の設定も) 同期先を未設定に戻す。同期の実行 (バックグラウンドも) の最初にも照らし、違えば送らずに止める (フォアグラウンドはそこで同期先を未設定に戻す) | `lib/state/app_state.dart`、`lib/services/sync_engine.dart`、`lib/services/sync_service.dart` |
| 自動削除は、削除の直前に、記録の inode がサーバーで同じ大きさのファイルとしてあることを確かめる (8 件ずつ)。404 と大きさ違いは候補から外し、サーバーに届かなければ何も消さない | `lib/services/cleanup_service.dart` |
| Android はアプリのデータを自動バックアップにも端末間の移行にも載せない (`allowBackup="false"` と `dataExtractionRules`)。setup.sh がマニフェストに足し、規則のファイルを書く | `setup.sh`、`android/app/src/main/AndroidManifest.xml`、`android/app/src/main/res/xml/data_extraction_rules.xml` |
| 手動アップロードの画面のバッジは、記録のサーバーと作成日時で出す (アップロード自体は大きさまで比べる)。同期履歴のリセットの説明を新しい動きに合わせた | `lib/screens/manual_upload_screen.dart`、`lib/screens/settings_screen.dart` |
| ルートの .gitignore の `test/` でアプリの単体テストが git に入らなかったので、アプリの .gitignore で戻した | `.gitignore` (アプリ) |

iOS の sync_state.json は iCloud のバックアップから外していない (ファイルに除外の属性を付けるにはネイティブのコードが要り、rename で置き換えると属性は消える)。戻った記録は、作成日時と大きさの照合と、削除の前のサーバーの確認で、別の写真には当たらない。

### 確認

- `flutter analyze` 0 件。`flutter test` 36 件 (足したもの: 記録の形式の読み書きと v1 の破棄・壊れた記録の無視 / (asset id・大きさ・作成日時) とサーバーの識別子での照合・サーバーごとの最新の日時 / tmp と rename の保存・rename の前に切れた書き込みで前の記録が残る・書けなかった変更が次に書かれる / 名前の選び方 (同じ大きさは既存・違えば `(1)`・次の実行も同じ名前) / フォルダの一覧のキャッシュ (1 回だけ読む・無いフォルダは空・読み直し・失敗は残さない) / 識別子の読み方 / 同期先の紐づけ (同じサーバーは残す・違うサーバーと識別子の無い前の設定は戻す・新しい同期先は識別子と一緒に保存) / `listChildren` のページ送り)。
- dev のバックエンドに GET だけで確かめた: `user/info` の uid と `metadata/1` の `crtime` から識別子が作れる (`uid=1000;root=1789951097362`)、`metadata/1/children` のページの見出し (`X-Has-More`・`X-Next-Offset`) が Caddy を通って届き、アプリの `listChildren` がルートの 73 件を読む。
- debug の APK をビルドし、マニフェストと規則のファイルが通ることを確かめた。
- 実機 (Android / iOS) での同期と自動削除は確かめていない (この環境に端末が無い)。

## PA-158 (high)・PA-171 (medium): ギャラリーの WebView から、セッション Cookie が外部のホストと Web UI のスクリプトに渡った

- PA-158: ギャラリーのタブは WebView のダウンロード要求を横取りし、URL を比べずに Dio で取り直していた。ApiClient のインターセプタはどの宛先にも `Cookie: rag_session=...` を付けたので、Web UI の中の外部リンク (共有文書・チャットの引用) が PDF などのダウンロードになると、セッションが外部のホストに平文で送られた。
- PA-171: WebView に入れ直す rag_session に HttpOnly・Secure・SameSite が無く、サーバーが HttpOnly で出した Cookie を属性の無い Cookie で上書きしていた。Web UI の上のスクリプトから読めた。

| 何を変えたか | どこ |
| --- | --- |
| `sameOrigin(a, b)` (scheme・host・port、既定のポートは省略と同じ) | `lib/services/origin.dart` |
| インターセプタは、宛先がサーバーと同じ origin のときだけ Cookie を付ける (`cookieFor`)。`downloadToDirectory` はサーバーの外の URL を受け付けない。使われていなかった `imageHeaders` (Cookie を宛先を見ずに渡す) は消した | `lib/services/api_client.dart` |
| WebView のダウンロードは origin を比べ、外部の http(s) はシステムのブラウザに渡す (Cookie は付かない)。blob: などはアプリでは保存しないと伝える | `lib/screens/server_web_screen.dart` |
| 入れ直す rag_session に、サーバーが付けるのと同じ `HttpOnly`・`SameSite=Lax` を付け、`Secure` はサーバーが https のときに付ける (http のサーバーに Secure を付けると WebView が送らない) | 同上 |

### 確認

- `flutter analyze` 0 件。`flutter test` 42 件 (足したもの 6 件: origin の比べ方 (ポート・scheme・似たホスト・既定のポート・host の無い URL) / Cookie はサーバーの origin にだけ付く / API の要求には付く (偽のアダプタで見る) / 外部のダウンロードは要求を出す前に断る)。
- 実機の WebView (外部のリンクのダウンロードがブラウザに渡ること、Cookie の属性) は確かめていない (この環境に端末が無い)。Android の実装 (flutter_inappwebview_android 1.1.3 の `MyCookieManager.setCookie`) が `; HttpOnly`・`; SameSite=Lax` を Cookie の文字列に足すことはソースで確かめた。

## PA-183 (low): セッション Cookie を SharedPreferences に平文で置き、Android の自動バックアップにも載せていた

| 何を変えたか | どこ |
| --- | --- |
| セッションは `SessionStore` (flutter_secure_storage 10.3.4: iOS は Keychain の `first_unlock_this_device` (ロック中のバックグラウンド同期でも読め、ほかの端末へは移らない)、Android は Keystore の鍵で暗号化) に置く。前の版が SharedPreferences に残したものは、最初に読んだときに移して消す。読めないとき (鍵が無いなど) はログアウトと同じ | `lib/services/session_store.dart`、`lib/state/app_state.dart`、`lib/services/sync_engine.dart` (バックグラウンドの同期も同じところから読む)、`pubspec.yaml`・`pubspec.lock` |
| Android の自動バックアップからは、PA-174 でアプリのデータを全部外してある (`allowBackup="false"`・`dataExtractionRules`)。flutter_secure_storage は鍵が Keystore に残るので、戻したものは読めない (README が外すよう求めている)。setup.sh のコメントに足した | `setup.sh` |

### 確認

- `flutter analyze` 0 件。`flutter test` 45 件 (足したもの 3 件: セッションは secure storage に置かれ prefs には無い / 前の版の prefs のセッションが移って prefs から消える / null を書くとどちらからも消える。flutter_secure_storage の `setMockInitialValues` で見る)。
- debug の APK をビルドし、プラグインを入れてもビルドが通ることを確かめた。
- 実機での Keychain・Keystore への保存 (と、ロック中のバックグラウンドの同期で読めること) は確かめていない (この環境に端末が無い)。

## PA-172 (medium)・PA-184 (low): iOS で originFile のコピーが消えずに溜まり、空き容量モードの自動削除が同期のたびに次の写真を消した

- PA-172: iOS には元のファイルを直接読む API が無く、photo_manager の `originFile` は呼ぶたびにアセットのコピーをアプリのコンテナに書く。同期はそれを一度も消さなかったので、同期した量だけアプリの tmp が膨らんだ。自動削除の空き容量モードも、大きさを測るためだけに `originFile` を呼んでいた。
- PA-184: iOS で削除した写真は「最近削除した項目」に 30 日 (最大 40 日) 残り、空き容量が戻らない。空き容量モードは測った空きだけを見るので、同期のたびに同じ不足を見つけ、次の古い写真を消し続けた。

| 何を変えたか | どこ |
| --- | --- |
| アップロード (または既存の確認) が済んだら、iOS では `originFile` のコピーを消す (Android では写真そのものなので消さない) | `lib/services/sync_engine.dart` (`releaseOriginFile`) |
| 空き容量モードの大きさは、記録の `localSize` (`AssetEntity.fileSize`、コピーを作らない) で数える | `lib/services/cleanup_service.dart` |
| iOS では、アプリが消した大きさを日時と一緒に覚え (`RecentlyDeletedLedger`、prefs)、40 日以内の分を空いたものとして数える。利用者が先に「最近削除した項目」を空にすると二重に数え、消す量が減る (安全な側)。設定画面の説明にも書いた | `lib/services/cleanup_service.dart`、`lib/screens/cleanup_settings_screen.dart` |

### 確認

- `flutter analyze` 0 件。`flutter test` 51 件 (足したもの 6 件: iOS ではコピーを消し、2 回目も失敗しない / Android では消さない / 40 日以内に消した分だけが残っている扱い / 古い記録は足すときに落ちる / prefs の形の読み書きと壊れた行の無視 / 残っている分で不足が減り、前の回に消した分が残っていれば次は消さない)。
- 実機の iOS でのコピーの削除と「最近削除した項目」の数え方は確かめていない (この環境に端末が無い)。コピーがアプリのコンテナに書かれること・消してよいことは photo_manager 3.11.0 の README (Cache mechanism) とネイティブのソースで確かめた。

## PA-182 (low): 書き込み権限の 403 をセッション切れとして扱い、ログイン画面へ戻していた

`isAuthError` が 401 と 403 の両方だった。同期先に書き込めないと、8 MB を超える分割アップロードは `upload/init` の 403 でログイン画面へ戻り、同期のたびに繰り返した。8 MB 以下は、途中のフォルダを作る `resolve_upload_parent` が書き込み不可を 500 で返し、失敗に数えられるだけだった。

| 何を変えたか | どこ |
| --- | --- |
| `isAuthError` は 401 だけ。403 は `isForbidden` | `lib/services/api_client.dart` |
| 同期は 403 で止め (`SyncAbortReason.forbidden`)、「同期先フォルダに書き込む権限がありません」と出す。ログイン画面へは戻さない。バックグラウンドの同期は再試行しない (認証切れ・同期先の不一致と同じ) | `lib/services/sync_engine.dart`、`lib/services/background_sync.dart` |
| バックエンド: アップロードの途中のフォルダ作り (`resolve_upload_parent` / `create_dir_if_not_exists`) は失敗を状態付きで返す。書き込み不可は 403、親が無いのは 404、名前が不正なのは 400、ファイルがあってフォルダを作れないのは 409 (これまではどれも 500)。親の確かめ方は `load_writable_parent` に寄せた。ふつうのアップロード・分割アップロードの finish・フォルダのアップロード (`upload/dirs`) の 3 か所が同じ状態を返す | `apps/backend-rs/src/api/upload.rs` |

### 確認

- `flutter analyze` 0 件。`flutter test` 52 件 (足したもの 1 件: 401 だけがログインに戻す・403 は `isForbidden`)。
- `cargo test --lib` 716 件のうち 715 件が通った (足したもの 1 件: uid 0 のルートの下に別の uid が年/月を作ろうとすると 403 で、フォルダはできない / 親が無いと 404 / `..` は 400 / ファイルの名前の下は 409 / 書ける uid ならフォルダができる)。落ちた 1 件 (`only_backend_rs_touches_the_full_internal_token`) は索引ワーカーの mod.rs の検査で、この変更の外 (9d0767a の後から落ちている)。`cargo clippy --lib --tests` 0 件。
- 実機での同期の止まり方と、dev のバックエンドでの 403 は確かめていない (共有の dev にはアップロードできない)。
