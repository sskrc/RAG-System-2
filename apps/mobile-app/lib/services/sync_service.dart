import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../state/app_state.dart';
import 'cleanup_service.dart';
import 'progress_throttle.dart';
import 'sync_engine.dart';
import 'sync_notification_service.dart';
import 'sync_store.dart';

enum SyncPhase { idle, preparing, running, done, cancelled, error }

/// フォアグラウンド同期の UI 向けラッパー。
/// 実際のアップロードは SyncEngine が行い、ここでは進捗の公開と
/// 同期完了後の端末クリーンアップ (設定時) を担当する。
///
/// 自動同期がオンの間、アプリがフォアグラウンドにある間は
/// `app.autoSyncIntervalSeconds` で設定した間隔 (秒単位) で自動的に start() を
/// 呼ぶ。アプリを閉じている間は Android の WorkManager (background_sync.dart、
/// OS 制約で最短 15 分) が代わりに担当する。
class SyncService extends ChangeNotifier with WidgetsBindingObserver {
  final AppState app;

  SyncService(this.app) {
    WidgetsBinding.instance.addObserver(this);
    app.addListener(_rescheduleAutoSync);
    _rescheduleAutoSync();
    refreshSyncMeta();
  }

  Timer? _autoTimer;
  bool _foreground = true;

  /// 直近の同期完了日時とそのとき送れなかった件数、および同期済みの中で一番新しい撮影日時。
  DateTime? lastSyncAt;
  int lastSyncFailed = 0;
  DateTime? newestSyncedPhotoDate;

  /// sync_state.json / SharedPreferences から表示用の値を読み直す。
  /// バックグラウンド同期 (別 isolate) の結果もここで反映される。
  ///
  /// [reload] on coming back to the app: SharedPreferences keeps its values in
  /// the isolate, and does not see what the background sync wrote meanwhile.
  Future<void> refreshSyncMeta({bool reload = false}) async {
    if (reload) await (await SharedPreferences.getInstance()).reload();
    final at = await SyncEngine.lastSyncAt();
    final failedThen = await SyncEngine.lastSyncFailed();
    final store = await SyncStore.open();
    lastSyncAt = at;
    lastSyncFailed = failedThen;
    newestSyncedPhotoDate = store.newestSyncedDate(app.serverIdentity?.key);
    notifyListeners();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    _rescheduleAutoSync();
    if (_foreground) refreshSyncMeta(reload: true);
  }

  void _rescheduleAutoSync() {
    _autoTimer?.cancel();
    _autoTimer = null;
    // ログアウトした後は回さない: 同期先は残っても、送るセッションが無い
    // (github-issues-2-13-2026-11-24.md A18)。
    if (app.status != AuthStatus.ready ||
        !app.autoSync ||
        !_foreground ||
        app.destinationIno == null) {
      return;
    }
    _autoTimer = Timer.periodic(
      Duration(seconds: app.autoSyncIntervalSeconds),
      (_) {
        if (!running) start();
      },
    );
  }

  @override
  void dispose() {
    _disposed = true;
    _screen.stop();
    _notification.stop();
    _autoTimer?.cancel();
    app.removeListener(_rescheduleAutoSync);
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  SyncPhase phase = SyncPhase.idle;
  int total = 0;
  int processed = 0;
  int uploaded = 0;
  int skipped = 0;
  int failed = 0;
  String? currentName;
  String? fatalError;
  String? notice;
  String? cleanupSummary;
  final List<String> errors = [];

  bool _cancelRequested = false;
  bool _disposed = false;

  final _screen = ProgressThrottle(const Duration(milliseconds: 200));
  final _notification =
      ProgressThrottle(SyncNotificationService.progressInterval);

  bool get running =>
      phase == SyncPhase.preparing || phase == SyncPhase.running;

  void cancel() {
    _cancelRequested = true;
  }

  void _apply(SyncOutcome outcome) {
    total = outcome.total;
    processed = outcome.processed;
    uploaded = outcome.uploaded;
    skipped = outcome.skipped;
    failed = outcome.failed;
    currentName = outcome.currentName;
    fatalError = outcome.fatalError;
    notice = outcome.notice;
    errors
      ..clear()
      ..addAll(outcome.errors);
    notifyListeners();
  }

  void _progress(SyncOutcome outcome) {
    if (_disposed) return;
    _screen(() => _apply(outcome));
    _notification(() => SyncNotificationService.showProgress(
          processed: outcome.processed,
          total: outcome.total,
          currentName: outcome.currentName,
        ));
  }

  Future<void> start() async {
    if (running) return;

    phase = SyncPhase.preparing;
    _cancelRequested = false;
    total = processed = uploaded = skipped = failed = 0;
    errors.clear();
    fatalError = null;
    currentName = null;
    notice = null;
    cleanupSummary = null;
    notifyListeners();

    final config = await SyncConfig.fromPrefs();
    if (config == null) {
      fatalError = app.destinationIno == null
          ? '同期先フォルダが未設定です (設定タブから選択してください)'
          : 'サーバーに接続していません';
      phase = SyncPhase.error;
      notifyListeners();
      return;
    }

    phase = SyncPhase.running;
    notifyListeners();

    final outcome = await SyncEngine().run(
      config,
      shouldCancel: () => _cancelRequested,
      onProgress: _progress,
    );
    _screen.stop();
    _notification.stop();
    _apply(outcome);

    if (outcome.abortReason == SyncAbortReason.auth) {
      app.markSessionExpired();
    } else if (outcome.abortReason == SyncAbortReason.destination) {
      await app.clearDestination();
    }
    phase = !outcome.ok
        ? SyncPhase.error
        : outcome.cancelled
            ? SyncPhase.cancelled
            : SyncPhase.done;
    notifyListeners();
    await refreshSyncMeta();
    await SyncNotificationService.showResult(outcome);

    // 同期が正常に終わったら、設定に応じて端末側の古い写真を整理する
    if (phase == SyncPhase.done && app.cleanupMode != CleanupMode.none) {
      final result = await CleanupService.run(
        api: app.api,
        server: app.serverIdentity,
        mode: app.cleanupMode,
        keepDays: app.cleanupKeepDays,
        minFreeGb: app.cleanupMinFreeGb,
        includeVideos: app.includeVideos,
        albumScope: app.albumScope,
        albumIds: app.deviceAlbumIds,
      );
      cleanupSummary = result.message;
      notifyListeners();
    }
  }
}
