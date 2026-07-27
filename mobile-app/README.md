# RAG Photo Sync (mobile-app)

RAG-System サーバーへ端末の写真/動画を同期する Flutter 製モバイルアプリ (Android / iOS)。

## 機能

- **写真の差分同期** — フォトライブラリの写真 (任意で動画も) をサーバーの VFS にアップロード
  - 保存先: `<同期先フォルダ>/<保存フォルダ名>/<端末名>/<年>/<月>/<ファイル名>` (中間ディレクトリはサーバーが自動作成)
  - 8MB 超はチャンクアップロード (`/upload/init` → `/upload/chunk` → `/upload/finish`)、以下は multipart 一括
  - 端末内の同期履歴 + サーバーの同名ファイル判定 (HTTP 409) で二重アップロードを回避 (冪等)
  - **端末側フォルダの選択** — 同期対象を端末のアルバム/ディレクトリ単位で複数選択可能 (未選択なら全写真)
  - Wi-Fi 接続時のみ同期するオプション + **SSID 許可リスト** (特定の Wi-Fi のみで同期。SSID 取得のため位置情報権限が必要)
- **サーバータブ** — Web フロントエンドをそのまま埋め込み表示 (セッション Cookie を WebView に注入して認証を共有)
- **写真インデックス登録** — 同期先フォルダを photo root として登録し、サーバーの写真ビューに反映
- UI は Web フロントと同じダーク配色 (背景 #05060A / アクセント #818CF8・#C084FC)

## セットアップ

Flutter SDK と python3 が必要。プラットフォームディレクトリ (`android/`, `ios/`) はリポジトリに含めず、スクリプトで生成する:

```bash
cd mobile-app
./setup.sh    # flutter create + 権限/ネットワーク設定のパッチ + pub get
flutter run   # 実機またはエミュレータで起動
```

`setup.sh` が行うこと:

1. `flutter create --platforms=android,ios .` で `android/` `ios/` を生成 (既存の pubspec.yaml 等は保護)
2. AndroidManifest.xml に権限を追加: `INTERNET`, `READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`, `ACCESS_MEDIA_LOCATION`, `READ_EXTERNAL_STORAGE (maxSdk 32)`, `ACCESS_FINE_LOCATION` (SSID 判定用)、および `android:usesCleartextTraffic="true"`
3. ios/Runner/Info.plist に `NSPhotoLibraryUsageDescription`, `NSLocationWhenInUseUsageDescription` と ATS 平文許可 (`NSAllowsArbitraryLoads`) を追加。SSID 許可リスト機能を iOS で使う場合は Xcode で「Access WiFi Information」capability の追加も必要
4. **AGP を 8.11.1 / Gradle を 8.14.3 / Kotlin を 2.1.20 にダウングレード** — Flutter 3.44 テンプレートの AGP 9 / Gradle 9 では `flutter_inappwebview` (proguard-android.txt) と `jni` (kotlin{} ブロック) がビルドできないため
5. Gradle 8.14 は Java 25 で動かないため、JDK 21 があれば `flutter config --jdk-dir` に設定
6. `flutter pub get`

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
5. 初回同期後、設定の「写真インデックスに登録」を押すとサーバーの写真ビュー/本アプリの「サーバー写真」タブに表示される

## サーバー側の前提

- Caddy 経由の公開エンドポイント (`/api/fs/*` → `/api/v1/internal/*` リライト) に到達できること
- 写真ビュー機能を使う場合は backend の `photo_explorer_enabled` が有効であること
- 認証は Authentik OIDC + 暗号化 Cookie セッション。**Cookie の暗号鍵は backend 起動ごとに再生成されるため、backend を再起動するとセッションが切れる** → アプリが自動で再ログイン画面に戻す

## 設計メモ / 既知の制限

- サーバーにハッシュ照会 API が無いため、重複判定は「決定的パス + overwrite=false の 409」とローカル履歴で行う。同じ年月に**同名で内容の異なる**ファイルがあるとスキップされる (実運用ではほぼ発生しない)。バイト単位の重複はサーバー側 dedup ワーカー (sha256 CAS) が排除する
- バックグラウンド自動同期は未実装 (アプリを開いて手動実行)。必要なら `workmanager` 等で拡張する
- iOS で iCloud に実体があるアセットはダウンロードに失敗するとエラーとして記録される

## リポジトリ運用

- `android/` `ios/` `build/` `.dart_tool/` は `.gitignore` 済み (setup.sh で再生成可能なため)
- このディレクトリは `async-setup.sh` の LXD 用アーカイブ (`rag-system.tar.gz`) から除外されている
