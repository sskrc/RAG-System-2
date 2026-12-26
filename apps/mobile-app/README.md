# RAG Photo Sync (mobile-app)

スマートフォンの写真と動画を RAG-System サーバーへ送り続けるための Flutter 製アプリ (Android / iOS)。
サーバーに置いた写真は Web の写真ビューで人物・撮影地・写っているものから探せるが、撮るたびに手でアップロードするのでは、送り忘れた写真がすぐ端末に溜まる。
このアプリは、フォトライブラリのうちまだサーバーに無い写真を見つけて、撮影した年月のフォルダへ送る。送り終えた写真を端末から消して、空き容量を作ることもできる。

## 機能

### 同期

- フォトライブラリの写真 (設定で動画も) を、サーバーの VFS 上の `<同期先フォルダ>/<年>/<月>/<ファイル名>` にアップロードする。年と月のフォルダはサーバーが作る。撮影日時が分からない写真は、更新日時の年月に入れる
- 同期先フォルダは VFS をルートから辿って選ぶ。選ぶ画面で新しいフォルダも作れる (書き込み権限の無い場所では作れない)
- 撮影日時の古いものから順に送る
- 同期する端末側のフォルダ (アルバム) を複数選べる。すべての写真を対象にするときは「すべての写真」を選ぶ。どちらも選ばないうちは同期しない
- 8MB を超えるファイルはチャンクアップロード (`/upload/init` → `/upload/chunk` → `/upload/finish`、4MB ずつ) で送り、8MB 以下は multipart で一度に送る。分割の途中で失敗したり取り消したりしたときは、`/upload/abort` で送りかけの分をサーバーから消す
- 端末内の同期履歴とサーバー上のファイルを照らし合わせ、一度送った写真は送り直さない (仕組みと限界は「設計メモ / 既知の制限」)。同期履歴は設定タブの「同期履歴をリセット」で消せる。消した後の同期は、すべての写真をサーバーと照らし合わせ直す
- 同期の「キャンセル」は、送っている途中の写真も止める。取り消した同期は最終同期日時を変えない
- 同期タブに、最終同期日時と、同期済みの写真の中で一番新しい撮影日時を出す
- 「Wi-Fi 接続時のみ同期」(既定で有効) にすると、Wi-Fi 以外では同期しない。SSID 許可リストを登録すると、その Wi-Fi でだけ同期する。SSID を読むには位置情報の権限が要る

### 選択アップロード

- 同期とは別に、同期タブの「写真を選んでアップロード」から、端末の写真をグリッドで選んで同じ同期先へ送れる。最終同期日時は変わらない
- グリッドは日付ごとに見出しが付き、ピンチで列数 (2〜8) を変えられる。長押ししてなぞると、なぞった写真をまとめて選べる
- 同期履歴にある写真はチェックマーク付きで暗く表示され、タップしても選ばれない (「この写真はアップロード済みです」と出る)。どれを送ったかは次に開いたときにも分かる
- 送れた写真は同期履歴 (SyncStore) に記録するので、差分同期でも送り直さない

### 自動同期

- 設定の「Wi-Fi 接続時に自動同期」で有効にする。間隔は秒で指定し、既定は 300 秒 (10 秒未満は 10 秒にする)
- アプリを開いている間は、その間隔で同期する (Timer.periodic)。アプリがバックグラウンドに回ると止まる
- Android では、アプリを閉じている間も workmanager の周期タスクが、非従量のネットワーク (Wi-Fi) につながっていて電池残量が少なくないときに同期する。周期タスクは OS の制約で 15 分より短くできないので、15 分未満の間隔を設定しても、バックグラウンドでは 15 分ごとになる
- iOS では、アプリを閉じている間の同期を BGTaskScheduler (BGAppRefreshTask) が走らせる。走らせる時刻は OS が端末の使われ方 (充電中か、Wi-Fi につながっているか) から決めるので、間隔は指定できず、指定した間隔で走る保証も無い。タスク識別子 `rag-photo-auto-sync` は Info.plist と AppDelegate にも登録してある (下の「セットアップ」)
- SSID 許可リストを使っていると、バックグラウンドでは SSID が読めずに同期が失敗することがある (位置情報を「常に許可」にしないと読めない場合がある)

### 同期中の通知

同期の進捗 (処理した件数 / 全件数) と結果 (アップロード・スキップ・失敗の件数) をシステム通知に出す (flutter_local_notifications)。アプリを閉じている間の同期の進み具合は、この通知でしか確かめられない。初めて通知を出すときに、通知の許可を求める。

### 端末の空き容量管理 (自動削除)

**この機能は、同期済みの写真を端末から削除する。** 既定は「削除しない」。

- 設定タブの直下には置かず、設定 → 上級者向け → 「端末の空き容量管理 (自動削除)」の専用画面にある。無効から有効に切り替えるときは、警告ダイアログで確認を取る
- 期間モード: N 日 (既定 90 日) より古い同期済み写真を削除する
- 空き容量モード: 空き容量が N GB (既定 5 GB) を下回ったら、古い同期済み写真から順に削除する。空き容量は disk_space_2 で読む。iOS では削除した写真が「最近削除した項目」に残る間 (最大 40 日) 空き容量が増えないので、40 日以内にアプリが削除した分を空いたものとして数える
- 削除するのは、同期履歴の記録がいま接続しているサーバーのもので、端末の写真と (asset id・大きさ・作成日時・更新日時) が合うものだけ。iOS では、送ったあとに変更があった写真は、もう一度照らし合わせたあとも残す (送るのは編集前の原本なので、編集がサーバーにあるとは言えない)。さらに削除の直前に、記録したファイルが同じ大きさでサーバーに残っていることを確かめる。サーバーに確かめられないときは何も削除しない。未同期・同期失敗の写真は削除しない
- 削除は OS の確認ダイアログを伴うので、フォアグラウンドでしか動かない。動くのは、手動の「今すぐ整理を実行」か、同期が正常に終わった直後

### ギャラリータブ

- Web フロントエンドの写真ビュー (`/photos`) を WebView に埋め込む。アプリが持つセッション Cookie を WebView に入れて、ログインを共有する
- 写真の一覧を広く見せるため、このタブではヘッダーを出さない。URL も出ないので、サーバーの外のページはこの中で開かず、システムのブラウザで開く (`target=_blank` のリンクも同じ)。Web UI がログインを求めたとき (セッションが切れたとき) と Web UI からログアウトしたときは、アプリのログイン画面に移る。下のタブバーは他のタブと同じく出る。端末の戻る操作は WebView 内の履歴を遡り、履歴が尽きると同期タブに戻る
- Web UI からダウンロードしたサーバーのファイルは、端末のダウンロード用フォルダに保存する

> 写真を写真インデックスに登録する操作は要らない。サーバーの写真インデックスが有効なら、
> サーバーに置かれたすべての画像と動画が自動でインデックスされる。
> どのフォルダ・拡張子を写真ビュー (とギャラリータブ) に出すかは、ユーザーごとに
> Web の設定の「画像に対する設定」で選ぶ。

### 配色

アプリ自身の画面 (ギャラリータブの中身を除く) はダークテーマだけで、色は Web フロントのダークテーマと同じ (背景 #05060A / アクセント #818CF8・#C084FC)。端末のライト/ダークの設定には追従しない。

## セットアップ

Flutter SDK が要る。プラットフォームのプロジェクト (`android/`, `ios/`) は、手を入れたものをリポジトリが持つ:

```bash
cd apps/mobile-app
flutter pub get
flutter run   # 実機またはエミュレータで起動
```

`android/`・`ios/` が `flutter create` のテンプレートから変えてあるところ:

1. AGP は 8.11.1、Gradle は 8.14.3、Kotlin は 2.1.20 (`android/settings.gradle.kts`・`android/gradle/wrapper/gradle-wrapper.properties`)。Flutter 3.44 のテンプレートが作る AGP 9 / Gradle 9 では、`flutter_inappwebview` (proguard-android.txt) と `jni` (kotlin{} ブロック) がビルドできないため。Gradle 8.14 は Java 25 で動かないので、flutter に JDK 17〜21 を渡す (`flutter config --jdk-dir <JDK のパス>`)
2. flutter_local_notifications が要求する core library desugaring (`android/app/build.gradle.kts`)
3. AndroidManifest.xml の権限: `INTERNET`, `READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`, `ACCESS_MEDIA_LOCATION`, `ACCESS_FINE_LOCATION` (SSID 判定用), `POST_NOTIFICATIONS` (同期中の通知), `READ_EXTERNAL_STORAGE (maxSdk 32)`。あわせて `android:usesCleartextTraffic="true"`
4. アプリのデータを Android のバックアップと端末間の移行から外す (`android:allowBackup="false"` と `data_extraction_rules.xml`)。同期履歴の asset id は端末ごとの MediaStore の連番で、別の端末では別の写真を指す。セッション Cookie を置く flutter_secure_storage は鍵が Keystore に残るので、バックアップから戻したデータは読めない
5. ios/Runner/Info.plist の `NSPhotoLibraryUsageDescription`, `NSLocationWhenInUseUsageDescription`, ATS の平文許可 (`NSAllowsArbitraryLoads`)、バックグラウンド同期用の `UIBackgroundModes: [fetch]` と `BGTaskSchedulerPermittedIdentifiers: [rag-photo-auto-sync]`。SSID 許可リストを iOS で使うには、Xcode で「Access WiFi Information」capability も足す必要がある
6. ios/Runner/AppDelegate.swift の workmanager の BGTaskScheduler タスク登録 (`WorkmanagerPlugin.registerPeriodicTask`)。BGTaskScheduler への登録は didFinishLaunching の中で行う必要があり、Dart 側からはできないため

タスク識別子 (`backgroundSyncTaskId`)・権限・バックアップの除外が Info.plist・AppDelegate・AndroidManifest にあることは、`test/platform_test.dart` が見る。

> 平文 HTTP を許可しているのは、`APP_PUBLIC_URL` が `http://` (Tailscale 内のアドレス) だから。HTTPS にしたら外してよい。

### Android SDK について

apt の `/usr/lib/android-sdk` は root 所有で sdkmanager が無く、ライセンスの承諾も NDK のインストールもできない。このリポジトリの開発機では、ユーザーローカルの SDK を使っている:

```bash
# ~/Android/Sdk に cmdline-tools を展開し、ライセンス承諾 + NDK インストール済み
#   yes | sdkmanager --licenses
#   sdkmanager platform-tools "ndk;28.2.13676358"
# flutter 側は以下で切り替え済み (local.properties にも反映される)
flutter config --android-sdk ~/Android/Sdk
```

Platform 35 や CMake など残りのコンポーネントは、初回ビルドのときに Gradle が自動でインストールする (ライセンス承諾済みで、書き込める SDK のため)。

## 使い方

1. 起動して「サーバー URL」(例: `http://192.0.2.10:28080` = `APP_PUBLIC_URL`) を入力し、「接続」を押す
2. 認証が有効なサーバーでは WebView で Authentik にログインする。アプリがセッション Cookie (https のサーバーでは `__Host-rag_session`、http では `rag_session`) を読み取る
3. 設定タブで同期先フォルダを選ぶ (VFS をルートから辿る)
4. 同期タブで「同期を開始」を押す
5. 同期した写真はサーバー側で自動的にインデックスされ、Web の写真ビューと、このアプリの「ギャラリー」タブに出る

## サーバー側の前提

- Caddy 経由の公開エンドポイント (`/api/fs/*` を `/api/v1/internal/*` に書き換える) に届くこと
- 写真ビューを使うなら、backend の `photo_explorer_enabled` が有効であること (既定で有効)
- 認証は Authentik OIDC と、サーバーの表 (`auth_sessions`) で引くセッション。Cookie には乱数の id だけが入り、ログアウトでその行が消えると、同じ Cookie の写しも通らなくなる。Cookie の暗号鍵は `FS_COOKIE_KEY` (セットアップが生成して保存する) から読むので、backend を再起動してもセッションは残る
- セッションは発行から `FS_SESSION_MAX_AGE_SECONDS` (既定 604800 秒 = 7 日) で切れる。管理者のセッションは `FS_ADMIN_SESSION_MAX_AGE_SECONDS` (既定 3600 秒) で切れるので、既定のまま管理者のアカウントで使うと、ログインから 1 時間ほどで同期が止まり、ログインし直すことになる。`FS_SESSION_GENERATION` を変えると、全員のセッションが一度に切れる

セッションが切れてサーバーが 401 を返すと、アプリは同期を止めて再ログイン画面に戻す。サーバー URL は入力済みなので、「接続」から WebView でログインし直す。アプリを閉じている間の同期で切れた場合は、失敗の通知 (「セッションが切れました。再ログインしてください」) を出し、次にアプリを開いたときに再ログイン画面になる。起動したときにサーバーに届かない場合も、同じ再ログイン画面になる。

## 設計メモ / 既知の制限

- サーバーにハッシュを照会する API が無いので、履歴に無い写真がサーバーにあるかどうかは、中身を読んで比べる。月のフォルダに同じ名前で同じ大きさのファイルがあれば読み出し、中身も同じなら送らずに同期履歴へ記録する。大きさか中身が違えば別の写真とみなし、`IMG_1 (1).HEIC`、`IMG_1 (2).HEIC` … の順に空いている名前で送る。順番が決まっているので、次の同期でも同じ名前に行き着く。履歴を消した後の同期は、サーバーにある写真を全部読み直すことになる
- 履歴にある写真を送り直さないのは、作成日時と更新日時が記録と同じときだけ。同じ大きさのまま中身を変えた写真も、更新日時が動くので照らし合わせ直し、違えば新しい名前で送る (前に送ったものは残る)
- 同期履歴は `sync_state.json` と、その後の分を 1 行ずつ足す `sync_state.json.log` の 2 つ。アプリとバックグラウンドの同期 (同じプロセスの別の isolate) の両方が書くので、読み書きは `sync_state.json.lock` の flock の中で行う。Dart の `RandomAccessFile.lock` は同じプロセスの isolate どうしを分けないため使えない
- フォルダの一覧を読んだ後に、別の端末が同じ名前のファイルを作ると、上書きしない指定 (`overwrite=false`) で送ったアップロードにサーバーは 409 を返す。そのときは一覧を読み直して名前を選び直す (3 回まで)
- 同期先フォルダと同期履歴には、どのサーバーのものかを記録する。サーバーは自分の ID を持たないので、ユーザーの uid と VFS ルートの作成日時でサーバーを見分ける。別のサーバーや、データベースを作り直したサーバーに接続すると、同期先フォルダは未設定に戻り (inode 番号がそのサーバーでは別のフォルダを指すため)、同期履歴の記録もそのサーバーでは使わない
- 同期先フォルダに書き込む権限が無くてサーバーが 403 を返すと、同期を止め、書き込めるフォルダを選ぶよう求める。ログインし直しても直らないので、再ログイン画面には戻さない
- セッション Cookie は flutter_secure_storage (iOS は Keychain、Android は Keystore の鍵で暗号化した保存先) に置き、サーバーと同じオリジンへの要求にだけ付ける
- iOS で iCloud に実体があるアセットは、ダウンロードに失敗するとエラーとして記録される

## アプリアイコン

- 元の画像は `assets/icon/icon.png` (マスター。角丸なしの正方形) と `assets/icon/icon_foreground.png` (Android のアダプティブアイコンの前景。背景は透過) の 2 枚で、生成の設定は `pubspec.yaml` の `flutter_launcher_icons:` セクションにある
- 2 枚の絵は紺の背景にティール色のリングと紫のドットで、いまの Web の favicon (`apps/frontend-web/public/default-favicon.svg`。虹色のフォルダに「RAG System」の文字) とは違う。favicon に合わせるなら、SVG から 2 枚の PNG を書き出し直してから `dart run flutter_launcher_icons` を再実行する
- 絵を変えたら `dart run flutter_launcher_icons` を流し、`android/`・`ios/` の各解像度のアイコンをコミットする

## リポジトリ運用

- `android/` と `ios/` は、手を入れたプラットフォームのプロジェクトとして全部を追跡する。生成物と各自の環境のファイル (`local.properties`・`Generated.xcconfig`・`Pods/`・Gradle の wrapper の jar など) は、それぞれの `.gitignore` (flutter create のもの) が外す。`build/` と `.dart_tool/` は追跡しない
- 単体テストは `test/` にあり、`flutter test` で動く
- このディレクトリは、`async-setup.sh` が LXD に送るアーカイブ (`rag-system.tar.gz`) に入れない。アプリは開発機でビルドし、コンテナの中ではビルドしないため
