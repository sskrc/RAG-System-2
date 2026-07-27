import 'package:flutter/foundation.dart';

import '../state/app_state.dart';
import 'cleanup_service.dart';
import 'sync_engine.dart';

enum SyncPhase { idle, preparing, running, done, cancelled, error }

/// フォアグラウンド同期の UI 向けラッパー。
/// 実際のアップロードは SyncEngine が行い、ここでは進捗の公開と
/// 同期完了後の端末クリーンアップ (設定時) を担当する。
class SyncService extends ChangeNotifier {
  final AppState app;

  SyncService(this.app);

  SyncPhase phase = SyncPhase.idle;
  int total = 0;
  int processed = 0;
  int uploaded = 0;
  int skipped = 0;
  int failed = 0;
  String? currentName;
  String? fatalError;
  String? cleanupSummary;
  final List<String> errors = [];

  bool _cancelRequested = false;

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
    errors
      ..clear()
      ..addAll(outcome.errors);
    notifyListeners();
  }

  Future<void> start() async {
    if (running) return;

    phase = SyncPhase.preparing;
    _cancelRequested = false;
    total = processed = uploaded = skipped = failed = 0;
    errors.clear();
    fatalError = null;
    currentName = null;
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
      onProgress: _apply,
    );
    _apply(outcome);

    if (outcome.abortReason == SyncAbortReason.auth) {
      app.markSessionExpired();
    }
    phase = !outcome.ok
        ? SyncPhase.error
        : outcome.cancelled
            ? SyncPhase.cancelled
            : SyncPhase.done;
    notifyListeners();

    // 同期が正常に終わったら、設定に応じて端末側の古い写真を整理する
    if (phase == SyncPhase.done && app.cleanupMode != CleanupMode.none) {
      final result = await CleanupService.run(
        mode: app.cleanupMode,
        keepDays: app.cleanupKeepDays,
        minFreeGb: app.cleanupMinFreeGb,
        includeVideos: app.includeVideos,
        albumIds: app.deviceAlbumIds,
      );
      cleanupSummary = result.message;
      notifyListeners();
    }
  }
}
