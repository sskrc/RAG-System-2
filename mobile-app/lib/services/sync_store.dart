import 'dart:convert';
import 'dart:io';

import 'package:path_provider/path_provider.dart';

/// アップロード済みアセットの記録 (assetId -> リモート相対パス)。
/// 端末ローカルの JSON ファイルに保持し、差分同期の基準にする。
class SyncStore {
  SyncStore._(this._file, this._synced);

  final File _file;
  final Map<String, String> _synced;
  int _dirty = 0;

  static Future<File> _storeFile() async {
    final dir = await getApplicationDocumentsDirectory();
    return File('${dir.path}/sync_state.json');
  }

  static Future<SyncStore> open() async {
    final file = await _storeFile();
    var map = <String, String>{};
    if (await file.exists()) {
      try {
        final decoded = jsonDecode(await file.readAsString());
        if (decoded is Map) {
          map = decoded.map((k, v) => MapEntry(k.toString(), v.toString()));
        }
      } catch (_) {
        // 壊れていたら空から作り直す
      }
    }
    return SyncStore._(file, map);
  }

  int get count => _synced.length;

  bool contains(String assetId) => _synced.containsKey(assetId);

  Future<void> markSynced(String assetId, String remotePath) async {
    _synced[assetId] = remotePath;
    _dirty++;
    if (_dirty >= 20) await flush();
  }

  Future<void> flush() async {
    if (_dirty == 0) return;
    _dirty = 0;
    await _file.writeAsString(jsonEncode(_synced));
  }

  /// 同期履歴を全消去する (次回同期は全件アップロードを試みる)。
  static Future<void> clear() async {
    final file = await _storeFile();
    if (await file.exists()) await file.delete();
  }
}
