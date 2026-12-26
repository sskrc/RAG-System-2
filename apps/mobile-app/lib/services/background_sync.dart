import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:workmanager/workmanager.dart';

import 'progress_throttle.dart';
import 'sync_engine.dart';
import 'sync_notification_service.dart';

/// The background task's identifier. iOS has it twice more, where the
/// platform asks for it: Info.plist (`BGTaskSchedulerPermittedIdentifiers`)
/// and AppDelegate.swift (the periodic task's registration); a test holds
/// the three to one name (test/platform_test.dart).
const backgroundSyncTaskId = 'rag-photo-auto-sync';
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
    final throttle =
        ProgressThrottle(SyncNotificationService.progressInterval);
    final outcome = await SyncEngine().run(
      config,
      onProgress: (o) => throttle(() => SyncNotificationService.showProgress(
            processed: o.processed,
            total: o.total,
            currentName: o.currentName,
          )),
    );
    throttle.stop();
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
    // 認証切れ・同期先の不一致・書き込み権限なしは再試行しても回復しないので
    // 成功扱いで終える (次にアプリを開いたときに再ログイン・同期先の選び直し)
    return outcome.ok ||
        outcome.abortReason == SyncAbortReason.auth ||
        outcome.abortReason == SyncAbortReason.destination ||
        outcome.abortReason == SyncAbortReason.forbidden;
  });
}

/// Wi-Fi 接続時の自動同期 (アプリ非起動でも動く)。Android / iOS 対応。
///
/// - Android: WorkManager の周期タスク (OS 制約で最短 15 分間隔)
/// - iOS: BGAppRefreshTask。実行タイミングは OS が決める (充電中・Wi-Fi 接続時
///   など端末の状況を OS が学習して判断する) ため、間隔の指定はできない。
///   タスク識別子 ([backgroundSyncTaskId]) は Info.plist と AppDelegate.swift にも書いてある。
class BackgroundSync {
  static bool get isSupported =>
      !kIsWeb && (Platform.isAndroid || Platform.isIOS);

  /// 設定画面に表示する、自動同期の挙動説明 (プラットフォーム別)。
  static String get behaviorNote {
    if (isSupported && Platform.isIOS) {
      return 'アプリを開いている間は下の間隔で同期します。閉じている間も iOS が'
          '判断したタイミング (充電中・Wi-Fi 接続時に実行されやすい) で'
          'バックグラウンド同期されます。バックグラウンドの実行間隔は OS が'
          '決めるため指定できません';
    }
    if (isSupported) {
      return 'アプリを開いている間は下の間隔で、閉じている間も Wi-Fi 接続中は'
          'バックグラウンドで(OS の制約上 最短15分間隔)同期します';
    }
    return 'アプリを開いている間、下の間隔で自動的に同期します';
  }

  static Future<void> initialize() async {
    if (!isSupported) return;
    await Workmanager().initialize(backgroundSyncDispatcher);
  }

  static Future<void> enable({int intervalSeconds = minBackgroundIntervalSeconds}) async {
    if (!isSupported) return;
    // WorkManager (Android) は周期タスクを 15 分未満にできないため、それ未満は
    // 15 分に切り上げる。それより短い間隔で同期したい場合はアプリを開いている間の
    // フォアグラウンド自動同期 (ForegroundAutoSync) が秒単位の間隔に対応する。
    // iOS では BGAppRefreshTask の submit になり、interval や constraints は
    // 目安としてしか扱われない (実行タイミングは OS が決める)。
    final seconds = intervalSeconds < minBackgroundIntervalSeconds
        ? minBackgroundIntervalSeconds
        : intervalSeconds;
    // 制約を変えても確実に反映されるよう、登録し直す
    await Workmanager().cancelByUniqueName(backgroundSyncTaskId);
    await Workmanager().registerPeriodicTask(
      backgroundSyncTaskId,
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
    await Workmanager().cancelByUniqueName(backgroundSyncTaskId);
  }
}
