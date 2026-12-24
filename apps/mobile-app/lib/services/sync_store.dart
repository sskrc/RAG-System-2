import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:path_provider/path_provider.dart';

/// One asset the server is known to hold (PA-157).
///
/// Written only after the server showed the file: the reply to the upload,
/// or a file already in the month folder whose bytes were compared with the
/// photo's. The server's name alone (the old 409 → "synced") is not enough,
/// nor is the name with the size: another photo with the same name in the
/// same month would be recorded without ever being sent, and then deleted
/// from the phone by the auto-delete.
///
/// [server] ties the record to the server it was checked on (PA-173).
/// [mtime] and [ctime] are the file's times on the server when it was shown
/// (SE-50). The auto-delete compares them again before it removes the photo:
/// anyone who can write the file on the server (a shared folder, SMB) can put
/// other bytes of the same size there, and size alone would not show it.
///
/// [localSize] and [created] are what the asset looked like then: Android's
/// MediaStore ids are small per-device counters, so on another phone (a
/// restored backup) the same id names some other photo, and the record must
/// not match it (PA-174).
@immutable
class SyncRecord {
  const SyncRecord({
    required this.server,
    required this.ino,
    required this.size,
    required this.mtime,
    required this.ctime,
    required this.localSize,
    required this.created,
    required this.modified,
    required this.path,
  });

  /// `ServerIdentity.key` of the server that holds the file.
  final String server;

  /// The file's inode on that server.
  final int ino;

  /// Its size there, in bytes, as the server reported it.
  final int size;

  /// Its modification and change times there, in milliseconds
  /// ([Inode.mtime], [Inode.ctime]). 0 means the server gave none, which
  /// never matches a real file's time: the auto-delete leaves the photo.
  final int mtime;
  final int ctime;

  /// `AssetEntity.fileSize` when recorded. Not the same as [size] on iOS,
  /// where it is the size of the current (possibly edited) resource while
  /// the upload sends the original.
  final int localSize;

  /// `AssetEntity.createDateSecond` when recorded (0 when unknown).
  final int created;

  /// `AssetEntity.modifiedDateSecond` when the asset was listed for the run
  /// that recorded it (0 when unknown). An edit after that moves it even when
  /// the size stays the same; the auto-delete leaves such a photo.
  final int modified;

  /// Where it is under the destination folder, e.g. `2026/09/IMG_0001.HEIC`.
  final String path;

  Map<String, dynamic> toJson() => {
        'server': server,
        'ino': ino,
        'size': size,
        'mtime': mtime,
        'ctime': ctime,
        'localSize': localSize,
        'created': created,
        'modified': modified,
        'path': path,
      };

  /// Null for anything that is not a whole record: a record the app cannot
  /// read is not trusted.
  static SyncRecord? fromJson(Object? json) {
    if (json is! Map) return null;
    final server = json['server'];
    final ino = json['ino'];
    final size = json['size'];
    final mtime = json['mtime'];
    final ctime = json['ctime'];
    final localSize = json['localSize'];
    final created = json['created'];
    final modified = json['modified'];
    final path = json['path'];
    if (server is! String ||
        ino is! int ||
        size is! int ||
        mtime is! int ||
        ctime is! int ||
        localSize is! int ||
        created is! int ||
        modified is! int ||
        path is! String) {
      return null;
    }
    return SyncRecord(
      server: server,
      ino: ino,
      size: size,
      mtime: mtime,
      ctime: ctime,
      localSize: localSize,
      created: created,
      modified: modified,
      path: path,
    );
  }
}

/// The assets known to be on the server: assetId -> [SyncRecord].
/// Kept in a local JSON file and used both to skip assets when syncing and
/// to pick what the auto-delete may remove.
class SyncStore {
  SyncStore._(this._file, this._records, {required this.rebuilding});

  /// Version of sync_state.json. Version 1 (assetId -> remote path, with
  /// '(既存)' for every 409) recorded names, not files, so it is not read:
  /// the next sync checks every asset against the server again (PA-157).
  /// Version 2 had no mtime and ctime of the file (SE-50): nothing in it
  /// could show a file replaced since, so it is not read either.
  /// Version 3 could hold a file that only had the photo's name and size, and
  /// does not say which records those are: none of it is read.
  static const int formatVersion = 4;

  /// Records are written to the file after this many changes (and at the end
  /// of a run).
  static const int flushEvery = 20;

  /// There was a file, and it was not taken over (an older version, or not
  /// readable): the next sync checks every asset against the server again.
  final bool rebuilding;

  final File _file;
  final Map<String, SyncRecord> _records;
  int _dirty = 0;

  static Future<File> _storeFile() async {
    final dir = await getApplicationDocumentsDirectory();
    return File('${dir.path}/sync_state.json');
  }

  static Future<SyncStore> open() async => openFile(await _storeFile());

  @visibleForTesting
  static Future<SyncStore> openFile(File file) async {
    final records = <String, SyncRecord>{};
    var rebuilding = false;
    if (await file.exists()) {
      rebuilding = true;
      try {
        final decoded = jsonDecode(await file.readAsString());
        if (decoded is Map &&
            decoded['version'] == formatVersion &&
            decoded['records'] is Map) {
          rebuilding = false;
          (decoded['records'] as Map).forEach((id, raw) {
            final record = SyncRecord.fromJson(raw);
            if (record != null) records[id.toString()] = record;
          });
        }
      } catch (_) {
        // A file that does not parse counts as empty: the next sync checks
        // every asset against the server instead of trusting it.
      }
    }
    return SyncStore._(file, records, rebuilding: rebuilding);
  }

  /// The record that may stand for this asset: made on [server], for an
  /// asset created at [created]. The size still has to agree ([matches]);
  /// reading it is a platform call per asset, so only these ask for it.
  SyncRecord? candidate(
    String assetId, {
    required String server,
    required int created,
  }) {
    final record = _records[assetId];
    if (record == null || record.server != server || record.created != created) {
      return null;
    }
    return record;
  }

  /// Whether the asset is on [server]: the record matches on
  /// (assetId, size, creation time) (PA-174).
  bool matches(
    String assetId, {
    required String server,
    required int created,
    required int localSize,
  }) =>
      candidate(assetId, server: server, created: created)?.localSize ==
      localSize;

  /// The creation time of the newest asset recorded on [server].
  DateTime? newestSyncedDate(String? server) {
    if (server == null) return null;
    int? newest;
    for (final record in _records.values) {
      if (record.server != server || record.created <= 0) continue;
      if (newest == null || record.created > newest) newest = record.created;
    }
    return newest == null
        ? null
        : DateTime.fromMillisecondsSinceEpoch(newest * 1000);
  }

  SyncRecord? recordFor(String assetId) => _records[assetId];

  Future<void> markSynced(String assetId, SyncRecord record) async {
    _records[assetId] = record;
    _dirty++;
    if (_dirty >= flushEvery) await flush();
  }

  /// Writes the whole file beside the old one and renames it over it, so a
  /// crash or a full disk in the middle leaves the previous records rather
  /// than a cut-off file (PA-157).
  Future<void> flush() async {
    if (_dirty == 0) return;
    final tmp = File('${_file.path}.tmp');
    await tmp.writeAsString(
      jsonEncode({
        'version': formatVersion,
        'records': {
          for (final entry in _records.entries) entry.key: entry.value.toJson(),
        },
      }),
      flush: true,
    );
    await tmp.rename(_file.path);
    _dirty = 0;
  }

  /// 同期履歴を全消去する (次回の同期はすべてのアセットをサーバーと照らし合わせ直す)。
  static Future<void> clear() async {
    final file = await _storeFile();
    for (final f in [file, File('${file.path}.tmp')]) {
      if (await f.exists()) await f.delete();
    }
  }
}
