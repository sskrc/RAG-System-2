import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:workmanager/workmanager.dart';

import 'sync_engine.dart';
import 'sync_notification_service.dart';

const _taskUniqueName = 'rag-photo-auto-sync';
const _taskName = 'photoAutoSync';

/// WorkManager の周期タスクの最短間隔 (Android の OS 制約)。
const minBackgroundIntervalSeconds = 15 * 60;

/// バックグラウンド isolate のエントリポイント。
/// Wi-Fi (非従量) 接続などの制約を満たしたときに WorkManager から呼ばれる。
@pragma('vm:entry-point')
void backgroundSyncDispatcher() {
  Workmanager().executeTask((task, inputData) async {
    final config = await SyncConfig.fromPrefs();
    if (config == null || !config.autoSync) return true;
    final outcome = await SyncEngine().run(
      config,
      onProgress: (o) => SyncNotificationService.showProgress(
        processed: o.processed,
        total: o.total,
        currentName: o.currentName,
      ),
    );
    await SyncNotificationService.showResult(
      title: outcome.ok
          ? (outcome.cancelled ? '同期をキャンセルしました' : '同期が完了しました')
          : '同期に失敗しました',
      body: outcome.ok
          ? 'アップロード: ${outcome.uploaded}件  '
              'スキップ: ${outcome.skipped}件  '
              '失敗: ${outcome.failed}件'
          : (outcome.fatalError ?? ''),
    );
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

  static Future<void> enable({int intervalSeconds = minBackgroundIntervalSeconds}) async {
    if (!isSupported) return;
    // WorkManager (Android) は周期タスクを 15 分未満にできないため、それ未満は
    // 15 分に切り上げる。それより短い間隔で同期したい場合はアプリを開いている間の
    // フォアグラウンド自動同期 (ForegroundAutoSync) が秒単位の間隔に対応する。
    final seconds = intervalSeconds < minBackgroundIntervalSeconds
        ? minBackgroundIntervalSeconds
        : intervalSeconds;
    // 制約を変えても確実に反映されるよう、登録し直す
    await Workmanager().cancelByUniqueName(_taskUniqueName);
    await Workmanager().registerPeriodicTask(
      _taskUniqueName,
      _taskName,
      frequency: Duration(seconds: seconds),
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
