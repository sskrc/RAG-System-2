import 'dart:convert';
import 'dart:io';

import 'package:path_provider/path_provider.dart';

/// アップロード済みアセットの記録 (assetId -> リモート相対パス)。
/// 端末ローカルの JSON ファイルに保持し、差分同期の基準にする。
/// 併せて、同期済みアセットのうち最も新しい撮影日時も記録し、
/// 「同期済みの中で一番新しいもの」の表示に使う。
class SyncStore {
  SyncStore._(this._file, this._synced, this._newestSyncedDate);

  final File _file;
  final Map<String, String> _synced;
  DateTime? _newestSyncedDate;
  int _dirty = 0;

  static Future<File> _storeFile() async {
    final dir = await getApplicationDocumentsDirectory();
    return File('${dir.path}/sync_state.json');
  }

  static Future<SyncStore> open() async {
    final file = await _storeFile();
    var map = <String, String>{};
    DateTime? newestDate;
    if (await file.exists()) {
      try {
        final decoded = jsonDecode(await file.readAsString());
        if (decoded is Map && decoded['synced'] is Map) {
          // 現行フォーマット: {"synced": {...}, "newestSyncedDate": "..."}
          map = (decoded['synced'] as Map)
              .map((k, v) => MapEntry(k.toString(), v.toString()));
          final rawDate = decoded['newestSyncedDate'];
          if (rawDate is String) newestDate = DateTime.tryParse(rawDate);
        } else if (decoded is Map) {
          // 旧フォーマット: assetId -> remotePath のフラットな Map
          map = decoded.map((k, v) => MapEntry(k.toString(), v.toString()));
        }
      } catch (_) {
        // 壊れていたら空から作り直す
      }
    }
    return SyncStore._(file, map, newestDate);
  }

  int get count => _synced.length;

  /// 同期済みアセットのうち最も新しい撮影日時 (無ければ null)。
  DateTime? get newestSyncedDate => _newestSyncedDate;

  bool contains(String assetId) => _synced.containsKey(assetId);

  Future<void> markSynced(
    String assetId,
    String remotePath, {
    DateTime? assetDate,
  }) async {
    _synced[assetId] = remotePath;
    if (assetDate != null &&
        (_newestSyncedDate == null || assetDate.isAfter(_newestSyncedDate!))) {
      _newestSyncedDate = assetDate;
    }
    _dirty++;
    if (_dirty >= 20) await flush();
  }

  Future<void> flush() async {
    if (_dirty == 0) return;
    _dirty = 0;
    await _file.writeAsString(jsonEncode({
      'synced': _synced,
      'newestSyncedDate': _newestSyncedDate?.toIso8601String(),
    }));
  }

  /// 同期履歴を全消去する (次回同期は全件アップロードを試みる)。
  static Future<void> clear() async {
    final file = await _storeFile();
    if (await file.exists()) await file.delete();
  }
}
