import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:workmanager/workmanager.dart';

import 'sync_engine.dart';

const _taskUniqueName = 'rag-photo-auto-sync';
const _taskName = 'photoAutoSync';

/// バックグラウンド isolate のエントリポイント。
/// Wi-Fi (非従量) 接続などの制約を満たしたときに WorkManager から呼ばれる。
@pragma('vm:entry-point')
void backgroundSyncDispatcher() {
  Workmanager().executeTask((task, inputData) async {
    final config = await SyncConfig.fromPrefs();
    if (config == null || !config.autoSync) return true;
    final outcome = await SyncEngine().run(config);
    // 認証切れは再試行しても回復しないので成功扱いで終える (次回アプリ起動時に再ログイン)
    return outcome.ok || outcome.abortReason == SyncAbortReason.auth;
  });
}

/// Wi-Fi 接続時の自動同期 (アプリ非起動でも動く)。Android のみ対応。
class BackgroundSync {
  static bool get isSupported => !kIsWeb && Platform.isAndroid;

  static Future<void> initialize() async {
    if (!isSupported) return;
    await Workmanager().initialize(backgroundSyncDispatcher);
  }

  static Future<void> enable() async {
    if (!isSupported) return;
    // 制約を変えても確実に反映されるよう、登録し直す
    await Workmanager().cancelByUniqueName(_taskUniqueName);
    await Workmanager().registerPeriodicTask(
      _taskUniqueName,
      _taskName,
      // WorkManager の最短間隔。Wi-Fi 接続中のみ実行される
      frequency: const Duration(minutes: 15),
      constraints: Constraints(
        networkType: NetworkType.unmetered,
        requiresBatteryNotLow: true,
      ),
    );
  }

  static Future<void> disable() async {
    if (!isSupported) return;
    await Workmanager().cancelByUniqueName(_taskUniqueName);
  }
}
