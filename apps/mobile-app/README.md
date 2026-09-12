# RAG Photo Sync (mobile-app)

RAG-System サーバーへ端末の写真/動画を同期する Flutter 製モバイルアプリ (Android / iOS)。

## 機能

- **写真の差分同期** — フォトライブラリの写真 (任意で動画も) をサーバーの VFS にアップロード
  - 保存先: `<同期先フォルダ>/<年>/<月>/<ファイル名>` (中間ディレクトリはサーバーが自動作成)。同期先フォルダは VFS を辿って選ぶ他、その場で新規フォルダ作成も可能 (書き込み権限がない場所では作成不可)
  - 撮影日時の**古いものから順に**アップロードする
  - 8MB 超はチャンクアップロード (`/upload/init` → `/upload/chunk` → `/upload/finish`)、以下は multipart 一括
  - 端末内の同期履歴 + サーバーの同名ファイル判定 (HTTP 409) で二重アップロードを回避 (冪等)
  - 同期タブに**最終同期日時**と**同期済みの中で一番新しい撮影日時**を表示
  - **端末側フォルダの選択** — 同期対象を端末のアルバム/ディレクトリ単位で複数選択可能 (未選択なら全写真)
  - Wi-Fi 接続時のみ同期するオプション + **SSID 許可リスト** (特定の Wi-Fi のみで同期。SSID 取得のため位置情報権限が必要)
- **選択アップロード** — 同期モードとは別に、同期タブの「写真を選んでアップロード」から端末の写真をグリッドで複数選択して手動アップロードできる
  - アップロード済み (同期履歴にある) 写真はチェックマーク付き + 減光表示され、次回以降どれを上げたか一目で分かる (タップしても選択されず「アップロード済み」と表示)
  - アップロードに成功したものは同期履歴 (SyncStore) に記録されるため、差分同期でも二重アップロードされない
- **自動同期** — 設定の「Wi-Fi 接続時に自動同期」で ON/OFF、間隔は秒単位で自分で設定可能 (デフォルト300秒)
  - アプリを開いている間はその間隔どおりに実行 (Timer.periodic、アプリがバックグラウンドに回ったら停止)
  - アプリを閉じていても Android では workmanager の周期タスクが Wi-Fi (非従量ネットワーク) 接続時に代わりに実行する。ただし OS 制約で周期タスクは 15 分未満にできないため、設定した間隔が 15 分未満でもバックグラウンドでは 15 分間隔になる
  - **iOS でもバックグラウンド実行に対応** — BGTaskScheduler (BGAppRefreshTask) 経由で、アプリを閉じていても同期が実行される。ただし実行タイミングは **OS が決める** (充電中・Wi-Fi 接続時など端末の使用状況を OS が学習して判断) ため、間隔の指定はできず、指定間隔での実行も保証されない。タスク識別子 `rag-photo-auto-sync` の Info.plist 登録と AppDelegate での登録は setup.sh が行う
  - SSID 許可リスト使用時はバックグラウンドで SSID が取れず失敗することがある (位置情報「常に許可」が必要な場合あり)
- **同期中の通知** — 同期の進捗 (処理件数/現在処理中のファイル名) と完了結果 (アップロード/スキップ/失敗件数) をシステム通知として表示 (flutter_local_notifications)。初回表示時に通知の許可を求める
- **端末の空き容量管理** — 同期済み写真を端末から自動削除 (デフォルト: 削除しない)
  - 破壊的な機能のため設定タブ直下には置かず、**設定 → 上級者向け → 「端末の空き容量管理 (自動削除)」の専用画面**に隔離。無効 → 有効へ切り替えるときは警告ダイアログで明示的な確認を取る
  - 期間モード: N 日より古い同期済み写真を削除
  - 空き容量モード: 空き容量が N GB を下回ったら古い同期済み写真から順に削除 (disk_space_2 で空き容量取得)
  - **SyncStore に同期記録がある写真のみ対象** — 未同期・同期失敗のものは削除されない。削除は OS の確認ダイアログを伴うフォアグラウンド処理 (手動の「今すぐ整理」または同期完了後に自動実行)
- **ギャラリータブ** — Web フロントエンドの写真ビュー (/photos) を埋め込み表示 (セッション Cookie を WebView に注入して認証を共有)。一覧性のためこのタブ表示中はヘッダーを出さない (下部フッターは他タブ同様常に表示。戻る操作は端末の戻るボタンで WebView 内履歴 → 同期タブの順に遡る)
- UI は Web フロントと同じダーク配色 (背景 #05060A / アクセント #818CF8・#C084FC)

> 写真インデックスへの登録操作は不要。サーバー側で写真インデックスが有効なら、
> オブジェクトストレージ上の全メディアが常に自動でインデックスされる
> (photo root 概念は廃止済み。ギャラリーに表示するかどうかはユーザーごとの
> index-settings で切り替える)。

## セットアップ

Flutter SDK と python3 が必要。プラットフォームディレクトリ (`android/`, `ios/`) はリポジトリに含めず、スクリプトで生成する:

```bash
cd apps/mobile-app
./setup.sh    # flutter create + 権限/ネットワーク設定のパッチ + pub get
flutter run   # 実機またはエミュレータで起動
```

`setup.sh` が行うこと:

1. `flutter create --platforms=android,ios .` で `android/` `ios/` を生成 (既存の pubspec.yaml 等は保護)
2. AndroidManifest.xml に権限を追加: `INTERNET`, `READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`, `ACCESS_MEDIA_LOCATION`, `READ_EXTERNAL_STORAGE (maxSdk 32)`, `ACCESS_FINE_LOCATION` (SSID 判定用)、および `android:usesCleartextTraffic="true"`
3. ios/Runner/Info.plist に `NSPhotoLibraryUsageDescription`, `NSLocationWhenInUseUsageDescription`, ATS 平文許可 (`NSAllowsArbitraryLoads`)、バックグラウンド同期用の `UIBackgroundModes: [fetch]` と `BGTaskSchedulerPermittedIdentifiers: [rag-photo-auto-sync]` を追加。SSID 許可リスト機能を iOS で使う場合は Xcode で「Access WiFi Information」capability の追加も必要
4. ios/Runner/AppDelegate.swift に workmanager の BGTaskScheduler タスク登録 (`WorkmanagerPlugin.registerPeriodicTask`) を追加 — BGTaskScheduler の register は didFinishLaunching 内で行う必要があるため Dart 側からはできない
5. **AGP を 8.11.1 / Gradle を 8.14.3 / Kotlin を 2.1.20 にダウングレード** — Flutter 3.44 テンプレートの AGP 9 / Gradle 9 では `flutter_inappwebview` (proguard-android.txt) と `jni` (kotlin{} ブロック) がビルドできないため
6. Gradle 8.14 は Java 25 で動かないため、JDK 21 があれば `flutter config --jdk-dir` に設定
7. `flutter pub get`
8. `dart run flutter_launcher_icons` — `assets/icon/` の画像から Android/iOS 各解像度のアプリアイコンを生成 (Web フロントの favicon と同じデザイン)

> 平文 HTTP を許可しているのは `APP_PUBLIC_URL` が `http://` (Tailscale 内アドレス) のため。HTTPS 化したら外して良い。

### Android SDK について

apt の `/usr/lib/android-sdk` は root 所有で sdkmanager が無く、ライセンス承諾も NDK インストールもできない。このリポジトリの開発機ではユーザーローカル SDK を使っている:

```bash
# ~/Android/Sdk に cmdline-tools を展開し、ライセンス承諾 + NDK インストール済み
#   yes | sdkmanager --licenses
#   sdkmanager platform-tools "ndk;28.2.13676358"
# flutter 側は以下で切り替え済み (local.properties にも反映される)
flutter config --android-sdk ~/Android/Sdk
```

Platform 35 や CMake など残りのコンポーネントは初回ビルド時に Gradle が自動インストールする (ライセンス承諾済み + 書き込み可能な SDK のため)。

## 使い方

1. 起動して **サーバー URL** (例: `http://100.89.33.65:28080` = `APP_PUBLIC_URL`) を入力し「接続」
2. 認証が有効なサーバーでは WebView で Authentik ログイン → セッション Cookie (`rag_session`) を自動取得
3. **設定タブ**で同期先フォルダを選択 (VFS をルートから辿る)
4. **同期タブ**で「同期を開始」
5. 同期した写真はサーバー側で自動的にインデックスされ、Web の写真ビュー/本アプリの「ギャラリー」タブに表示される

## サーバー側の前提

- Caddy 経由の公開エンドポイント (`/api/fs/*` → `/api/v1/internal/*` リライト) に到達できること
- 写真ビュー機能を使う場合は backend の `photo_explorer_enabled` が有効であること
- 認証は Authentik OIDC + 暗号化 Cookie セッション。**Cookie の暗号鍵は backend 起動ごとに再生成されるため、backend を再起動するとセッションが切れる** → アプリが自動で再ログイン画面に戻す

## 設計メモ / 既知の制限

- サーバーにハッシュ照会 API が無いため、重複判定は「決定的パス + overwrite=false の 409」とローカル履歴で行う。同じ年月に**同名で内容の異なる**ファイルがあるとスキップされる (実運用ではほぼ発生しない)。バイト単位の重複はサーバー側 dedup ワーカー (sha256 CAS) が排除する
- iOS で iCloud に実体があるアセットはダウンロードに失敗するとエラーとして記録される

## アプリアイコン

- `assets/icon/icon.png` (マスター、角丸なしの正方形) と `assets/icon/icon_foreground.png` (Android アダプティブアイコンの前景、透過背景) は
  `apps/frontend-web/public/default-favicon.svg` と同じデザイン (紺の背景 + ティール色のリング + 紫のドット) を書き出したもの
- 生成設定は `pubspec.yaml` の `flutter_launcher_icons:` セクション。favicon の SVG を変更したら、この2枚の PNG を作り直してから
  `dart run flutter_launcher_icons` を再実行する (`setup.sh` にも組み込み済みで、`android/`/`ios/` 再生成のたびに自動実行される)

## リポジトリ運用

- `android/` `ios/` `build/` `.dart_tool/` は `.gitignore` 済み (setup.sh で再生成可能なため)
- このディレクトリは `async-setup.sh` の LXD 用アーカイブ (`rag-system.tar.gz`) から除外されている
