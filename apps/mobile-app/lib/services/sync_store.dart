import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:path_provider/path_provider.dart';

import 'file_lock.dart';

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
    this.edited = false,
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

  /// iOS only: the asset had a record already when it was recorded again after
  /// a change. What is sent there is the original, which does not change with
  /// an edit, so the server holding it does not show that it holds the edit:
  /// the auto-delete leaves such a photo.
  final bool edited;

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
        if (edited) 'edited': true,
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
    final edited = json['edited'] ?? false;
    if (server is! String ||
        ino is! int ||
        size is! int ||
        mtime is! int ||
        ctime is! int ||
        localSize is! int ||
        created is! int ||
        modified is! int ||
        path is! String ||
        edited is! bool) {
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
      edited: edited,
    );
  }
}

/// The assets known to be on the server: assetId -> [SyncRecord].
/// Used both to skip assets when syncing and to pick what the auto-delete may
/// remove.
///
/// On disk it is two files. `sync_state.json` holds the records as of the last
/// fold; `sync_state.json.log` holds the ones made since, one JSON line each,
/// so recording a photo writes that photo and not the whole history. Opening
/// the store folds a long log into the JSON file.
///
/// The app's isolate and the background sync's both write here. Within an
/// isolate there is one store ([open]). Between them, every read and write of
/// the files is under [IsolateFileLock], only the new records are written, and
/// a store takes in what the other has written before it writes
/// (project-review-fixes-2026-12-26.md).
class SyncStore {
  SyncStore._(this._file)
      : _log = File('${_file.path}.log'),
        _lock = IsolateFileLock(File('${_file.path}.lock')),
        _tmp = '${_file.path}.$pid-${_random.nextInt(1 << 32)}.tmp';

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

  /// Opening folds a log of this many records, or of half as many as the JSON
  /// file holds if that is more: the cost of a fold is then spread over a
  /// number of records in proportion to it.
  static const int foldAfter = 1000;

  static final Random _random = Random.secure();

  /// The one store per file in this isolate.
  static final Map<String, SyncStore> _shared = {};

  final File _file;
  final File _log;
  final IsolateFileLock _lock;
  final String _tmp;

  final Map<String, SyncRecord> _records = {};

  /// The records not yet written.
  final Map<String, SyncRecord> _pending = {};

  /// The id in the first line of the log [_records] was read from. Whatever
  /// replaces the JSON file starts a new log, so the same id means the same
  /// JSON file, and only the log's new lines have to be read.
  String? _logId;
  int _logOffset = 0;
  int _logRecords = 0;
  int _baseRecords = 0;

  /// There is no JSON file the log can add to: none yet, or [rebuilding].
  bool _baseMissing = true;
  bool _rebuilding = false;

  /// There was a file, and it was not taken over (an older version, or not
  /// readable): the next sync checks every asset against the server again.
  bool get rebuilding => _rebuilding;

  static Future<File> _storeFile() async {
    final dir = await getApplicationDocumentsDirectory();
    return File('${dir.path}/sync_state.json');
  }

  /// The isolate's store, with what the other isolate has written since.
  static Future<SyncStore> open() async {
    final file = await _storeFile();
    final store = _shared.putIfAbsent(file.path, () => SyncStore._(file));
    await store._openUp();
    return store;
  }

  /// A store of its own on [file], as another isolate has.
  @visibleForTesting
  static Future<SyncStore> openFile(File file) async {
    final store = SyncStore._(file);
    await store._openUp();
    return store;
  }

  Future<void> _openUp() => _lock.run(() {
        _catchUp();
        if (!_baseMissing && _logRecords >= max(foldAfter, _baseRecords ~/ 2)) {
          _fold();
        }
      });

  /// Takes in what another isolate has written since the last look.
  Future<void> refresh() => _lock.run(_catchUp);

  /// The record that may stand for this asset: made on [server], for an
  /// asset created at [created]. Whether the asset still is what it was then
  /// is for [matches] and [unchanged].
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

  /// Whether the asset has a record on [server] and its modification time has
  /// not moved since: an edit can keep the size. When neither time is known
  /// (0), this is all the record can say, and the size has to agree too
  /// ([matches]).
  bool unchanged(
    String assetId, {
    required String server,
    required int created,
    required int modified,
  }) =>
      candidate(assetId, server: server, created: created)?.modified ==
      modified;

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
    _pending[assetId] = record;
    if (_pending.length >= flushEvery) await flush();
  }

  /// Writes the records made since the last flush, at the end of the log. A
  /// crash or a full disk in the middle costs at most these: a cut-off line is
  /// skipped, and the files before it are not touched (PA-157).
  Future<void> flush() async {
    if (_pending.isEmpty) return;
    await _lock.run(() {
      if (_pending.isEmpty) return;
      _catchUp();
      if (_baseMissing) {
        _fold();
      } else {
        _append();
      }
      _pending.clear();
    });
  }

  /// 同期履歴を全消去する (次回の同期はすべてのアセットをサーバーと照らし合わせ直す)。
  /// 走っている同期がまだ書いていない分も消す。もう一方の isolate は、次にファイルを
  /// 見たときに読み直す (まだ書いていない、確かめたばかりの分だけは残る)。
  static Future<void> clear() async {
    final file = await _storeFile();
    final store = _shared.putIfAbsent(file.path, () => SyncStore._(file));
    await store._lock.run(() {
      store._pending.clear();
      store._startLog();
      if (file.existsSync()) file.deleteSync();
      store._load();
    });
  }

  // Everything below runs with the lock held.

  void _catchUp() {
    final id = _log.existsSync() ? _readLogId() : null;
    if (id == null || id != _logId) {
      _load();
    } else {
      _readLog();
    }
  }

  /// Reads both files from the start.
  void _load() {
    _records.clear();
    _baseMissing = true;
    _rebuilding = false;
    if (_file.existsSync()) {
      _rebuilding = true;
      try {
        final decoded = jsonDecode(_file.readAsStringSync());
        if (decoded is Map &&
            decoded['version'] == formatVersion &&
            decoded['records'] is Map) {
          _baseMissing = _rebuilding = false;
          (decoded['records'] as Map).forEach((id, raw) {
            final record = SyncRecord.fromJson(raw);
            if (record != null) _records[id.toString()] = record;
          });
        }
      } catch (_) {
        // A file that does not parse counts as empty: the next sync checks
        // every asset against the server instead of trusting it.
      }
    }
    _baseRecords = _records.length;
    _logId = _log.existsSync() ? _readLogId() : null;
    _logOffset = 0;
    _logRecords = 0;
    if (_logId == null) {
      _startLog();
    } else {
      _readLog();
    }
    _records.addAll(_pending);
  }

  /// Reads the log's lines from [_logOffset] on, up to the last whole one.
  void _readLog() {
    final bytes = _readFrom(_logOffset);
    final end = bytes.lastIndexOf(_newline) + 1;
    if (end == 0) return;
    for (final line in const LineSplitter()
        .convert(utf8.decode(bytes.sublist(0, end), allowMalformed: true))) {
      final Object? entry;
      try {
        entry = jsonDecode(line);
      } on FormatException {
        continue; // cut off in the middle of a write
      }
      if (entry is! Map || entry['id'] is! String) continue;
      final record = SyncRecord.fromJson(entry['record']);
      if (record == null) continue;
      _logRecords++;
      final id = entry['id'] as String;
      if (!_pending.containsKey(id)) _records[id] = record;
    }
    _logOffset += end;
  }

  static const int _newline = 10;

  Uint8List _readFrom(int offset, [int? count]) {
    final log = _log.openSync();
    try {
      final length = log.lengthSync();
      if (length <= offset) return Uint8List(0);
      log.setPositionSync(offset);
      return log.readSync(min(length - offset, count ?? length));
    } finally {
      log.closeSync();
    }
  }

  /// The id in the log's first line; null when it cannot be read.
  String? _readLogId() {
    final head = _readFrom(0, 200);
    final end = head.indexOf(_newline);
    if (end < 0) return null;
    try {
      final first = jsonDecode(utf8.decode(head.sublist(0, end)));
      return first is Map && first['log'] is String
          ? first['log'] as String
          : null;
    } on FormatException {
      return null;
    }
  }

  void _append() {
    final lines = StringBuffer();
    // _catchUp read every whole line: anything after that is one that was cut
    // off, and is ended here so that it does not take the next with it.
    if (_log.lengthSync() > _logOffset) lines.write('\n');
    _pending.forEach((id, record) {
      lines.writeln(jsonEncode({'id': id, 'record': record.toJson()}));
    });
    _log.writeAsStringSync(lines.toString(), mode: FileMode.append, flush: true);
    _logOffset = _log.lengthSync();
    _logRecords += _pending.length;
  }

  /// Writes all records as the JSON file, and starts a new log. The caller has
  /// just caught up, so they are the files' own and [_pending]. A crash
  /// between the two leaves the old log beside the new file, whose records it
  /// repeats.
  void _fold() {
    _replace(
      _file,
      jsonEncode({
        'version': formatVersion,
        'records': {
          for (final entry in _records.entries) entry.key: entry.value.toJson(),
        },
      }),
    );
    _baseMissing = _rebuilding = false;
    _baseRecords = _records.length;
    _startLog();
  }

  void _startLog() {
    final id = '${DateTime.now().microsecondsSinceEpoch}-'
        '${_random.nextInt(1 << 32)}';
    final head = '${jsonEncode({'log': id})}\n';
    _replace(_log, head);
    _logId = id;
    _logOffset = head.length;
    _logRecords = 0;
  }

  /// Writes beside the old file and renames over it, so that a crash or a full
  /// disk in the middle leaves the previous one rather than a cut-off file
  /// (PA-157).
  void _replace(File file, String content) {
    final tmp = File(_tmp);
    try {
      tmp.writeAsStringSync(content, flush: true);
      tmp.renameSync(file.path);
    } on FileSystemException {
      if (tmp.existsSync()) tmp.deleteSync();
      rethrow;
    }
    _sweep();
  }

  /// Removes what an app killed in [_replace] left behind. Nobody else is in
  /// there: the lock is held.
  void _sweep() {
    for (final entry in _file.parent.listSync(followLinks: false)) {
      if (entry is File &&
          entry.path.startsWith('${_file.path}.') &&
          entry.path.endsWith('.tmp')) {
        entry.deleteSync();
      }
    }
  }
}
