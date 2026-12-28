import 'dart:io';

import 'package:disk_space_2/disk_space_2.dart';
import 'package:flutter/foundation.dart';
import 'package:photo_manager/photo_manager.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../models/inode.dart';
import '../models/server_identity.dart';
import 'api_client.dart';
import 'app_settings.dart';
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

/// What the auto-delete removed on iOS that the phone has not given back yet.
///
/// iOS keeps deleted photos in "Recently Deleted" for 30 days (up to 40), so
/// the free space does not grow when the app deletes. Going by the measured
/// free space alone, each sync found the same shortfall and deleted the next
/// oldest photos, again and again (PA-184). What was deleted in the last
/// [retention] is counted as free. If the user empties Recently Deleted
/// early, it is counted twice and the app deletes less than it could: the
/// safe side.
class RecentlyDeletedLedger {
  RecentlyDeletedLedger(this._entries);

  static const Duration retention = Duration(days: 40);
  static const String _prefsKey = 'cleanupRecentlyDeleted';

  final List<({DateTime at, int bytes})> _entries;

  /// From the prefs form, `<seconds since the epoch>:<bytes>` per deletion.
  /// Entries that do not parse are dropped.
  factory RecentlyDeletedLedger.parse(List<String> raw) {
    final entries = <({DateTime at, int bytes})>[];
    for (final line in raw) {
      final parts = line.split(':');
      if (parts.length != 2) continue;
      final seconds = int.tryParse(parts[0]);
      final bytes = int.tryParse(parts[1]);
      if (seconds == null || bytes == null || bytes < 0) continue;
      entries.add((
        at: DateTime.fromMillisecondsSinceEpoch(seconds * 1000),
        bytes: bytes,
      ));
    }
    return RecentlyDeletedLedger(entries);
  }

  List<String> encode() => [
        for (final e in _entries)
          '${e.at.millisecondsSinceEpoch ~/ 1000}:${e.bytes}',
      ];

  /// Bytes deleted within [retention] before [now].
  int pendingBytes(DateTime now) => _entries
      .where((e) => now.difference(e.at) < retention)
      .fold(0, (sum, e) => sum + e.bytes);

  /// Records [bytes] deleted at [at], and forgets what iOS has let go of.
  void add(DateTime at, int bytes) {
    _entries
      ..removeWhere((e) => at.difference(e.at) >= retention)
      ..add((at: at, bytes: bytes));
  }

  static Future<RecentlyDeletedLedger> load() async {
    final prefs = await SharedPreferences.getInstance();
    return RecentlyDeletedLedger.parse(
        prefs.getStringList(_prefsKey) ?? const []);
  }

  Future<void> save() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setStringList(_prefsKey, encode());
  }
}

/// MB still to free to have [minFreeGb] free, counting [pendingBytes]
/// (see [RecentlyDeletedLedger]) as free already.
double spaceDeficitMb({
  required int minFreeGb,
  required double freeMb,
  int pendingBytes = 0,
}) =>
    minFreeGb * 1024 - freeMb - pendingBytes / _bytesPerMb;

const double _bytesPerMb = 1024 * 1024;

class CleanupResult {
  final int deletedCount;
  final String message;

  const CleanupResult(this.deletedCount, this.message);
}

/// 端末側の古い写真を削除して空き容量を確保する。
///
/// 安全策として **サーバーにあると確かめた写真だけ** が対象: SyncStore の記録が
/// いま接続しているサーバーのもので、写真の (asset id・大きさ・作成日時) と合い
/// (PA-157・PA-174)、そのうえ削除の直前にサーバーがその inode を、記録したときと
/// 同じ大きさ・同じ更新時刻 (mtime・ctime) のファイルとして持っていること
/// (SE-50)。サーバーのファイルに書ける別の利用者が同じ大きさの別の中身に差し替え
/// ても、時刻が動くので端末の原本は残る。サーバーが中身を最後まで返せることも
/// 確かめる。端末の側では、送ったあとに編集された写真と、送ったファイルだけでは
/// 元に戻せない写真 (Live Photos の動画、編集後の像) を残す ([sentWhole])。未同期・同期失敗の写真は決して削除しない。
/// 実際の削除は PhotoManager 経由で OS の確認ダイアログを伴う (フォアグラウンド専用)。
class CleanupService {
  /// How many records are checked against the server at once.
  static const int _verifyBatch = 8;

  static final ValueNotifier<bool> _running = ValueNotifier(false);

  /// Whether a cleanup is under way, started by hand or after a sync.
  static ValueListenable<bool> get running => _running;

  static Future<CleanupResult>? _inProgress;

  /// One at a time: called while another is under way (今すぐ整理 tapped twice,
  /// or during the one after a sync), it gives that one's result. Two at once
  /// chose the same photos and asked to delete them twice, and by free space
  /// each counted the whole shortfall as its own (feature-gaps-2026-12-28.md).
  static Future<CleanupResult> run({
    required ApiClient? api,
    required ServerIdentity? server,
    required CleanupMode mode,
    required int keepDays,
    required int minFreeGb,
    required bool includeVideos,
    required AlbumScope albumScope,
    required List<String> albumIds,
    @visibleForTesting bool? isIOS,
  }) {
    final other = _inProgress;
    if (other != null) return other;
    _running.value = true;
    return _inProgress = _run(
      api: api,
      server: server,
      mode: mode,
      keepDays: keepDays,
      minFreeGb: minFreeGb,
      includeVideos: includeVideos,
      albumScope: albumScope,
      albumIds: albumIds,
      isIOS: isIOS ?? Platform.isIOS,
    ).whenComplete(() {
      _inProgress = null;
      _running.value = false;
    });
  }

  static Future<CleanupResult> _run({
    required ApiClient? api,
    required ServerIdentity? server,
    required CleanupMode mode,
    required int keepDays,
    required int minFreeGb,
    required bool includeVideos,
    required AlbumScope albumScope,
    required List<String> albumIds,
    required bool isIOS,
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
      scope: albumScope,
      albumIds: albumIds,
    );

    // 同期済みの写真だけを候補にし、古い順に並べる
    final seen = <String>{};
    final candidates = <AssetEntity>[];
    // How many the phone holds more of than what was sent.
    var partial = 0;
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
        for (final asset in fresh) {
          if (!synced.contains(asset.id)) continue;
          if (sentWhole(asset, store.recordFor(asset.id)!)) {
            candidates.add(asset);
          } else {
            partial++;
          }
        }
      }
    }
    candidates.sort(
        (a, b) => SyncEngine.effectiveDate(a).compareTo(SyncEngine.effectiveDate(b)));

    final toDelete = <AssetEntity>[];
    // How many the server holds in another state than when they were synced.
    var changed = 0;
    final ledger = isIOS ? await RecentlyDeletedLedger.load() : null;
    try {
      if (mode == CleanupMode.age) {
        final cutoff = DateTime.now().subtract(Duration(days: keepDays));
        final check = await onServer(
          api,
          store,
          candidates
              .where((a) => SyncEngine.effectiveDate(a).isBefore(cutoff))
              .toList(),
        );
        changed += check.changed;
        toDelete.addAll(check.kept);
        if (toDelete.isEmpty) {
          return CleanupResult(
              0, '$keepDays 日より古い同期済み写真はありません${changedNote(changed)}${partialNote(partial)}');
        }
      } else {
        final freeMb = await DiskSpace.getFreeDiskSpace ?? -1;
        if (freeMb < 0) {
          return const CleanupResult(0, '空き容量を取得できませんでした');
        }
        final pending = ledger?.pendingBytes(DateTime.now()) ?? 0;
        var deficitMb = spaceDeficitMb(
            minFreeGb: minFreeGb, freeMb: freeMb, pendingBytes: pending);
        if (deficitMb <= 0) {
          final waiting = pending > 0
              ? '、「最近削除した項目」に残っている '
                  '${(pending / _bytesPerMb / 1024).toStringAsFixed(1)} GB を含む'
              : '';
          return CleanupResult(0,
              '空き容量は十分です (${(freeMb / 1024).toStringAsFixed(1)} GB$waiting)');
        }
        for (var i = 0; i < candidates.length && deficitMb > 0; i += _verifyBatch) {
          final batch = candidates.sublist(
              i, (i + _verifyBatch).clamp(0, candidates.length));
          final check = await onServer(api, store, batch);
          changed += check.changed;
          for (final asset in check.kept) {
            if (deficitMb <= 0) break;
            // The size the record took from AssetEntity.fileSize. On iOS
            // originFile would write a copy of the photo just to measure it,
            // taking the space this is meant to free (PA-172).
            toDelete.add(asset);
            deficitMb -= store.recordFor(asset.id)!.localSize / _bytesPerMb;
          }
        }
        if (toDelete.isEmpty) {
          return CleanupResult(
              0, '削除できる同期済み写真がありません${changedNote(changed)}${partialNote(partial)}');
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
    if (ledger != null) {
      final deleted = deletedIds.toSet();
      ledger.add(
        DateTime.now(),
        toDelete
            .where((a) => deleted.contains(a.id))
            .fold(0, (sum, a) => sum + store.recordFor(a.id)!.localSize),
      );
      await ledger.save();
    }
    return CleanupResult(deletedIds.length,
        '${deletedNote(deletedIds.length, isIOS: isIOS)}${changedNote(changed)}${partialNote(partial)}');
  }

  /// On iOS the photos are only moved for now, and the free space does not
  /// grow with them (see [RecentlyDeletedLedger]).
  @visibleForTesting
  static String deletedNote(int count, {required bool isIOS}) => isIOS
      ? '$count 件を「最近削除した項目」に移しました。最大 40 日そこに残り、空き容量はすぐには増えません'
      : '$count 件を端末から削除しました';

  /// ctime moves on the owner's own operations too (rotating, moving or
  /// renaming a photo, changing its sharing), so the note says which changes
  /// count. It does not point at resetting the sync history: the next sync
  /// would take whatever the server holds under that name as the synced file,
  /// which is what [sameFile] keeps a replacement from becoming.
  @visibleForTesting
  static String changedNote(int changed) => changed == 0
      ? ''
      : '。サーバー側で変更されていた (回転・移動・名前や共有の変更を含む) $changed 件は端末に残しました';

  @visibleForTesting
  static String partialNote(int partial) => partial == 0
      ? ''
      : '。送ったファイルだけでは元に戻せない写真 (Live Photos・送ったあとに編集したものなど) '
          '$partial 件は端末に残しました';

  /// Whether the file that was sent is all there is of the asset, as it is
  /// now. On iOS the upload is the original still image: the video of a Live
  /// Photo is not in it, and for an edited photo the size of the current
  /// resource (localSize) is not that of the original (size). An edit since
  /// the record moves the modification time, and one the asset was recorded
  /// again after is in [SyncRecord.edited]. Unknown times are not trusted.
  @visibleForTesting
  static bool sentWhole(AssetEntity asset, SyncRecord record) =>
      !asset.isLivePhoto &&
      !record.edited &&
      record.localSize == record.size &&
      record.modified > 0 &&
      SyncEngine.modifiedSecond(asset) == record.modified;

  /// Whether the file the server holds under the recorded inode is the one
  /// the app saw: a file, of the recorded size, with the recorded mtime and
  /// ctime (SE-50). A write to a file keeps its inode and file_uuid and, for
  /// bytes of the same length, its size; it moves mtime and ctime, and only
  /// the owner can set mtime back, ctime not at all. A record without times
  /// (0) is not trusted.
  @visibleForTesting
  static bool sameFile(Inode inode, SyncRecord record) =>
      inode.isFile &&
      inode.size == record.size &&
      record.mtime > 0 &&
      record.ctime > 0 &&
      inode.mtime == record.mtime &&
      inode.ctime == record.ctime;

  /// The assets of [assets] whose file the server still holds as recorded
  /// ([sameFile]), and how many it holds in another state. Removing from the
  /// phone is the one step that cannot be undone, so the record alone is not
  /// enough — the file may have been deleted on the server since, put back
  /// from an older copy, or overwritten by someone else. Any other error than
  /// 404 (the server cannot be reached) is thrown, and nothing is deleted.
  @visibleForTesting
  static Future<({List<AssetEntity> kept, int changed})> onServer(
    ApiClient api,
    SyncStore store,
    List<AssetEntity> assets,
  ) async {
    final kept = <AssetEntity>[];
    var changed = 0;
    for (var i = 0; i < assets.length; i += _verifyBatch) {
      final batch =
          assets.sublist(i, (i + _verifyBatch).clamp(0, assets.length));
      final found = await Future.wait(batch.map((asset) async {
        final record = store.recordFor(asset.id);
        if (record == null) return null;
        try {
          final inode = await api.inode(record.ino);
          if (!sameFile(inode, record)) return false;
          final uuid = inode.fileUuid;
          return uuid != null && await api.contentReadable(uuid, record.size);
        } on ApiException catch (e) {
          if (e.statusCode == 404) return null;
          rethrow;
        }
      }));
      for (var j = 0; j < batch.length; j++) {
        final ok = found[j];
        if (ok == true) kept.add(batch[j]);
        if (ok == false) changed++;
      }
    }
    return (kept: kept, changed: changed);
  }
}
