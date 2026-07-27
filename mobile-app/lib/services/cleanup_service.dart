import 'package:disk_space_2/disk_space_2.dart';
import 'package:photo_manager/photo_manager.dart';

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
/// 安全策として **SyncStore に「同期済み」の記録がある写真だけ** が対象。
/// 未同期・同期失敗の写真は決して削除しない。実際の削除は
/// PhotoManager 経由で OS の確認ダイアログを伴う (フォアグラウンド専用)。
class CleanupService {
  static Future<CleanupResult> run({
    required CleanupMode mode,
    required int keepDays,
    required int minFreeGb,
    required bool includeVideos,
    required List<String> albumIds,
  }) async {
    if (mode == CleanupMode.none) {
      return const CleanupResult(0, '自動削除は無効です');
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
        for (final asset in assets) {
          if (!seen.add(asset.id)) continue;
          if (!store.contains(asset.id)) continue; // 未同期は対象外
          candidates.add(asset);
        }
      }
    }
    candidates.sort(
        (a, b) => SyncEngine.effectiveDate(a).compareTo(SyncEngine.effectiveDate(b)));

    final toDelete = <AssetEntity>[];
    if (mode == CleanupMode.age) {
      final cutoff = DateTime.now().subtract(Duration(days: keepDays));
      toDelete.addAll(candidates
          .where((a) => SyncEngine.effectiveDate(a).isBefore(cutoff)));
      if (toDelete.isEmpty) {
        return CleanupResult(0, '$keepDays 日より古い同期済み写真はありません');
      }
    } else {
      final freeMb = await DiskSpace2.getFreeDiskSpace ?? -1;
      if (freeMb < 0) {
        return const CleanupResult(0, '空き容量を取得できませんでした');
      }
      var deficitMb = minFreeGb * 1024 - freeMb;
      if (deficitMb <= 0) {
        return CleanupResult(
            0, '空き容量は十分です (${(freeMb / 1024).toStringAsFixed(1)} GB)');
      }
      for (final asset in candidates) {
        if (deficitMb <= 0) break;
        final file = await asset.originFile;
        final sizeMb = ((await file?.length()) ?? 0) / (1024 * 1024);
        toDelete.add(asset);
        deficitMb -= sizeMb;
      }
      if (toDelete.isEmpty) {
        return const CleanupResult(0, '削除できる同期済み写真がありません');
      }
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
}
