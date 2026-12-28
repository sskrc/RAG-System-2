import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

import 'sync_engine.dart';

/// 同期の進捗をシステム通知として表示する。
///
/// バックグラウンド同期 (workmanager) には UI が無いため、進捗を確認できる
/// 唯一の手段になる。フォアグラウンド同期でも同じ通知を出し、挙動を揃える。
class SyncNotificationService {
  static const _channelId = 'photo_sync';
  static const _channelName = '写真の同期';
  static const _notificationId = 1001;

  /// 進捗の通知を更新する間隔 (ProgressThrottle に渡す)。
  static const progressInterval = Duration(seconds: 1);

  static final _plugin = FlutterLocalNotificationsPlugin();
  static bool _initialized = false;

  static bool get _supported => !kIsWeb && (Platform.isAndroid || Platform.isIOS);

  static Future<void> _ensureInitialized() async {
    if (_initialized || !_supported) return;
    const androidInit = AndroidInitializationSettings('@mipmap/ic_launcher');
    const iosInit = DarwinInitializationSettings(
      requestAlertPermission: false,
      requestBadgePermission: false,
      requestSoundPermission: false,
    );
    await _plugin.initialize(
      settings: const InitializationSettings(android: androidInit, iOS: iosInit),
    );
    if (Platform.isAndroid) {
      await _plugin
          .resolvePlatformSpecificImplementation<
              AndroidFlutterLocalNotificationsPlugin>()
          ?.requestNotificationsPermission();
    } else if (Platform.isIOS) {
      await _plugin
          .resolvePlatformSpecificImplementation<
              IOSFlutterLocalNotificationsPlugin>()
          ?.requestPermissions(alert: true, badge: false, sound: false);
    }
    _initialized = true;
  }

  /// 同期の進捗を表示 (件数が未確定なら不定プログレス)。
  static Future<void> showProgress({
    required int processed,
    required int total,
    String? currentName,
  }) async {
    if (!_supported) return;
    await _ensureInitialized();
    final determinate = total > 0;
    final details = NotificationDetails(
      android: AndroidNotificationDetails(
        _channelId,
        _channelName,
        channelDescription: '写真の同期中に進捗を表示します',
        importance: Importance.low,
        priority: Priority.low,
        onlyAlertOnce: true,
        ongoing: true,
        autoCancel: false,
        showProgress: true,
        indeterminate: !determinate,
        maxProgress: determinate ? total : 0,
        progress: determinate ? processed : 0,
      ),
      iOS: const DarwinNotificationDetails(
        presentAlert: false,
        presentBadge: false,
        presentSound: false,
      ),
    );
    final body = determinate
        ? '$processed / $total 件処理中'
        : (currentName ?? '準備中…');
    await _plugin.show(
      id: _notificationId,
      title: '写真を同期しています',
      body: body,
      notificationDetails: details,
    );
  }

  /// What the notification says of [outcome], for the foreground sync and the
  /// background one alike. Photos that were not sent are in the title: it is
  /// all that shows of a folded notification (feature-gaps-2026-12-28.md).
  @visibleForTesting
  static ({String title, String body}) resultText(SyncOutcome outcome) {
    if (!outcome.ok) {
      return (title: '同期に失敗しました', body: outcome.fatalError ?? '');
    }
    return (
      title: outcome.cancelled
          ? '同期をキャンセルしました'
          : outcome.failed > 0
              ? '同期しましたが、${outcome.failed} 件は送れていません'
              : '同期が完了しました',
      body: 'アップロード: ${outcome.uploaded}件  '
          'スキップ: ${outcome.skipped}件  '
          '失敗: ${outcome.failed}件',
    );
  }

  /// 同期完了 (成功・キャンセル・エラー) を通知して進捗表示を終える。
  static Future<void> showResult(SyncOutcome outcome) async {
    if (!_supported) return;
    final (:title, :body) = resultText(outcome);
    await _ensureInitialized();
    const details = NotificationDetails(
      android: AndroidNotificationDetails(
        _channelId,
        _channelName,
        channelDescription: '写真の同期中に進捗を表示します',
        importance: Importance.defaultImportance,
        priority: Priority.defaultPriority,
        ongoing: false,
        autoCancel: true,
      ),
      iOS: DarwinNotificationDetails(),
    );
    await _plugin.show(
      id: _notificationId,
      title: title,
      body: body,
      notificationDetails: details,
    );
  }

  static Future<void> cancel() async {
    if (!_supported) return;
    await _plugin.cancel(id: _notificationId);
  }
}
