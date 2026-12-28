import 'dart:async';
import 'dart:io';
import 'dart:math' as math;

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:dio/dio.dart' show CancelToken;
import 'package:flutter/foundation.dart';
import 'package:network_info_plus/network_info_plus.dart';
import 'package:photo_manager/photo_manager.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../models/inode.dart';
import '../models/server_identity.dart';
import 'api_client.dart';
import 'app_settings.dart';
import 'remote_folder.dart';
import 'session_store.dart';
import 'sync_store.dart';
import 'upload_lanes.dart';

/// 同期の実行に必要な設定のスナップショット。
/// AppState が SharedPreferences に保存した値を読むため、
/// UI (フォアグラウンド) とバックグラウンドタスクのどちらからでも作れる。
class SyncConfig {
  final String serverUrl;
  final String? sessionCookie;
  final int destinationIno;

  /// `ServerIdentity.key` of the server the destination was picked on.
  final String destinationServer;
  final bool includeVideos;
  final AlbumScope albumScope;
  final List<String> deviceAlbumIds;
  final bool wifiOnly;
  final List<String> allowedSsids;
  final bool autoSync;

  const SyncConfig({
    required this.serverUrl,
    required this.sessionCookie,
    required this.destinationIno,
    required this.destinationServer,
    required this.includeVideos,
    required this.albumScope,
    required this.deviceAlbumIds,
    required this.wifiOnly,
    required this.allowedSsids,
    required this.autoSync,
  });

  /// 実行に必要な設定 (サーバー URL と同期先) が無ければ null。
  /// どのサーバーで選んだか分からない同期先 (PA-173 より前の設定) も未設定と同じ。
  static Future<SyncConfig?> fromPrefs() async {
    final prefs = await SharedPreferences.getInstance();
    final serverUrl = AppSettings.serverUrl.read(prefs);
    final destinationIno = AppSettings.destinationIno.read(prefs);
    final destinationServer = AppSettings.destinationServer.read(prefs);
    if (serverUrl == null ||
        serverUrl.isEmpty ||
        destinationIno == null ||
        destinationServer == null) {
      return null;
    }
    final deviceAlbumIds = AppSettings.deviceAlbumIds.read(prefs);
    return SyncConfig(
      serverUrl: serverUrl,
      sessionCookie: await SessionStore.read(),
      destinationIno: destinationIno,
      destinationServer: destinationServer,
      includeVideos: AppSettings.includeVideos.read(prefs),
      albumScope:
          AlbumScope.of(AppSettings.albumScope.read(prefs), deviceAlbumIds),
      deviceAlbumIds: deviceAlbumIds,
      wifiOnly: AppSettings.wifiOnly.read(prefs),
      allowedSsids: AppSettings.allowedSsids.read(prefs),
      autoSync: AppSettings.autoSync.read(prefs),
    );
  }
}

enum SyncAbortReason {
  none,
  fatal,
  auth,

  /// The destination was picked on another server, or on this one before its
  /// database was made anew (PA-173). The destination has to be picked again.
  destination,

  /// The server refused to write into the destination (403). Not a lost
  /// session: logging in again would not help (PA-182).
  forbidden,
}

/// Ends the run: nothing after this asset can succeed either.
class _SyncAbort implements Exception {
  const _SyncAbort(this.message, this.reason);

  final String message;
  final SyncAbortReason reason;
}

const _sessionExpired = 'セッションが切れました。再ログインしてください';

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

  /// Said beside the progress, not an error: why everything is checked again,
  /// or that some of the chosen albums are gone.
  String? notice;
  final List<String> errors = [];

  bool get ok => fatalError == null;
}

/// 端末フォトライブラリ → サーバーの差分アップロード本体。
/// フォアグラウンド (SyncService) とバックグラウンド (workmanager) の両方から使う。
class SyncEngine {
  SyncEngine({
    @visibleForTesting ApiClient Function(SyncConfig config)? api,
    @visibleForTesting Future<File?> Function(AssetEntity asset)? originFile,
    @visibleForTesting bool? isIOS,
  })  : _api = api ?? _connect,
        _originFile = originFile ?? ((asset) => asset.originFile),
        _isIOS = isIOS ?? Platform.isIOS;

  final ApiClient Function(SyncConfig config) _api;
  final Future<File?> Function(AssetEntity asset) _originFile;
  final bool _isIOS;

  static ApiClient _connect(SyncConfig config) => ApiClient(
        baseUrl: config.serverUrl,
        sessionCookie: config.sessionCookie,
      );

  static const int _chunkSize = 4 * 1024 * 1024;
  static const int _chunkThreshold = 8 * 1024 * 1024;
  static const int _pageSize = 100;

  /// How many photos are sent at once. One after another, the wait for the
  /// server's answers came once per photo (performance-2026-12-26.md).
  @visibleForTesting
  static const int photosAtOnce = 3;

  /// How often a request under way looks whether the user has cancelled.
  static const Duration _cancelPoll = Duration(milliseconds: 200);

  /// 同期対象のアルバム一覧を解決する (CleanupService と共通のルール)。
  /// 「すべての写真」は [AlbumScope.all] のときだけ。選ばれていなければ空を返す。
  /// 撮影日時の古いものから順に返す (`getAssetListPaged` はこの並び順を引き継ぐ)。
  static Future<List<AssetPathEntity>> resolveTargetAlbums({
    required bool includeVideos,
    required AlbumScope scope,
    required List<String> albumIds,
  }) async {
    if (scope == AlbumScope.unset) return const [];
    final type = includeVideos ? RequestType.common : RequestType.image;
    final filterOption = FilterOptionGroup(
      orders: const [OrderOption(type: OrderOptionType.createDate, asc: true)],
    );
    if (scope == AlbumScope.all) {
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

  /// The creation time a [SyncRecord] keeps (0 when unknown).
  static int createdSecond(AssetEntity asset) => asset.createDateSecond ?? 0;

  /// The modification time a [SyncRecord] keeps (0 when unknown).
  static int modifiedSecond(AssetEntity asset) => asset.modifiedDateSecond ?? 0;

  /// The ids of [assets] that [store] has a matching record for on [server]:
  /// same asset id, creation time and size (PA-174). This is what the
  /// auto-delete goes by; whether a sync has to send an asset is
  /// [upToDateIds]. Only the assets whose record already agrees on the first
  /// two are asked for their size, [_pageSize] of them at once.
  static Future<Set<String>> syncedAssetIds(
    SyncStore store,
    String server,
    List<AssetEntity> assets,
  ) async {
    final candidates = [
      for (final asset in assets)
        if (store.candidate(asset.id,
                server: server, created: createdSecond(asset)) !=
            null)
          asset,
    ];
    final synced = <String>{};
    for (var i = 0; i < candidates.length; i += _pageSize) {
      final batch = candidates.sublist(
          i, math.min(i + _pageSize, candidates.length));
      final sizes = await Future.wait(batch.map((a) => a.fileSize));
      for (var j = 0; j < batch.length; j++) {
        if (store.matches(
          batch[j].id,
          server: server,
          created: createdSecond(batch[j]),
          localSize: sizes[j],
        )) {
          synced.add(batch[j].id);
        }
      }
    }
    return synced;
  }

  /// The ids of [assets] a sync leaves alone: recorded on [server] with the
  /// modification time the asset has now. An edit that keeps the size moves
  /// that time, so the size is asked for (a platform call per asset) only
  /// where neither the asset nor its record has one.
  static Future<Set<String>> upToDateIds(
    SyncStore store,
    String server,
    List<AssetEntity> assets,
  ) async {
    final unchanged = [
      for (final asset in assets)
        if (store.unchanged(asset.id,
            server: server,
            created: createdSecond(asset),
            modified: modifiedSecond(asset)))
          asset,
    ];
    final undated = [
      for (final asset in unchanged)
        if (modifiedSecond(asset) <= 0) asset,
    ];
    return {
      for (final asset in unchanged)
        if (modifiedSecond(asset) > 0) asset.id,
      if (undated.isNotEmpty) ...await syncedAssetIds(store, server, undated),
    };
  }

  /// 直近の同期が完了した日時 (一度も同期していなければ null)。
  static Future<DateTime?> lastSyncAt() async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString('lastSyncAt');
    return raw == null ? null : DateTime.tryParse(raw);
  }

  /// How many photos the sync of [lastSyncAt] could not send. The date alone
  /// read as if everything was on the server (feature-gaps-2026-12-28.md).
  static Future<int> lastSyncFailed() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getInt('lastSyncFailed') ?? 0;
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

    SyncStore? store;
    final lanes = UploadLanes(photosAtOnce);
    try {
      final preflightError = await _preflight(config);
      if (preflightError != null) return fail(preflightError);

      if (config.albumScope == AlbumScope.unset) {
        return fail('同期する端末フォルダが未設定です。設定タブから「すべての写真」かフォルダを選んでください');
      }

      final api = _api(config);
      final server = await _checkServer(api, config);
      final folders = RemoteFolderCache(config.destinationIno, api.listChildren);
      store = await SyncStore.open();
      final targets = await resolveTargetAlbums(
        includeVideos: config.includeVideos,
        scope: config.albumScope,
        albumIds: config.deviceAlbumIds,
      );
      if (config.albumScope == AlbumScope.selected && targets.isEmpty) {
        return fail('選択した端末フォルダが見つかりません。設定から選び直してください');
      }
      if (targets.isEmpty) {
        report();
        return outcome;
      }

      final missing = config.albumScope == AlbumScope.selected
          ? config.deviceAlbumIds.toSet().length - targets.length
          : 0;
      final notices = [
        if (store.rebuilding)
          '同期の記録を作り直しています。全件をサーバーのファイルと比べ、同じ中身のものは送り直しません',
        if (missing > 0) '選んだ端末フォルダのうち $missing 個が見つかりません',
      ];
      if (notices.isNotEmpty) outcome.notice = notices.join('\n');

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
          final synced = await upToDateIds(store, server.key, assets);
          for (final asset in assets) {
            if (cancelled()) break;
            if (!seenThisRun.add(asset.id) || synced.contains(asset.id)) {
              outcome.skipped++;
              outcome.processed++;
              continue;
            }
            final records = store;
            await lanes.start(() => _syncOne(api, config, server, folders,
                records, lanes, asset, outcome, report, cancelled));
          }
        }
      }

      await lanes.finish();
      await store.flush();
      outcome.cancelled = cancelled();
      if (!outcome.cancelled) {
        final prefs = await SharedPreferences.getInstance();
        await prefs.setInt('lastSyncFailed', outcome.failed);
        await prefs.setString('lastSyncAt', DateTime.now().toIso8601String());
      }
      outcome.currentName = null;
      report();
      return outcome;
    } on _SyncAbort catch (e) {
      await _keepRecords(store);
      return fail(e.message, e.reason);
    } catch (e) {
      await lanes.settle();
      await _keepRecords(store);
      return fail('同期中にエラーが発生しました: $e');
    }
  }

  /// 同期モードとは別に、ユーザーが明示的に選択したアセットだけをアップロードする。
  /// 同期履歴 (SyncStore) に記録済みのものはスキップし、アップロードに成功した
  /// ものは履歴へ記録する (次回以降チェックマーク表示・差分同期のスキップ対象になる)。
  /// lastSyncAt・lastSyncFailed は更新しない (「同期」の実行記録ではないため)。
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

    SyncStore? store;
    final lanes = UploadLanes(photosAtOnce);
    try {
      final preflightError = await _preflight(config);
      if (preflightError != null) return fail(preflightError);

      final api = _api(config);
      final server = await _checkServer(api, config);
      final folders = RemoteFolderCache(config.destinationIno, api.listChildren);
      store = await SyncStore.open();
      outcome.total = assets.length;
      report();

      final synced = await upToDateIds(store, server.key, assets);
      for (final asset in assets) {
        if (cancelled()) break;
        if (synced.contains(asset.id)) {
          outcome.skipped++;
          outcome.processed++;
          report();
          continue;
        }
        final records = store;
        await lanes.start(() => _syncOne(api, config, server, folders, records,
            lanes, asset, outcome, report, cancelled));
      }

      await lanes.finish();
      await store.flush();
      outcome.cancelled = cancelled();
      outcome.currentName = null;
      report();
      return outcome;
    } on _SyncAbort catch (e) {
      await _keepRecords(store);
      return fail(e.message, e.reason);
    } catch (e) {
      await lanes.settle();
      await _keepRecords(store);
      return fail('アップロード中にエラーが発生しました: $e');
    }
  }

  /// Writes what a run that ends in an error has recorded so far. That this
  /// fails too does not replace the error the run ended with.
  static Future<void> _keepRecords(SyncStore? store) async {
    try {
      await store?.flush();
    } catch (e) {
      debugPrint('同期の記録を書けませんでした: $e');
    }
  }

  /// Who the server says we are, and whether the destination was picked on
  /// this server: an ino from another server, or from before its database
  /// was made anew, is some other folder here (PA-173).
  Future<ServerIdentity> _checkServer(ApiClient api, SyncConfig config) async {
    final ServerIdentity server;
    try {
      server = await api.serverIdentity(await api.userInfo());
    } on ApiException catch (e) {
      if (e.isAuthError) {
        throw const _SyncAbort(_sessionExpired, SyncAbortReason.auth);
      }
      rethrow;
    }
    if (server.key != config.destinationServer) {
      throw const _SyncAbort(
        '同期先フォルダは別のサーバー (または作り直す前のサーバー) で選んだものです。'
        '設定タブから選び直してください',
        SyncAbortReason.destination,
      );
    }
    return server;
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

  /// 1 アセットをアップロードして (またはサーバーに既にあると確かめて) 記録する。
  /// Throws [_SyncAbort] when the rest of the run cannot succeed either.
  /// Cancelled in the middle, or stopped because another one threw that, it
  /// leaves the asset neither recorded nor counted.
  Future<void> _syncOne(
    ApiClient api,
    SyncConfig config,
    ServerIdentity server,
    RemoteFolderCache folders,
    SyncStore store,
    UploadLanes lanes,
    AssetEntity asset,
    SyncOutcome outcome,
    void Function() report,
    bool Function() cancelled,
  ) async {
    final cancel = CancelToken();
    final poll = Timer.periodic(_cancelPoll, (timer) {
      if (!cancelled() && !lanes.stopped) return;
      timer.cancel();
      cancel.cancel();
    });
    try {
      // The other isolate, or a manual upload, may have sent it since the page
      // was looked at.
      await store.refresh();
      if ((await upToDateIds(store, server.key, [asset])).isNotEmpty) {
        outcome.skipped++;
        outcome.processed++;
        report();
        return;
      }
      final result = await _uploadAsset(api, config, folders, lanes, asset, cancel,
          onName: (name) {
        outcome.currentName = name;
        report();
      });
      await store.refresh();
      final earlier = store.candidate(asset.id,
          server: server.key, created: createdSecond(asset));
      final modified = modifiedSecond(asset);
      await store.markSynced(
        asset.id,
        SyncRecord(
          server: server.key,
          ino: result.inode.id,
          size: result.inode.size,
          mtime: result.inode.mtime,
          ctime: result.inode.ctime,
          localSize: result.localSize,
          created: createdSecond(asset),
          modified: modified,
          path: result.path,
          edited: _isIOS &&
              earlier != null &&
              (earlier.edited || modified <= 0 || earlier.modified != modified),
        ),
      );
      if (result.uploaded) {
        outcome.uploaded++;
      } else {
        outcome.skipped++;
      }
    } on ApiException catch (e) {
      if (e.isAuthError) {
        throw const _SyncAbort(_sessionExpired, SyncAbortReason.auth);
      }
      if (e.isForbidden) {
        throw const _SyncAbort(
          '同期先フォルダに書き込む権限がありません。設定タブから書き込めるフォルダを選んでください',
          SyncAbortReason.forbidden,
        );
      }
      if (cancel.isCancelled) return;
      outcome.failed++;
      _recordError(outcome, asset, e.toString());
    } catch (e) {
      if (cancel.isCancelled) return;
      outcome.failed++;
      _recordError(outcome, asset, e.toString());
    } finally {
      poll.cancel();
    }
    outcome.processed++;
    report();
  }

  /// Sends the asset to `<年>/<月>/<名前>` under the destination, or finds it
  /// there already: a file of the same name and size (PA-157, see
  /// [chooseRemoteName]) that holds the same bytes. Returns the server's inode of the file.
  Future<({Inode inode, bool uploaded, int localSize, String path})>
      _uploadAsset(
    ApiClient api,
    SyncConfig config,
    RemoteFolderCache folders,
    UploadLanes lanes,
    AssetEntity asset,
    CancelToken cancel, {
    required void Function(String name) onName,
  }) async {
    final localSize = await asset.fileSize;
    final file = await _originFile(asset);
    if (file == null) {
      throw Exception('ファイル実体を取得できませんでした (iCloud 未ダウンロード等)');
    }
    try {
      return await _placeAsset(
          api, config, folders, lanes, asset, file, localSize, cancel,
          onName: onName);
    } finally {
      await releaseOriginFile(file, isIOS: _isIOS);
    }
  }

  /// Removes what `AssetEntity.originFile` handed out, where that is a copy.
  /// On iOS it is one the plugin writes into the app's container for each
  /// call, and nothing else removes it: every synced photo stayed there, the
  /// first sync filling the phone (PA-172). On Android it is the photo itself.
  @visibleForTesting
  static Future<void> releaseOriginFile(File file, {bool? isIOS}) async {
    if (!(isIOS ?? Platform.isIOS)) return;
    try {
      await file.delete();
    } on FileSystemException {
      // Already gone.
    }
  }

  Future<({Inode inode, bool uploaded, int localSize, String path})>
      _placeAsset(
    ApiClient api,
    SyncConfig config,
    RemoteFolderCache folders,
    UploadLanes lanes,
    AssetEntity asset,
    File file,
    int localSize,
    CancelToken cancel, {
    required void Function(String name) onName,
  }) async {
    var name = await asset.titleAsync;
    if (name.isEmpty) name = file.uri.pathSegments.last;
    name = name.replaceAll(RegExp(r'[/\\]'), '_');

    final date = effectiveDate(asset);
    final yyyy = date.year.toString().padLeft(4, '0');
    final mm = date.month.toString().padLeft(2, '0');
    final relDir = '$yyyy/$mm';

    onName(name);

    final size = await file.length();
    // Photos of one name in one folder choose theirs one after another:
    // together they would all choose the first free one.
    return lanes.inTurn('$relDir/$name', () async {
      // A 409 means a file took the chosen name after the folder was listed
      // (another phone syncing into the same folder): list again, choose again.
      final others = <String>{};
      for (var attempt = 0; attempt < 3;) {
        final taken = await folders.entries(relDir);
        final choice = chooseRemoteName(name, size, taken, others: others);
        final path = '$relDir/${choice.name}';
        final existing = choice.existing;
        if (existing != null) {
          // The times recorded are the listing's, from before the comparison:
          // a write since then shows at the auto-delete (SE-50).
          final uuid = existing.fileUuid;
          if (uuid == null || !await _sameBytes(api, uuid, file, cancel)) {
            others.add(choice.name);
            continue;
          }
          return (inode: existing, uploaded: false, localSize: localSize, path: path);
        }
        try {
          final inode = await _send(
              api, config, path, choice.name, file, size, cancel);
          if (!inode.isFile || inode.size != size) {
            throw Exception(
                'サーバーのファイルの大きさ (${inode.size}) が送った大きさ ($size) と違います');
          }
          taken[choice.name] = inode;
          return (inode: inode, uploaded: true, localSize: localSize, path: path);
        } on ApiException catch (e) {
          if (!e.isConflict) rethrow;
          folders.invalidate();
          attempt++;
        }
      }
      throw Exception('同じ名前のファイルが続けて作られたため送れませんでした');
    });
  }

  /// [ApiClient.contentEquals], stopped by [cancel]. The comparison cancels
  /// its own token when it finds a difference, and the upload that follows
  /// still needs [cancel].
  static Future<bool> _sameBytes(
      ApiClient api, String uuid, File file, CancelToken cancel) async {
    final reading = CancelToken();
    unawaited(cancel.whenCancel.then((_) => reading.cancel()));
    final same = await api.contentEquals(uuid, file, cancel: reading);
    _stopIfCancelled(cancel);
    return same;
  }

  static void _stopIfCancelled(CancelToken cancel) {
    final error = cancel.cancelError;
    if (error != null) throw error;
  }

  Future<Inode> _send(
    ApiClient api,
    SyncConfig config,
    String relPath,
    String name,
    File file,
    int size,
    CancelToken cancel,
  ) async {
    _stopIfCancelled(cancel);
    if (size <= _chunkThreshold) {
      return api.uploadFile(
        parentId: config.destinationIno,
        relPath: relPath,
        filename: name,
        file: file,
        cancel: cancel,
      );
    }
    final uploadId = await api.uploadInit(
      filename: name,
      parentId: config.destinationIno,
      relPath: relPath,
    );
    try {
      final raf = await file.open();
      var chunks = 0;
      try {
        while (true) {
          _stopIfCancelled(cancel);
          final bytes = await raf.read(_chunkSize);
          if (bytes.isEmpty) break;
          await api.uploadChunk(uploadId, chunks, bytes, cancel: cancel);
          chunks++;
        }
      } finally {
        await raf.close();
      }
      _stopIfCancelled(cancel);
      // Not cancelled any more: the whole file is there, and the server puts
      // it in its place whether or not anybody waits for the answer.
      return await api.uploadFinish(
        uploadId: uploadId,
        filename: name,
        parentId: config.destinationIno,
        totalChunks: chunks,
        relPath: relPath,
      );
    } catch (_) {
      await _abandon(api, uploadId);
      rethrow;
    }
  }

  /// Tells the server to drop what a failed or cancelled upload has sent. The
  /// session ends by itself in time, so that this fails too is no matter (and
  /// after a refused finish it is already gone).
  static Future<void> _abandon(ApiClient api, String uploadId) async {
    try {
      await api.uploadAbort(uploadId);
    } catch (e) {
      debugPrint('送りかけのアップロードを片付けられませんでした: $e');
    }
  }

  void _recordError(SyncOutcome outcome, AssetEntity asset, String message) {
    if (outcome.errors.length < 50) {
      outcome.errors.add('${asset.title ?? asset.id}: $message');
    }
  }
}
