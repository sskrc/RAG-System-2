import 'dart:io';

import 'package:connectivity_plus/connectivity_plus.dart';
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
  })  : _api = api ?? _connect,
        _originFile = originFile ?? ((asset) => asset.originFile);

  final ApiClient Function(SyncConfig config) _api;
  final Future<File?> Function(AssetEntity asset) _originFile;

  static ApiClient _connect(SyncConfig config) => ApiClient(
        baseUrl: config.serverUrl,
        sessionCookie: config.sessionCookie,
      );

  static const int _chunkSize = 4 * 1024 * 1024;
  static const int _chunkThreshold = 8 * 1024 * 1024;
  static const int _pageSize = 100;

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
  /// same asset id, creation time and size (PA-174). Only the assets whose
  /// record already agrees on the first two are asked for their size, all
  /// of them at once.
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
    final sizes = await Future.wait(candidates.map((a) => a.fileSize));
    return {
      for (var i = 0; i < candidates.length; i++)
        if (store.matches(
          candidates[i].id,
          server: server,
          created: createdSecond(candidates[i]),
          localSize: sizes[i],
        ))
          candidates[i].id,
    };
  }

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

    SyncStore? store;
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
          final synced = await syncedAssetIds(store, server.key, assets);
          for (final asset in assets) {
            if (cancelled()) break;
            if (!seenThisRun.add(asset.id) || synced.contains(asset.id)) {
              outcome.skipped++;
              outcome.processed++;
              continue;
            }
            await _syncOne(api, config, server, folders, store, asset, outcome,
                report);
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
    } on _SyncAbort catch (e) {
      await store?.flush();
      return fail(e.message, e.reason);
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

    SyncStore? store;
    try {
      final preflightError = await _preflight(config);
      if (preflightError != null) return fail(preflightError);

      final api = _api(config);
      final server = await _checkServer(api, config);
      final folders = RemoteFolderCache(config.destinationIno, api.listChildren);
      store = await SyncStore.open();
      outcome.total = assets.length;
      report();

      final synced = await syncedAssetIds(store, server.key, assets);
      for (final asset in assets) {
        if (cancelled()) break;
        if (synced.contains(asset.id)) {
          outcome.skipped++;
          outcome.processed++;
          report();
          continue;
        }
        await _syncOne(
            api, config, server, folders, store, asset, outcome, report);
      }

      await store.flush();
      outcome.cancelled = cancelled();
      outcome.currentName = null;
      report();
      return outcome;
    } on _SyncAbort catch (e) {
      await store?.flush();
      return fail(e.message, e.reason);
    } catch (e) {
      return fail('アップロード中にエラーが発生しました: $e');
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
  Future<void> _syncOne(
    ApiClient api,
    SyncConfig config,
    ServerIdentity server,
    RemoteFolderCache folders,
    SyncStore store,
    AssetEntity asset,
    SyncOutcome outcome,
    void Function() report,
  ) async {
    try {
      final result =
          await _uploadAsset(api, config, folders, asset, onName: (name) {
        outcome.currentName = name;
        report();
      });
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
          modified: modifiedSecond(asset),
          path: result.path,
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
      outcome.failed++;
      _recordError(outcome, asset, e.toString());
    } catch (e) {
      outcome.failed++;
      _recordError(outcome, asset, e.toString());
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
    AssetEntity asset, {
    required void Function(String name) onName,
  }) async {
    final localSize = await asset.fileSize;
    final file = await _originFile(asset);
    if (file == null) {
      throw Exception('ファイル実体を取得できませんでした (iCloud 未ダウンロード等)');
    }
    try {
      return await _placeAsset(api, config, folders, asset, file, localSize,
          onName: onName);
    } finally {
      await releaseOriginFile(file);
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
    AssetEntity asset,
    File file,
    int localSize, {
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
        if (uuid == null || !await api.contentEquals(uuid, file)) {
          others.add(choice.name);
          continue;
        }
        return (inode: existing, uploaded: false, localSize: localSize, path: path);
      }
      try {
        final inode = await _send(api, config, path, choice.name, file, size);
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
  }

  Future<Inode> _send(
    ApiClient api,
    SyncConfig config,
    String relPath,
    String name,
    File file,
    int size,
  ) async {
    if (size <= _chunkThreshold) {
      return api.uploadFile(
        parentId: config.destinationIno,
        relPath: relPath,
        filename: name,
        file: file,
      );
    }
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
    return api.uploadFinish(
      uploadId: uploadId,
      filename: name,
      parentId: config.destinationIno,
      totalChunks: chunks,
      relPath: relPath,
    );
  }

  void _recordError(SyncOutcome outcome, AssetEntity asset, String message) {
    if (outcome.errors.length < 50) {
      outcome.errors.add('${asset.title ?? asset.id}: $message');
    }
  }
}
