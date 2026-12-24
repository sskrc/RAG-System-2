import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:photo_manager/photo_manager.dart';
import 'package:rag_photo_sync/models/inode.dart';
import 'package:rag_photo_sync/services/api_client.dart';
import 'package:rag_photo_sync/services/cleanup_service.dart';
import 'package:rag_photo_sync/services/sync_engine.dart';
import 'package:rag_photo_sync/services/sync_store.dart';

import 'support/fake_http.dart';

const mb = 1024 * 1024;

void main() {
  group('the copies originFile makes on iOS (PA-172)', () {
    late Directory dir;
    setUp(() async => dir = await Directory.systemTemp.createTemp('origin'));
    tearDown(() => dir.delete(recursive: true));

    test('are removed after the upload on iOS', () async {
      final copy = File('${dir.path}/IMG_0001.HEIC')..writeAsStringSync('x');
      await SyncEngine.releaseOriginFile(copy, isIOS: true);
      expect(copy.existsSync(), isFalse);
      // Twice is fine.
      await SyncEngine.releaseOriginFile(copy, isIOS: true);
    });

    test('are left alone on Android, where it is the photo itself', () async {
      final photo = File('${dir.path}/IMG_0001.jpg')..writeAsStringSync('x');
      await SyncEngine.releaseOriginFile(photo, isIOS: false);
      expect(photo.existsSync(), isTrue);
    });
  });

  group('"Recently Deleted" on iOS counts as free (PA-184)', () {
    final now = DateTime(2026, 9, 30, 12);

    test('what was deleted in the last 40 days is pending', () {
      final ledger = RecentlyDeletedLedger([])
        ..add(now.subtract(const Duration(days: 45)), 100 * mb)
        ..add(now.subtract(const Duration(days: 10)), 300 * mb)
        ..add(now, 200 * mb);
      expect(ledger.pendingBytes(now), 500 * mb);
      expect(ledger.pendingBytes(now.add(const Duration(days: 31))), 200 * mb);
      expect(ledger.pendingBytes(now.add(const Duration(days: 41))), 0);
    });

    test('old entries are dropped when a new one is added', () {
      final ledger = RecentlyDeletedLedger([])
        ..add(now.subtract(const Duration(days: 50)), 1)
        ..add(now, 2);
      expect(ledger.encode(),
          ['${now.millisecondsSinceEpoch ~/ 1000}:2']);
    });

    test('round-trips through prefs, dropping what does not parse', () {
      final ledger = RecentlyDeletedLedger.parse(
          ['${now.millisecondsSinceEpoch ~/ 1000}:$mb', 'junk', '1:-5', 'a:b']);
      expect(ledger.encode(), ['${now.millisecondsSinceEpoch ~/ 1000}:$mb']);
      expect(ledger.pendingBytes(now), mb);
    });

    test('the pending space shrinks the shortfall, so the next sync does not '
        'delete again', () {
      // 5 GB wanted, 3 GB free: 2 GB short.
      expect(spaceDeficitMb(minFreeGb: 5, freeMb: 3 * 1024), 2 * 1024);
      // The last run deleted 2 GB, still in Recently Deleted: nothing to do.
      expect(
          spaceDeficitMb(
              minFreeGb: 5, freeMb: 3 * 1024, pendingBytes: 2 * 1024 * mb),
          0);
      expect(
          spaceDeficitMb(minFreeGb: 5, freeMb: 3 * 1024, pendingBytes: 512 * mb),
          1536);
    });
  });

  group('the server copy is the one that was synced (SE-50)', () {
    const server = 'uid=1000;root=1700000000000';
    late Directory dir;
    late SyncStore store;
    setUp(() async {
      dir = await Directory.systemTemp.createTemp('cleanup');
      store = await SyncStore.openFile(File('${dir.path}/sync_state.json'));
      await store.markSynced(
        'asset-1',
        const SyncRecord(
          server: server,
          ino: 42,
          size: 100,
          mtime: 1000,
          ctime: 1000,
          localSize: 100,
          created: 1,
          modified: 5,
          path: '2026/10/IMG_1.HEIC',
        ),
      );
    });
    tearDown(() => dir.delete(recursive: true));

    final asset = AssetEntity(id: 'asset-1', typeInt: 1, width: 1, height: 1);

    Map<String, dynamic> metadata({
      int size = 100,
      int mtime = 1000,
      int ctime = 1000,
      String kind = 'File',
    }) =>
        {
          'id': 42,
          'parent_id': 7,
          'name': 'IMG_1.HEIC',
          'kind': kind,
          'size': size,
          'mtime': mtime,
          'ctime': ctime,
          'file_uuid': 'same-uuid',
        };

    ResponseBody lastByte() => ResponseBody.fromBytes([7], 206, headers: {
          'content-range': ['bytes 99-99/100'],
        });

    Future<({List<AssetEntity> kept, int changed})> check(
        Map<String, dynamic> served,
        {ResponseBody Function()? content}) {
      content ??= lastByte;
      final api = ApiClient(
        baseUrl: 'http://server',
        httpClientAdapter: FakeHttp((options) {
          if (options.path == '/api/fs/files/same-uuid') {
            expect(options.headers['range'], 'bytes=99-99');
            return content!();
          }
          expect(options.path, '/api/fs/metadata/42');
          return FakeHttp.json(served);
        }),
      );
      return CleanupService.onServer(api, store, [asset]);
    }

    test('the file as it was recorded may go from the phone', () async {
      final result = await check(metadata());
      expect(result.kept, [asset]);
      expect(result.changed, 0);
    });

    test('another content of the same size and inode is not deleted for',
        () async {
      // PUT keeps the inode, the file_uuid and (for equal length) the size;
      // the write moves mtime and ctime.
      for (final served in [
        metadata(mtime: 2000, ctime: 2000),
        // Only the owner can set mtime back; ctime follows every write.
        metadata(mtime: 1000, ctime: 2000),
        metadata(mtime: 2000, ctime: 1000),
      ]) {
        final result = await check(served);
        expect(result.kept, isEmpty);
        expect(result.changed, 1);
      }
    });

    test('a changed size or kind is not deleted for either', () async {
      expect((await check(metadata(size: 99))).kept, isEmpty);
      expect((await check(metadata(kind: 'Directory'))).kept, isEmpty);
    });

    test('a row whose content the server cannot hand out to its end is not '
        'enough', () async {
      for (final content in [
        () => FakeHttp.json({'error': 'not_found'}, status: 404),
        () => FakeHttp.json({'error': 'range'}, status: 416),
        // The whole file instead of a part, and a part of a shorter file.
        () => ResponseBody.fromBytes([7], 200),
        () => ResponseBody.fromBytes([7], 206, headers: {
              'content-range': ['bytes 99-99/101'],
            }),
      ]) {
        expect((await check(metadata(), content: content)).kept, isEmpty);
      }
      expect(
          check(metadata(),
              content: () => FakeHttp.json({'error': 'x'}, status: 500)),
          throwsA(isA<ApiException>()));
    });

    test('a reply without times is not trusted', () async {
      final bare = metadata()
        ..remove('mtime')
        ..remove('ctime');
      expect((await check(bare)).kept, isEmpty);
    });

    test('a record without times never matches', () {
      const unstamped = SyncRecord(
        server: server,
        ino: 42,
        size: 100,
        mtime: 0,
        ctime: 0,
        localSize: 100,
        created: 1,
        modified: 5,
        path: 'x',
      );
      expect(
          CleanupService.sameFile(
              Inode(id: 42, parentId: 7, name: 'x', kind: 'File', size: 100),
              unstamped),
          isFalse);
    });

    test('a file gone from the server is skipped, not counted as changed',
        () async {
      final api = ApiClient(
        baseUrl: 'http://server',
        httpClientAdapter:
            FakeHttp((_) => FakeHttp.json({'error': 'gone'}, status: 404)),
      );
      final result = await CleanupService.onServer(api, store, [asset]);
      expect(result.kept, isEmpty);
      expect(result.changed, 0);
    });

    test('the times in the reply are read as milliseconds', () {
      final inode = Inode.fromJson(metadata(mtime: 1790000000123, ctime: 5));
      expect(inode.mtime, 1790000000123);
      expect(inode.ctime, 5);
    });

    test('the note says what counts as a change, and says nothing when none', () {
      expect(CleanupService.changedNote(0), '');
      final note = CleanupService.changedNote(3);
      expect(note, contains('3 件'));
      expect(note, contains('回転・移動'));
      // Resetting the sync history would make the next sync take the server's
      // file as it is now; the note does not send the reader there.
      expect(note, isNot(contains('リセット')));
    });
  });
}
