import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:rag_photo_sync/services/cleanup_service.dart';
import 'package:rag_photo_sync/services/sync_engine.dart';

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
}
