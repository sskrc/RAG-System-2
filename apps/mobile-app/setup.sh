#!/usr/bin/env bash
# android/ ios/ プラットフォームディレクトリを生成し、写真同期に必要な
# 権限・ネットワーク設定 (平文 HTTP 許可) を書き込む。
# 要: Flutter SDK (https://docs.flutter.dev/get-started/install), python3
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

if ! command -v flutter >/dev/null 2>&1; then
  echo "error: flutter コマンドが見つかりません。Flutter SDK をインストールして PATH を通してください。" >&2
  exit 1
fi

# flutter create は既存ファイルを上書きすることがあるため退避しておく
backup="$(mktemp -d)"
for f in pubspec.yaml README.md .gitignore analysis_options.yaml; do
  [ -f "$f" ] && cp "$f" "$backup/"
done

flutter create --project-name rag_photo_sync --org jp.ac.chibatech --platforms=android,ios .

for f in pubspec.yaml README.md .gitignore analysis_options.yaml; do
  [ -f "$backup/$f" ] && cp "$backup/$f" "$f"
done
rm -rf "$backup"

# Flutter 3.44 テンプレートは AGP 9 / Gradle 9 / Kotlin 2.3 を生成するが、
# flutter_inappwebview (proguard-android.txt) や jni (kotlin{} ブロック) が
# AGP 9 に未対応のため、実績のある AGP 8 系へ下げる。
sed -i.bak \
  -e 's|id("com.android.application") version "9[^"]*"|id("com.android.application") version "8.11.1"|' \
  -e 's|id("org.jetbrains.kotlin.android") version "2\.[23][^"]*"|id("org.jetbrains.kotlin.android") version "2.1.20"|' \
  android/settings.gradle.kts
rm -f android/settings.gradle.kts.bak
sed -i.bak 's|gradle-9[^/]*\.zip|gradle-8.14.3-all.zip|' android/gradle/wrapper/gradle-wrapper.properties
rm -f android/gradle/wrapper/gradle-wrapper.properties.bak

# flutter_local_notifications (同期中の通知) が要求する core library desugaring を有効化
sed -i.bak \
  -e 's|targetCompatibility = JavaVersion.VERSION_17|targetCompatibility = JavaVersion.VERSION_17\n        isCoreLibraryDesugaringEnabled = true|' \
  -e 's|^flutter {|dependencies {\n    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4")\n}\n\nflutter {|' \
  android/app/build.gradle.kts
rm -f android/app/build.gradle.kts.bak

# Gradle 8.14 は Java 25 で動かないため、JDK 21 があれば flutter に使わせる
if ! flutter config --list 2>/dev/null | grep -q 'jdk-dir:.*/' ; then
  jdk21="$(find /usr/lib/jvm -maxdepth 1 -name 'java-21-openjdk-*' 2>/dev/null | sort | head -1 || true)"
  if [ -n "$jdk21" ]; then
    flutter config --jdk-dir "$jdk21"
  else
    echo "warning: JDK 21 が見つかりません。Gradle 8.14 は Java 25 非対応のため、" >&2
    echo "         flutter config --jdk-dir <JDK17-21のパス> を設定してください。" >&2
  fi
fi

python3 - <<'PY'
import pathlib
import plistlib

# --- Android: フォトライブラリ権限 + 平文 HTTP (usesCleartextTraffic) ---
manifest = pathlib.Path('android/app/src/main/AndroidManifest.xml')
text = manifest.read_text()

perms = [
    'android.permission.INTERNET',
    'android.permission.READ_MEDIA_IMAGES',
    'android.permission.READ_MEDIA_VIDEO',
    'android.permission.ACCESS_MEDIA_LOCATION',
    # Wi-Fi SSID の取得 (同期を許可する Wi-Fi 機能) に必要
    'android.permission.ACCESS_FINE_LOCATION',
    # 同期中の進捗通知 (Android 13+ はランタイム許可も別途必要)
    'android.permission.POST_NOTIFICATIONS',
]
inserts = ''.join(
    f'<uses-permission android:name="{p}" />\n    ' for p in perms if p not in text
)
if 'READ_EXTERNAL_STORAGE' not in text:
    # API 32 以前のフォトアクセス用
    inserts += ('<uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" '
                'android:maxSdkVersion="32" />\n    ')
if inserts:
    text = text.replace('<application', inserts + '<application', 1)
if 'usesCleartextTraffic' not in text:
    # APP_PUBLIC_URL が http:// のため平文通信を許可する
    text = text.replace('<application', '<application\n        android:usesCleartextTraffic="true"', 1)
# 自動バックアップ (Android 11 以前は allowBackup、12 以降のクラウドと
# 端末間の移行は dataExtractionRules) にアプリのデータを載せない。
# sync_state.json の asset id は端末ごとの MediaStore の連番で、
# 別の端末では別の写真を指す (PA-174)。セッションの Cookie を置く
# flutter_secure_storage も、鍵が Keystore に残るので戻したものは読めない (PA-183)。
text = text.replace('android:allowBackup="true"', 'android:allowBackup="false"')
if 'android:allowBackup' not in text:
    text = text.replace('<application', '<application\n        android:allowBackup="false"', 1)
if 'android:dataExtractionRules' not in text:
    text = text.replace(
        '<application',
        '<application\n        android:dataExtractionRules="@xml/data_extraction_rules"', 1)
manifest.write_text(text)
print(f'patched {manifest}')

# dataExtractionRules の本体。ドメインごとに全部を外す (root はほかのドメインの
# ディレクトリを含まない)。
domains = ['root', 'file', 'database', 'sharedpref', 'external']
excludes = ''.join(f'        <exclude domain="{d}" path="." />\n' for d in domains)
rules = pathlib.Path('android/app/src/main/res/xml/data_extraction_rules.xml')
rules.parent.mkdir(parents=True, exist_ok=True)
rules.write_text(
    '<?xml version="1.0" encoding="utf-8"?>\n'
    '<!-- setup.sh が書く。アプリのデータはクラウドのバックアップにも、\n'
    '     新しい端末への移行にも載せない (Android 12 以降)。 -->\n'
    '<data-extraction-rules>\n'
    f'    <cloud-backup>\n{excludes}    </cloud-backup>\n'
    f'    <device-transfer>\n{excludes}    </device-transfer>\n'
    '</data-extraction-rules>\n')
print(f'wrote {rules}')

# --- iOS: フォトライブラリ利用目的 + 平文 HTTP (ATS) + バックグラウンド同期 ---
plist_path = pathlib.Path('ios/Runner/Info.plist')
if plist_path.exists():
    with plist_path.open('rb') as f:
        plist = plistlib.load(f)
    plist.setdefault('NSPhotoLibraryUsageDescription',
                     'サーバーへ写真を同期するためにフォトライブラリへアクセスします。')
    plist.setdefault('NSLocationWhenInUseUsageDescription',
                     '同期を許可する Wi-Fi (SSID) を判定するために位置情報を使用します。')
    plist.setdefault('NSAppTransportSecurity', {'NSAllowsArbitraryLoads': True})
    # 自動同期のバックグラウンド実行 (BGAppRefreshTask)。識別子は
    # lib/services/background_sync.dart の _taskUniqueName と一致させること。
    modes = plist.setdefault('UIBackgroundModes', [])
    if 'fetch' not in modes:
        modes.append('fetch')
    task_ids = plist.setdefault('BGTaskSchedulerPermittedIdentifiers', [])
    if 'rag-photo-auto-sync' not in task_ids:
        task_ids.append('rag-photo-auto-sync')
    with plist_path.open('wb') as f:
        plistlib.dump(plist, f)
    print(f'patched {plist_path}')
else:
    print('skip: ios/Runner/Info.plist が見つかりません')

# --- iOS: AppDelegate に BGTaskScheduler へのタスク登録を追加 ---
# BGTaskScheduler.register は didFinishLaunching 内で行う必要があるため、
# Dart 側からではなくここで登録する。実行タイミングは OS が決める
# (frequency は「次回実行の最短間隔」のヒントに過ぎない)。
app_delegate = pathlib.Path('ios/Runner/AppDelegate.swift')
if app_delegate.exists():
    text = app_delegate.read_text()
    if 'workmanager_apple' not in text:
        text = text.replace('import UIKit',
                            'import UIKit\nimport workmanager_apple', 1)
        hook = (
            '    WorkmanagerPlugin.setPluginRegistrantCallback { registry in\n'
            '      GeneratedPluginRegistrant.register(with: registry)\n'
            '    }\n'
            '    // 自動同期のバックグラウンド実行 (実行タイミングは OS が決める)\n'
            '    WorkmanagerPlugin.registerPeriodicTask(\n'
            '      withIdentifier: "rag-photo-auto-sync", frequency: NSNumber(value: 15 * 60))\n'
            '    return super.application'
        )
        text = text.replace('    return super.application', hook, 1)
        app_delegate.write_text(text)
        print(f'patched {app_delegate}')
    else:
        print(f'skip: {app_delegate} はパッチ済み')
else:
    print('skip: ios/Runner/AppDelegate.swift が見つかりません')
PY

flutter pub get

# アプリアイコンを assets/icon/*.png から生成する (->
# android/ios の各解像度)。flutter create で android/ios が再生成された直後に
# 実行する必要がある。
dart run flutter_launcher_icons

echo
echo "セットアップ完了。実行: flutter run (実機/エミュレータを接続して)"
