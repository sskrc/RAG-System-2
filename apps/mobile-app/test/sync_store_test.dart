import 'dart:convert';
import 'dart:io';
import 'dart:isolate';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rag_photo_sync/services/file_lock.dart';
import 'package:rag_photo_sync/services/sync_store.dart';

const serverA = 'uid=1000;root=1700000000000';
const serverB = 'uid=1000;root=1800000000000';

SyncRecord record({
  String server = serverA,
  int ino = 42,
  int size = 1234,
  int mtime = 1790000000000,
  int ctime = 1790000000500,
  int localSize = 1200,
  int created = 1690000000,
  int modified = 1690000100,
  String path = '2023/07/IMG_0001.HEIC',
}) =>
    SyncRecord(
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

/// What the background sync does in its isolate: [count] records, a write for
/// each few of them.
Future<void> _writeMany(String path, String prefix, int count) async {
  final store = await SyncStore.openFile(File(path));
  for (var i = 0; i < count; i++) {
    await store.markSynced('$prefix$i', record(ino: i));
    if (i % 3 == 0) await store.flush();
  }
  await store.flush();
}

/// In a function of its own: a closure made in a test would take the test's
/// variables with it to the other isolate.
Future<void> _inIsolate(String path, String prefix, int count) =>
    Isolate.run(() => _writeMany(path, prefix, count));

/// Whether another isolate gets the lock within a moment.
Future<bool> _tryLock(String path) => Isolate.run(() async {
      File('$path.trying').createSync();
      try {
        await IsolateFileLock(File(path))
            .run(() {}, timeout: const Duration(milliseconds: 100));
        return true;
      } on FileSystemException {
        return false;
      }
    });

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const paths = MethodChannel('plugins.flutter.io/path_provider');
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  late Directory dir;
  late File file;
  late File log;

  setUp(() async {
    dir = await Directory.systemTemp.createTemp('sync_store_test');
    file = File('${dir.path}/sync_state.json');
    log = File('${file.path}.log');
    messenger.setMockMethodCallHandler(paths, (_) async => dir.path);
  });

  tearDown(() {
    messenger.setMockMethodCallHandler(paths, null);
    return dir.delete(recursive: true);
  });

  group('format', () {
    test('writes version 4 with the whole record, and reads it back', () async {
      final store = await SyncStore.openFile(file);
      await store.markSynced('asset-1', record());
      await store.flush();

      final json = jsonDecode(await file.readAsString()) as Map;
      expect(json['version'], 4);
      expect(json['records'], {
        'asset-1': {
          'server': serverA,
          'ino': 42,
          'size': 1234,
          'mtime': 1790000000000,
          'ctime': 1790000000500,
          'localSize': 1200,
          'created': 1690000000,
          'modified': 1690000100,
          'path': '2023/07/IMG_0001.HEIC',
        },
      });

      final reopened = await SyncStore.openFile(file);
      final back = reopened.recordFor('asset-1')!;
      expect(back.toJson(), record().toJson());
    });

    test('drops the version 1 formats, which recorded names, not files',
        () async {
      // The flat map and {"synced": ...}: every 409 was stored as '(既存)'.
      for (final old in [
        {'asset-1': '2023/07/IMG_0001.HEIC', 'asset-2': '(既存)'},
        {
          'synced': {'asset-1': '(既存)'},
          'newestSyncedDate': '2023-07-01T00:00:00.000',
        },
      ]) {
        await file.writeAsString(jsonEncode(old));
        final store = await SyncStore.openFile(file);
        expect(store.recordFor('asset-1'), isNull);
        expect(store.recordFor('asset-2'), isNull);
      }
    });

    test('drops version 2, which did not record the file\'s times (SE-50)',
        () async {
      // Nothing in it can show the file was overwritten on the server since.
      final old = record().toJson()
        ..remove('mtime')
        ..remove('ctime');
      await file.writeAsString(jsonEncode({
        'version': 2,
        'records': {'asset-1': old},
      }));
      final store = await SyncStore.openFile(file);
      expect(store.recordFor('asset-1'), isNull);
    });

    test('drops version 3, whose records may stand on name and size alone',
        () async {
      await file.writeAsString(jsonEncode({
        'version': 3,
        'records': {'asset-1': record().toJson()},
      }));
      final store = await SyncStore.openFile(file);
      expect(store.recordFor('asset-1'), isNull);
      expect(store.rebuilding, isTrue);
    });

    test('says it is rebuilding only when a file was not taken over', () async {
      expect((await SyncStore.openFile(file)).rebuilding, isFalse);
      final store = await SyncStore.openFile(file);
      await store.markSynced('a', record());
      await store.flush();
      expect((await SyncStore.openFile(file)).rebuilding, isFalse);
      await file.writeAsString('{');
      expect((await SyncStore.openFile(file)).rebuilding, isTrue);
    });

    test('skips a record without the times', () async {
      final noTimes = record().toJson()..remove('ctime');
      await file.writeAsString(jsonEncode({
        'version': 4,
        'records': {'a': noTimes},
      }));
      expect((await SyncStore.openFile(file)).recordFor('a'), isNull);
    });

    test('skips a record with a missing or mistyped field', () async {
      final broken = record().toJson()..remove('size');
      final mistyped = record().toJson()..['ino'] = '42';
      await file.writeAsString(jsonEncode({
        'version': 4,
        'records': {
          'good': record().toJson(),
          'broken': broken,
          'mistyped': mistyped,
        },
      }));
      final store = await SyncStore.openFile(file);
      expect(store.recordFor('good'), isNotNull);
      expect(store.recordFor('broken'), isNull);
      expect(store.recordFor('mistyped'), isNull);
    });

    test('a file that does not parse counts as empty', () async {
      await file.writeAsString('{"version": 4, "records": {"a": ');
      final store = await SyncStore.openFile(file);
      expect(store.recordFor('a'), isNull);
    });
  });

  group('matching (assetId, size, creation time)', () {
    test('matches only the same server, creation time and size', () async {
      final store = await SyncStore.openFile(file);
      await store.markSynced('asset-1', record());

      bool matches({
        String id = 'asset-1',
        String server = serverA,
        int created = 1690000000,
        int localSize = 1200,
      }) =>
          store.matches(id,
              server: server, created: created, localSize: localSize);

      expect(matches(), isTrue);
      // Another photo that got the same MediaStore id on another phone.
      expect(matches(created: 1690000001), isFalse);
      expect(matches(localSize: 1201), isFalse);
      expect(matches(id: 'asset-2'), isFalse);
    });

    test('an asset is unchanged only with the recorded modification time',
        () async {
      final store = await SyncStore.openFile(file);
      await store.markSynced('asset-1', record());
      bool unchanged({int created = 1690000000, int modified = 1690000100}) =>
          store.unchanged('asset-1',
              server: serverA, created: created, modified: modified);
      expect(unchanged(), isTrue);
      expect(unchanged(modified: 1690000101), isFalse);
      expect(unchanged(created: 1), isFalse);
    });

    test('the size is only needed once server and creation time agree',
        () async {
      final store = await SyncStore.openFile(file);
      await store.markSynced('asset-1', record());
      expect(
          store.candidate('asset-1', server: serverA, created: 1690000000),
          isNotNull);
      expect(
          store.candidate('asset-1', server: serverA, created: 1), isNull);
    });
  });

  group('server identity', () {
    test('a record made on another server does not count', () async {
      final store = await SyncStore.openFile(file);
      await store.markSynced('asset-1', record(server: serverA));
      expect(
          store.matches('asset-1',
              server: serverB, created: 1690000000, localSize: 1200),
          isFalse);
      expect(
          store.candidate('asset-1', server: serverB, created: 1690000000),
          isNull);
    });

    test('the newest synced date is per server', () async {
      final store = await SyncStore.openFile(file);
      await store.markSynced('a', record(server: serverA, created: 1000));
      await store.markSynced('b', record(server: serverA, created: 3000));
      await store.markSynced('c', record(server: serverB, created: 5000));
      await store.markSynced('d', record(server: serverA, created: 0));

      expect(store.newestSyncedDate(serverA),
          DateTime.fromMillisecondsSinceEpoch(3000 * 1000));
      expect(store.newestSyncedDate(serverB),
          DateTime.fromMillisecondsSinceEpoch(5000 * 1000));
      expect(store.newestSyncedDate('uid=1;root=1'), isNull);
      expect(store.newestSyncedDate(null), isNull);
    });
  });

  group('saving', () {
    test('replaces the file through a temporary file and leaves none behind',
        () async {
      await file.writeAsString(jsonEncode({
        'version': 4,
        'records': {'old': record().toJson()},
      }));
      final store = await SyncStore.openFile(file);
      await store.markSynced('new', record(ino: 7));
      await store.flush();

      expect(File('${file.path}.tmp').existsSync(), isFalse);
      final reopened = await SyncStore.openFile(file);
      expect(reopened.recordFor('old'), isNotNull);
      expect(reopened.recordFor('new')!.ino, 7);
    });

    test('a write cut off in the middle leaves the old records', () async {
      final store = await SyncStore.openFile(file);
      await store.markSynced('asset-1', record());
      await store.flush();
      await store.markSynced('asset-2', record(ino: 8));
      await store.flush();
      // What a crash leaves while a record is added, and while a file is
      // replaced.
      log.writeAsStringSync('{"id":"cut","rec', mode: FileMode.append);
      final tmp = File('${file.path}.1-2.tmp')
        ..writeAsStringSync('{"version": 4, "rec');

      final reopened = await SyncStore.openFile(file);
      expect(reopened.recordFor('asset-1'), isNotNull);
      expect(reopened.recordFor('asset-2'), isNotNull);
      expect(reopened.recordFor('cut'), isNull);

      // The cut line does not take the next one with it, for a store that had
      // read up to it either.
      await reopened.markSynced('asset-3', record(ino: 9));
      await reopened.flush();
      await store.refresh();
      for (final s in [store, await SyncStore.openFile(file)]) {
        expect(s.recordFor('asset-2')!.ino, 8);
        expect(s.recordFor('asset-3')!.ino, 9);
      }

      await SyncStore.clear();
      expect(tmp.existsSync(), isFalse);
    });

    test('a crash between the JSON file and its new log loses nothing',
        () async {
      final store = await SyncStore.openFile(file);
      await store.markSynced('a', record(ino: 1));
      await store.flush();
      await store.markSynced('a', record(ino: 2));
      await store.markSynced('b', record(ino: 3));
      await store.flush();
      // The JSON file already has what the log says again.
      file.writeAsStringSync(jsonEncode({
        'version': 4,
        'records': {
          'a': record(ino: 2).toJson(),
          'b': record(ino: 3).toJson(),
        },
      }));
      final reopened = await SyncStore.openFile(file);
      expect(reopened.recordFor('a')!.ino, 2);
      expect(reopened.recordFor('b')!.ino, 3);
    });

    test('a failed write keeps the changes to write next time', () async {
      final store = await SyncStore.openFile(file);
      await store.markSynced('asset-1', record());
      // A directory in the place of the file makes the rename fail.
      final blocker = Directory(file.path)..createSync();
      File('${blocker.path}/x').createSync();
      await expectLater(store.flush(), throwsA(isA<FileSystemException>()));

      blocker.deleteSync(recursive: true);
      await store.flush();
      expect((await SyncStore.openFile(file)).recordFor('asset-1'), isNotNull);
    });

    test('a record is added without writing the others again', () async {
      final store = await SyncStore.openFile(file);
      for (var i = 0; i < 200; i++) {
        await store.markSynced('old-$i', record(ino: i));
      }
      await store.flush();
      final before = file.readAsBytesSync();
      final logBefore = log.lengthSync();
      await store.markSynced('new', record());
      await store.flush();
      expect(file.readAsBytesSync(), before);
      expect(log.lengthSync() - logBefore, lessThan(400));
      expect((await SyncStore.openFile(file)).recordFor('new'), isNotNull);
    });

    test('opening folds a long log into the JSON file', () async {
      final store = await SyncStore.openFile(file);
      const count = SyncStore.foldAfter + SyncStore.flushEvery;
      for (var i = 0; i < count; i++) {
        await store.markSynced('$i', record(ino: i));
      }
      await store.flush();
      final long = log.lengthSync();
      final folded = await SyncStore.openFile(file);
      expect(log.lengthSync(), lessThan(long ~/ 100));
      expect((jsonDecode(file.readAsStringSync())['records'] as Map).length,
          count);
      // The store from before the fold goes on with the new files.
      await store.markSynced('later', record());
      await store.flush();
      await folded.refresh();
      expect(folded.recordFor('later'), isNotNull);
      expect(folded.recordFor('0'), isNotNull);
    });

    test('writes by itself every flushEvery changes', () async {
      final store = await SyncStore.openFile(file);
      for (var i = 0; i < SyncStore.flushEvery - 1; i++) {
        await store.markSynced('asset-$i', record(ino: i));
      }
      expect(file.existsSync(), isFalse);
      await store.markSynced('last', record());
      expect(file.existsSync(), isTrue);
    });
  });

  group('two isolates', () {
    test('neither removes what the other recorded', () async {
      await Future.wait([
        _inIsolate(file.path, 'a', 400),
        _inIsolate(file.path, 'b', 400),
        _writeMany(file.path, 'c', 400),
      ]);
      final store = await SyncStore.openFile(file);
      for (final prefix in ['a', 'b', 'c']) {
        for (var i = 0; i < 400; i++) {
          expect(store.recordFor('$prefix$i')?.ino, i, reason: '$prefix$i');
        }
      }
    });

    test('the lock keeps the other isolate out, and is let go of', () async {
      final path = '${file.path}.lock';
      final lock = IsolateFileLock(File(path));
      // Held, without a break, until the other isolate's try has run out.
      final outcome = await lock.run(() {
        final other = _tryLock(path);
        final trying = File('$path.trying');
        for (var i = 0; i < 1000 && !trying.existsSync(); i++) {
          sleep(const Duration(milliseconds: 10));
        }
        sleep(const Duration(seconds: 1));
        return (other: other);
      });
      expect(await outcome.other, isFalse);
      expect(await _tryLock(path), isTrue);
    });

    test('a store sees what the other wrote, and that it was cleared',
        () async {
      final shared = await SyncStore.open();
      expect(await SyncStore.open(), same(shared));
      final other = await SyncStore.openFile(file);
      await other.markSynced('a', record());
      await other.flush();
      await other.markSynced('b', record());
      await other.flush();
      await shared.refresh();
      expect(shared.recordFor('b'), isNotNull);

      await shared.markSynced('unwritten', record());
      await SyncStore.clear();
      expect(shared.recordFor('a'), isNull);
      await shared.flush();
      // Not written back from the memory of either.
      await other.markSynced('c', record());
      await other.flush();
      final reopened = await SyncStore.openFile(file);
      expect(reopened.recordFor('c'), isNotNull);
      for (final id in ['a', 'b', 'unwritten']) {
        expect(reopened.recordFor(id), isNull);
        expect(other.recordFor(id), isNull);
      }
      expect(reopened.rebuilding, isFalse);
    });
  });
}
