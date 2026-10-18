# モバイルアプリの android と ios を丸ごと追跡し、設定のキーを 1 か所にした (段 O10、2026-10-19)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 O10 (AR-111)。前の段: `architecture-review-workspace-2026-10-19.md` (O9b)。

モバイルアプリの android/ios と設定は、2 つの仕組みに分かれていた (AR-111)。

- **android と ios は「setup.sh が作る」と「git で追跡する」の両方だった**。
  - setup.sh は `flutter create` のあとに sed を当てていた。AGP 9 を 8.11.1 に、Gradle 9 を 8.14.3 に下げ、desugaring を足す。どれもテンプレートの版を前提にしていて、テンプレートが変わると黙って空振りする。
  - そのあとで、Python が manifest・`data_extraction_rules.xml`・Info.plist・AppDelegate を書き換えていた。
  - `.gitignore` は、その出力の一部 (manifest・Info.plist など) と、もう作られない Groovy の build.gradle を追跡の対象にしていた。
- **タスクの識別子** `rag-photo-auto-sync` は 4 か所 (Dart・Info.plist・AppDelegate・setup.sh) にあった。
- **設定のキーと既定値が 2 重だった**。`app_state.dart` (13 キー) と `sync_engine.dart` (8 キー) が、それぞれ持っていた。前面の同期と裏の同期で、既定値がずれうる。
- `api_client.dart` の子の一覧は `Map{"children"}` も受けていたが、バックエンドは配列しか返さない。
- CI はモバイルの試験を流していなかった (AR-107 の残り)。

## 変えたこと

- **android/ と ios/ を、手を入れたプラットフォームのプロジェクトとして全部追跡する**。
  - Gradle の設定 (`settings.gradle.kts`・`app/build.gradle.kts`・wrapper の properties)・Xcode のプロジェクト・AppDelegate・SceneDelegate・RunnerTests など 22 ファイルを足した。
  - 生成物と各自の環境のファイル (`local.properties`・`Generated.xcconfig`・`Pods/`・wrapper の jar・`GeneratedPluginRegistrant`) は、`flutter create` が書いた `android/.gitignore`・`ios/.gitignore` が外す。アプリの `.gitignore` の、追跡するものを並べた一覧は消し、`android/build/` を足した。
  - AGP 8 に下げた理由は `settings.gradle.kts` のコメントに移した。
- **setup.sh を消した**。手順は README の「セットアップ」(`flutter pub get`・`flutter run`) で、テンプレートから変えてあるところを並べた。
- **タスクの識別子は Dart の `backgroundSyncTaskId` の 1 つ**。iOS が求める Info.plist と AppDelegate にも書くが、`test/platform_test.dart` が 3 か所の一致を見る。同じ試験が、Android の manifest の権限・`allowBackup="false"`・`data_extraction_rules.xml` の除外 (PA-174・PA-183) も見る。
- **設定は `lib/services/app_settings.dart` の `AppSettings` の 1 つ**。キーと既定値と型 (`BoolSetting`・`IntSetting`・`StringListSetting` など) を持ち、`AppState` と `SyncConfig.fromPrefs` は同じ項目を読み書きする。
- 子の一覧は配列だけを受ける。
- **CI に `mobile` のジョブを足した**。Flutter 3.44.8 で、`flutter pub get --enforce-lockfile`・`flutter analyze`・`flutter test` を流す。

## 確かめたこと

- 手元の android/ios (setup.sh を流した後のもの) が、setup.sh のパッチ (AGP 8.11.1・Kotlin 2.1.20・Gradle 8.14.3・desugaring・AppDelegate の登録) を持っていることを確かめてから追跡した。足したファイルに、手元のパス・チームの ID・秘密は無い。
- Flutter 3.44.8 で、`flutter analyze` (指摘 0 件)・`flutter test` (68 件、新しい platform_test を含む)・`flutter pub get --enforce-lockfile` が通った。
- 端末でのビルド (`flutter build apk`・Xcode) は流していない。

## 残したもの

- Xcode の「Access WiFi Information」capability は、今までどおり手で足す (README に書いた)。
