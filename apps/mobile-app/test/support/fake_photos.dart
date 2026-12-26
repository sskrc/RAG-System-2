import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

/// One photo of the synthetic library.
class FakePhoto {
  FakePhoto(
    this.id,
    this.file, {
    required this.title,
    this.created = 1690000000,
    this.modified = 1690000100,
    this.subtype = 0,
    this.size,
  });

  final String id;
  final File file;
  final String title;
  final int created;
  int modified;
  final int subtype;

  /// What the device says its size is, when not the file's.
  int? size;

  Map<String, Object?> toMap() => {
        'id': id,
        'type': 1,
        'width': 1,
        'height': 1,
        'duration': 0,
        'subtype': subtype,
        'title': title,
        'createDt': created,
        'modifiedDt': modified,
      };
}

/// Answers photo_manager's channel from a synthetic library. Nothing is ever
/// deleted: what would be is kept in [deleteRequests].
class FakePhotos {
  FakePhotos() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(_channel, _answer);
  }

  static const _channel = MethodChannel('com.fluttercandies/photo_manager');

  final List<FakePhoto> photos = [];

  /// Album id -> ids of its photos. "all" is always there.
  final Map<String, List<String>> albums = {};
  bool allowed = true;
  bool listingFails = false;

  /// Pages from this one on cannot be read.
  int? pagesFailFrom;

  int sizesAsked = 0;
  int sizesRunning = 0;
  int sizesAtOnce = 0;
  final List<List<String>> deleteRequests = [];
  int countsRunning = 0;
  int countsAtOnce = 0;

  void dispose() => TestDefaultBinaryMessengerBinding
      .instance.defaultBinaryMessenger
      .setMockMethodCallHandler(_channel, null);

  List<FakePhoto> _in(String album) => album == 'all'
      ? photos
      : [
          for (final p in photos)
            if (albums[album]!.contains(p.id)) p,
        ];

  Future<Object?> _answer(MethodCall call) async {
    final args = call.arguments is Map ? call.arguments as Map : const {};
    FakePhoto photo() => photos.firstWhere((p) => p.id == args['id']);
    switch (call.method) {
      case 'requestPermissionExtend':
        return allowed ? 3 : 2;
      case 'getAssetPathList':
        if (listingFails) throw PlatformException(code: 'listing');
        return {
          'data': [
            {'id': 'all', 'name': 'Recent', 'isAll': true, 'albumType': 1},
            if (args['onlyAll'] != true)
              for (final id in albums.keys)
                {'id': id, 'name': 'Album $id', 'isAll': false, 'albumType': 1},
          ],
        };
      case 'getAssetCountFromPath':
        countsRunning++;
        if (countsRunning > countsAtOnce) countsAtOnce = countsRunning;
        await Future<void>.delayed(Duration.zero);
        countsRunning--;
        return _in(args['id'] as String).length;
      case 'getAssetListPaged':
        final page = args['page'] as int, size = args['size'] as int;
        if (page >= (pagesFailFrom ?? page + 1)) {
          throw PlatformException(code: 'page');
        }
        return {
          'data': [
            for (final p in _in(args['id'] as String).skip(page * size).take(size))
              p.toMap(),
          ],
        };
      case 'getFileSize':
        sizesAsked++;
        sizesRunning++;
        if (sizesRunning > sizesAtOnce) sizesAtOnce = sizesRunning;
        await Future<void>.delayed(Duration.zero);
        sizesRunning--;
        return photo().size ?? photo().file.lengthSync();
      case 'getTitleAsync':
        return photo().title;
      case 'deleteWithIds':
        final ids = (args['ids'] as List).cast<String>();
        deleteRequests.add(ids);
        return ids;
    }
    throw MissingPluginException(call.method);
  }
}
