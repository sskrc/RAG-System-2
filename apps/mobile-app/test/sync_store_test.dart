import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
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

void main() {
  late Directory dir;
  late File file;

  setUp(() async {
    dir = await Directory.systemTemp.createTemp('sync_store_test');
    file = File('${dir.path}/sync_state.json');
  });

  tearDown(() => dir.delete(recursive: true));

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

    test('a write cut off before the rename leaves the old records', () async {
      final store = await SyncStore.openFile(file);
      await store.markSynced('asset-1', record());
      await store.flush();
      // What a crash between the write and the rename leaves.
      await File('${file.path}.tmp').writeAsString('{"version": 4, "rec');

      final reopened = await SyncStore.openFile(file);
      expect(reopened.recordFor('asset-1'), isNotNull);

      await reopened.markSynced('asset-2', record(ino: 9));
      await reopened.flush();
      final again = await SyncStore.openFile(file);
      expect(again.recordFor('asset-1'), isNotNull);
      expect(again.recordFor('asset-2')!.ino, 9);
      expect(File('${file.path}.tmp').existsSync(), isFalse);
    });

    test('a failed write keeps the changes to write next time', () async {
      final store = await SyncStore.openFile(file);
      await store.markSynced('asset-1', record());
      // A directory where the temporary file goes makes the write fail.
      final blocker = Directory('${file.path}.tmp')..createSync();
      await expectLater(store.flush(), throwsA(isA<FileSystemException>()));
      expect(file.existsSync(), isFalse);

      blocker.deleteSync();
      await store.flush();
      expect((await SyncStore.openFile(file)).recordFor('asset-1'), isNotNull);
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
}
