import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:network_info_plus/network_info_plus.dart';
import 'package:photo_manager/photo_manager.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api_client.dart';
import 'sync_store.dart';

/// 同期の実行に必要な設定のスナップショット。
/// AppState が SharedPreferences に保存した値を読むため、
/// UI (フォアグラウンド) とバックグラウンドタスクのどちらからでも作れる。
class SyncConfig {
  final String serverUrl;
  final String? sessionCookie;
  final int destinationIno;
  final bool includeVideos;
  final List<String> deviceAlbumIds;
  final bool wifiOnly;
  final List<String> allowedSsids;
  final bool autoSync;

  const SyncConfig({
    required this.serverUrl,
    required this.sessionCookie,
    required this.destinationIno,
    required this.includeVideos,
    required this.deviceAlbumIds,
    required this.wifiOnly,
    required this.allowedSsids,
    required this.autoSync,
  });

  /// 実行に必要な設定 (サーバー URL と同期先) が無ければ null。
  static Future<SyncConfig?> fromPrefs() async {
    final prefs = await SharedPreferences.getInstance();
    final serverUrl = prefs.getString('serverUrl');
    final destinationIno = prefs.getInt('destinationIno');
    if (serverUrl == null || serverUrl.isEmpty || destinationIno == null) {
      return null;
    }
    return SyncConfig(
      serverUrl: serverUrl,
      sessionCookie: prefs.getString('sessionCookie'),
      destinationIno: destinationIno,
      includeVideos: prefs.getBool('includeVideos') ?? false,
      deviceAlbumIds: prefs.getStringList('deviceAlbumIds') ?? const [],
      wifiOnly: prefs.getBool('wifiOnly') ?? true,
      allowedSsids: prefs.getStringList('allowedSsids') ?? const [],
      autoSync: prefs.getBool('autoSync') ?? false,
    );
  }
}

enum SyncAbortReason { none, fatal, auth }

/// 1 回の同期の進捗と結果。
class SyncOutcome {
  int total = 0;
  int processed = 0;
  int uploaded = 0;
  int skipped = 0;
  int failed = 0;
  String? currentName;
  String? fatalError;
  SyncAbortReason abortReason = SyncAbortReason.none;
  bool cancelled = false;
  final List<String> errors = [];

  bool get ok => fatalError == null;
}

/// 端末フォトライブラリ → サーバーの差分アップロード本体。
/// フォアグラウンド (SyncService) とバックグラウンド (workmanager) の両方から使う。
class SyncEngine {
  static const int _chunkSize = 4 * 1024 * 1024;
  static const int _chunkThreshold = 8 * 1024 * 1024;
  static const int _pageSize = 100;

  /// 同期対象のアルバム一覧を解決する (CleanupService と共通のルール)。
  /// 選択が空なら「すべての写真」だけを返す。
  /// 撮影日時の古いものから順に返す (`getAssetListPaged` はこの並び順を引き継ぐ)。
  static Future<List<AssetPathEntity>> resolveTargetAlbums({
    required bool includeVideos,
    required List<String> albumIds,
  }) async {
    final type = includeVideos ? RequestType.common : RequestType.image;
    final filterOption = FilterOptionGroup(
      orders: const [OrderOption(type: OrderOptionType.createDate, asc: true)],
    );
    if (albumIds.isEmpty) {
      final paths = await PhotoManager.getAssetPathList(
        onlyAll: true,
        type: type,
        filterOption: filterOption,
      );
      return paths.isEmpty ? const [] : [paths.first];
    }
    final selected = albumIds.toSet();
    final paths = await PhotoManager.getAssetPathList(
      type: type,
      filterOption: filterOption,
    );
    return paths.where((p) => selected.contains(p.id)).toList();
  }

  /// 撮影日時が不明 (epoch) なら更新日時で代替する。
  static DateTime effectiveDate(AssetEntity asset) =>
      asset.createDateTime.year > 1971
          ? asset.createDateTime
          : asset.modifiedDateTime;

  /// 直近の同期が完了した日時 (一度も同期していなければ null)。
  static Future<DateTime?> lastSyncAt() async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString('lastSyncAt');
    return raw == null ? null : DateTime.tryParse(raw);
  }

  Future<SyncOutcome> run(
    SyncConfig config, {
    bool Function()? shouldCancel,
    void Function(SyncOutcome outcome)? onProgress,
  }) async {
    final outcome = SyncOutcome();
    bool cancelled() => shouldCancel?.call() ?? false;
    void report() => onProgress?.call(outcome);
    SyncOutcome fail(String message, [SyncAbortReason reason = SyncAbortReason.fatal]) {
      outcome.fatalError = message;
      outcome.abortReason = reason;
      outcome.currentName = null;
      report();
      return outcome;
    }

    try {
      final preflightError = await _preflight(config);
      if (preflightError != null) return fail(preflightError);

      final api = ApiClient(
        baseUrl: config.serverUrl,
        sessionCookie: config.sessionCookie,
      );
      final store = await SyncStore.open();
      final targets = await resolveTargetAlbums(
        includeVideos: config.includeVideos,
        albumIds: config.deviceAlbumIds,
      );
      if (config.deviceAlbumIds.isNotEmpty && targets.isEmpty) {
        return fail('選択した端末フォルダが見つかりません。設定から選び直してください');
      }
      if (targets.isEmpty) {
        report();
        return outcome;
      }

      var count = 0;
      for (final album in targets) {
        count += await album.assetCountAsync;
      }
      outcome.total = count;
      report();

      // 複数アルバムに重複して属するアセットは一度だけ処理する
      final seenThisRun = <String>{};
      for (final album in targets) {
        if (cancelled()) break;
        for (var page = 0;; page++) {
          if (cancelled()) break;
          final assets =
              await album.getAssetListPaged(page: page, size: _pageSize);
          if (assets.isEmpty) break;
          for (final asset in assets) {
            if (cancelled()) break;
            if (!seenThisRun.add(asset.id) || store.contains(asset.id)) {
              outcome.skipped++;
              outcome.processed++;
              continue;
            }
            final ok = await _syncOne(api, config, store, asset, outcome, report);
            if (!ok) {
              await store.flush();
              return fail(
                  'セッションが切れました。再ログインしてください', SyncAbortReason.auth);
            }
          }
        }
      }

      await store.flush();
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString('lastSyncAt', DateTime.now().toIso8601String());
      outcome.cancelled = cancelled();
      outcome.currentName = null;
      report();
      return outcome;
    } catch (e) {
      return fail('同期中にエラーが発生しました: $e');
    }
  }

  /// 同期モードとは別に、ユーザーが明示的に選択したアセットだけをアップロードする。
  /// 同期履歴 (SyncStore) に記録済みのものはスキップし、アップロードに成功した
  /// ものは履歴へ記録する (次回以降チェックマーク表示・差分同期のスキップ対象になる)。
  /// lastSyncAt は更新しない (「同期」の実行記録ではないため)。
  Future<SyncOutcome> uploadAssets(
    SyncConfig config,
    List<AssetEntity> assets, {
    bool Function()? shouldCancel,
    void Function(SyncOutcome outcome)? onProgress,
  }) async {
    final outcome = SyncOutcome();
    bool cancelled() => shouldCancel?.call() ?? false;
    void report() => onProgress?.call(outcome);
    SyncOutcome fail(String message,
        [SyncAbortReason reason = SyncAbortReason.fatal]) {
      outcome.fatalError = message;
      outcome.abortReason = reason;
      outcome.currentName = null;
      report();
      return outcome;
    }

    try {
      final preflightError = await _preflight(config);
      if (preflightError != null) return fail(preflightError);

      final api = ApiClient(
        baseUrl: config.serverUrl,
        sessionCookie: config.sessionCookie,
      );
      final store = await SyncStore.open();
      outcome.total = assets.length;
      report();

      for (final asset in assets) {
        if (cancelled()) break;
        if (store.contains(asset.id)) {
          outcome.skipped++;
          outcome.processed++;
          report();
          continue;
        }
        final ok = await _syncOne(api, config, store, asset, outcome, report);
        if (!ok) {
          await store.flush();
          return fail(
              'セッションが切れました。再ログインしてください', SyncAbortReason.auth);
        }
      }

      await store.flush();
      outcome.cancelled = cancelled();
      outcome.currentName = null;
      report();
      return outcome;
    } catch (e) {
      return fail('アップロード中にエラーが発生しました: $e');
    }
  }

  /// Wi-Fi 制約と写真ライブラリ権限を確認し、問題があればエラーメッセージを返す。
  Future<String?> _preflight(SyncConfig config) async {
    if (config.wifiOnly) {
      final results = await Connectivity().checkConnectivity();
      final onWifi = results.contains(ConnectivityResult.wifi) ||
          results.contains(ConnectivityResult.ethernet);
      if (!onWifi) {
        return 'Wi-Fi 接続時のみ同期する設定です (現在 Wi-Fi 未接続)';
      }
      if (config.allowedSsids.isNotEmpty) {
        // SSID の取得には位置情報の権限が必要 (Android)
        final raw = await NetworkInfo().getWifiName();
        final ssid = raw?.replaceAll('"', '') ?? '';
        if (ssid.isEmpty) {
          return 'Wi-Fi 名 (SSID) を取得できません。位置情報の権限と位置情報サービスを確認してください';
        }
        if (!config.allowedSsids.contains(ssid)) {
          return '接続中の Wi-Fi「$ssid」は同期対象に設定されていません';
        }
      }
    }
    final permission = await PhotoManager.requestPermissionExtend();
    if (!permission.hasAccess) {
      return '写真ライブラリへのアクセスが許可されていません';
    }
    return null;
  }

  /// 1 アセットをアップロードして outcome と store を更新する。
  /// 認証切れ (再試行不能) のときだけ false を返す。
  Future<bool> _syncOne(
    ApiClient api,
    SyncConfig config,
    SyncStore store,
    AssetEntity asset,
    SyncOutcome outcome,
    void Function() report,
  ) async {
    final assetDate = effectiveDate(asset);
    try {
      final remotePath = await _uploadAsset(api, config, asset, onName: (name) {
        outcome.currentName = name;
        report();
      });
      await store.markSynced(asset.id, remotePath, assetDate: assetDate);
      outcome.uploaded++;
    } on ApiException catch (e) {
      if (e.isConflict) {
        // 同名ファイルが既にサーバーにある → 同期済みとみなす
        await store.markSynced(asset.id, '(既存)', assetDate: assetDate);
        outcome.skipped++;
      } else if (e.isAuthError) {
        return false;
      } else {
        outcome.failed++;
        _recordError(outcome, asset, e.toString());
      }
    } catch (e) {
      outcome.failed++;
      _recordError(outcome, asset, e.toString());
    }
    outcome.processed++;
    report();
    return true;
  }

  Future<String> _uploadAsset(
    ApiClient api,
    SyncConfig config,
    AssetEntity asset, {
    required void Function(String name) onName,
  }) async {
    final file = await asset.originFile;
    if (file == null) {
      throw Exception('ファイル実体を取得できませんでした (iCloud 未ダウンロード等)');
    }
    var name = await asset.titleAsync;
    if (name.isEmpty) name = file.uri.pathSegments.last;
    name = name.replaceAll(RegExp(r'[/\\]'), '_');

    final date = effectiveDate(asset);
    final yyyy = date.year.toString().padLeft(4, '0');
    final mm = date.month.toString().padLeft(2, '0');
    final relPath = '$yyyy/$mm/$name';

    onName(name);

    final size = await file.length();
    if (size <= _chunkThreshold) {
      await api.uploadFile(
        parentId: config.destinationIno,
        relPath: relPath,
        filename: name,
        file: file,
      );
    } else {
      final uploadId = await api.uploadInit(
        filename: name,
        parentId: config.destinationIno,
        relPath: relPath,
      );
      final raf = await file.open();
      var chunks = 0;
      try {
        while (true) {
          final bytes = await raf.read(_chunkSize);
          if (bytes.isEmpty) break;
          await api.uploadChunk(uploadId, chunks, bytes);
          chunks++;
        }
      } finally {
        await raf.close();
      }
      await api.uploadFinish(
        uploadId: uploadId,
        filename: name,
        parentId: config.destinationIno,
        totalChunks: chunks,
        relPath: relPath,
      );
    }
    return relPath;
  }

  void _recordError(SyncOutcome outcome, AssetEntity asset, String message) {
    if (outcome.errors.length < 50) {
      outcome.errors.add('${asset.title ?? asset.id}: $message');
    }
  }
}
