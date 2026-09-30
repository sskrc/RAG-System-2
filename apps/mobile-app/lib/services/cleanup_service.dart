import 'package:disk_space_2/disk_space_2.dart';
import 'package:photo_manager/photo_manager.dart';

import '../models/server_identity.dart';
import 'api_client.dart';
import 'sync_engine.dart';
import 'sync_store.dart';

enum CleanupMode { none, age, space }

CleanupMode cleanupModeFromName(String? name) {
  switch (name) {
    case 'age':
      return CleanupMode.age;
    case 'space':
      return CleanupMode.space;
    default:
      return CleanupMode.none;
  }
}

class CleanupResult {
  final int deletedCount;
  final String message;

  const CleanupResult(this.deletedCount, this.message);
}

/// 端末側の古い写真を削除して空き容量を確保する。
///
/// 安全策として **サーバーにあると確かめた写真だけ** が対象: SyncStore の記録が
/// いま接続しているサーバーのもので、写真の (asset id・大きさ・作成日時) と合い
/// (PA-157・PA-174)、そのうえ削除の直前にサーバーがその inode を同じ大きさの
/// ファイルとして持っていること。未同期・同期失敗の写真は決して削除しない。
/// 実際の削除は PhotoManager 経由で OS の確認ダイアログを伴う (フォアグラウンド専用)。
class CleanupService {
  /// How many records are checked against the server at once.
  static const int _verifyBatch = 8;

  static Future<CleanupResult> run({
    required ApiClient? api,
    required ServerIdentity? server,
    required CleanupMode mode,
    required int keepDays,
    required int minFreeGb,
    required bool includeVideos,
    required List<String> albumIds,
  }) async {
    if (mode == CleanupMode.none) {
      return const CleanupResult(0, '自動削除は無効です');
    }
    if (api == null || server == null) {
      return const CleanupResult(0, 'サーバーに接続していないため削除しません');
    }
    final permission = await PhotoManager.requestPermissionExtend();
    if (!permission.hasAccess) {
      return const CleanupResult(0, '写真ライブラリへのアクセスが許可されていません');
    }

    final store = await SyncStore.open();
    final targets = await SyncEngine.resolveTargetAlbums(
      includeVideos: includeVideos,
      albumIds: albumIds,
    );

    // 同期済みの写真だけを候補にし、古い順に並べる
    final seen = <String>{};
    final candidates = <AssetEntity>[];
    for (final album in targets) {
      for (var page = 0;; page++) {
        final assets = await album.getAssetListPaged(page: page, size: 200);
        if (assets.isEmpty) break;
        final fresh = [
          for (final asset in assets)
            if (seen.add(asset.id)) asset,
        ];
        final synced =
            await SyncEngine.syncedAssetIds(store, server.key, fresh);
        candidates.addAll(fresh.where((a) => synced.contains(a.id)));
      }
    }
    candidates.sort(
        (a, b) => SyncEngine.effectiveDate(a).compareTo(SyncEngine.effectiveDate(b)));

    final toDelete = <AssetEntity>[];
    try {
      if (mode == CleanupMode.age) {
        final cutoff = DateTime.now().subtract(Duration(days: keepDays));
        toDelete.addAll(await _onServer(
          api,
          store,
          candidates
              .where((a) => SyncEngine.effectiveDate(a).isBefore(cutoff))
              .toList(),
        ));
        if (toDelete.isEmpty) {
          return CleanupResult(0, '$keepDays 日より古い同期済み写真はありません');
        }
      } else {
        final freeMb = await DiskSpace.getFreeDiskSpace ?? -1;
        if (freeMb < 0) {
          return const CleanupResult(0, '空き容量を取得できませんでした');
        }
        var deficitMb = minFreeGb * 1024 - freeMb;
        if (deficitMb <= 0) {
          return CleanupResult(
              0, '空き容量は十分です (${(freeMb / 1024).toStringAsFixed(1)} GB)');
        }
        for (var i = 0; i < candidates.length && deficitMb > 0; i += _verifyBatch) {
          final batch = candidates.sublist(
              i, (i + _verifyBatch).clamp(0, candidates.length));
          for (final asset in await _onServer(api, store, batch)) {
            if (deficitMb <= 0) break;
            final file = await asset.originFile;
            final sizeMb = ((await file?.length()) ?? 0) / (1024 * 1024);
            toDelete.add(asset);
            deficitMb -= sizeMb;
          }
        }
        if (toDelete.isEmpty) {
          return const CleanupResult(0, '削除できる同期済み写真がありません');
        }
      }
    } catch (e) {
      return CleanupResult(0, 'サーバーに確かめられないため削除しませんでした: $e');
    }

    // OS (Android 11+ / iOS) の確認ダイアログが表示される
    final deletedIds = await PhotoManager.editor
        .deleteWithIds([for (final a in toDelete) a.id]);
    if (deletedIds.isEmpty) {
      return const CleanupResult(0, '削除はキャンセルされました');
    }
    return CleanupResult(
        deletedIds.length, '${deletedIds.length} 件を端末から削除しました');
  }

  /// The assets of [assets] whose file the server still holds: the recorded
  /// inode, a file, of the recorded size. Removing from the phone is the one
  /// step that cannot be undone, so the record alone is not enough — the file
  /// may have been deleted on the server since, or the server put back from
  /// an older copy. Any other error than 404 (the server cannot be reached)
  /// is thrown, and nothing is deleted.
  static Future<List<AssetEntity>> _onServer(
    ApiClient api,
    SyncStore store,
    List<AssetEntity> assets,
  ) async {
    final kept = <AssetEntity>[];
    for (var i = 0; i < assets.length; i += _verifyBatch) {
      final batch =
          assets.sublist(i, (i + _verifyBatch).clamp(0, assets.length));
      final found = await Future.wait(batch.map((asset) async {
        final record = store.recordFor(asset.id);
        if (record == null) return false;
        try {
          final inode = await api.inode(record.ino);
          return inode.isFile && inode.size == record.size;
        } on ApiException catch (e) {
          if (e.statusCode == 404) return false;
          rethrow;
        }
      }));
      for (var j = 0; j < batch.length; j++) {
        if (found[j]) kept.add(batch[j]);
      }
    }
    return kept;
  }
}
