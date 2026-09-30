import 'package:flutter_test/flutter_test.dart';
import 'package:rag_photo_sync/models/inode.dart';
import 'package:rag_photo_sync/services/remote_folder.dart';

Inode file(int id, String name, int size) =>
    Inode(id: id, parentId: 0, name: name, kind: 'File', size: size);

Inode dir(int id, String name) =>
    Inode(id: id, parentId: 0, name: name, kind: 'Directory', size: 0);

void main() {
  group('chooseRemoteName', () {
    test('a free name is used as it is', () {
      final choice = chooseRemoteName('IMG_1.HEIC', 100, {});
      expect(choice.name, 'IMG_1.HEIC');
      expect(choice.existing, isNull);
    });

    test('the same name and size is this asset from an earlier run', () {
      final there = file(5, 'IMG_1.HEIC', 100);
      final choice =
          chooseRemoteName('IMG_1.HEIC', 100, {'IMG_1.HEIC': there});
      expect(choice.name, 'IMG_1.HEIC');
      expect(choice.existing, same(there));
    });

    test('the same name with another size is another photo: next name', () {
      // Two phones' IMG_4210 in the same month (PA-157).
      final choice = chooseRemoteName('IMG_4210.HEIC', 200,
          {'IMG_4210.HEIC': file(5, 'IMG_4210.HEIC', 100)});
      expect(choice.name, 'IMG_4210 (1).HEIC');
      expect(choice.existing, isNull);
    });

    test('a later run lands on the renamed copy again', () {
      final renamed = file(6, 'image (1).jpg', 200);
      final taken = {
        'image.jpg': file(5, 'image.jpg', 100),
        'image (1).jpg': renamed,
        'image (2).jpg': file(7, 'image (2).jpg', 300),
      };
      expect(chooseRemoteName('image.jpg', 200, taken).existing, same(renamed));
      expect(chooseRemoteName('image.jpg', 400, taken).name, 'image (3).jpg');
    });

    test('a directory under the name is never this asset', () {
      final choice =
          chooseRemoteName('clip.mp4', 0, {'clip.mp4': dir(5, 'clip.mp4')});
      expect(choice.name, 'clip (1).mp4');
      expect(choice.existing, isNull);
    });

    test('names without an extension, and dot files', () {
      final taken = {
        'README': file(1, 'README', 1),
        '.hidden': file(2, '.hidden', 1),
      };
      expect(chooseRemoteName('README', 2, taken).name, 'README (1)');
      expect(chooseRemoteName('.hidden', 2, taken).name, '.hidden (1)');
    });

    test('gives up after maxTries', () {
      final taken = {
        'a.jpg': file(1, 'a.jpg', 1),
        'a (1).jpg': file(2, 'a (1).jpg', 1),
      };
      expect(() => chooseRemoteName('a.jpg', 2, taken, maxTries: 2),
          throwsStateError);
    });
  });

  group('RemoteFolderCache', () {
    late Map<int, List<Inode>> tree;
    late List<int> listed;
    late RemoteFolderCache cache;

    setUp(() {
      // destination 10 / 2026 (20) / 09 (30) / IMG_1.HEIC
      tree = {
        10: [dir(20, '2026')],
        20: [dir(30, '09'), file(21, '10', 5)],
        30: [file(31, 'IMG_1.HEIC', 100)],
      };
      listed = [];
      cache = RemoteFolderCache(10, (ino) async {
        listed.add(ino);
        final children = tree[ino];
        if (children == null) throw StateError('no such folder $ino');
        return children;
      });
    });

    test('walks down from the destination and lists each folder once',
        () async {
      final entries = await cache.entries('2026/09');
      expect(entries.keys, ['IMG_1.HEIC']);
      await cache.entries('2026/09');
      await cache.entries('2026');
      expect(listed, [10, 20, 30]);
    });

    test('a folder that does not exist yet is empty', () async {
      expect(await cache.entries('2025/01'), isEmpty);
      // A file where the folder would be is not a folder.
      expect(await cache.entries('2026/10'), isEmpty);
    });

    test('hands out the same map, so an upload is seen by the next asset',
        () async {
      final entries = await cache.entries('2026/12');
      entries['new.jpg'] = file(40, 'new.jpg', 1);
      expect((await cache.entries('2026/12')).keys, ['new.jpg']);
    });

    test('invalidate reads the folders again', () async {
      await cache.entries('2026/09');
      tree[30] = [...tree[30]!, file(32, 'IMG_2.HEIC', 7)];
      cache.invalidate();
      expect((await cache.entries('2026/09')).keys,
          ['IMG_1.HEIC', 'IMG_2.HEIC']);
      expect(listed, [10, 20, 30, 10, 20, 30]);
    });

    test('a failed listing is not kept', () async {
      tree.remove(30);
      await expectLater(cache.entries('2026/09'), throwsStateError);
      tree[30] = [file(31, 'IMG_1.HEIC', 100)];
      expect((await cache.entries('2026/09')).keys, ['IMG_1.HEIC']);
    });
  });
}
