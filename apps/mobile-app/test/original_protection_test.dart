import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rag_photo_sync/models/server_identity.dart';
import 'package:rag_photo_sync/services/api_client.dart';
import 'package:rag_photo_sync/services/app_settings.dart';
import 'package:rag_photo_sync/services/cleanup_service.dart';
import 'package:rag_photo_sync/services/sync_engine.dart';
import 'package:rag_photo_sync/services/sync_store.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/fake_http.dart';
import 'support/fake_photos.dart';

const identity = ServerIdentity(uid: 1000, rootCreatedMs: 1700000000000);

/// 10: the destination, 11: 2023, 12: 2023/07.
class FakeServer {
  final Map<String, ({int ino, Uint8List bytes})> month = {};
  int uploads = 0;

  void put(String name, List<int> bytes) =>
      month[name] = (ino: 100 + month.length, bytes: Uint8List.fromList(bytes));

  static Map<String, Object?> _dir(int id, String name) =>
      {'id': id, 'parent_id': 1, 'name': name, 'kind': 'Directory', 'size': 0};

  Map<String, Object?> _file(String name) => {
        'id': month[name]!.ino,
        'parent_id': 12,
        'name': name,
        'kind': 'File',
        'size': month[name]!.bytes.length,
        'mtime': 1000,
        'ctime': 1000,
        'file_uuid': 'u${month[name]!.ino}',
      };

  ResponseBody respond(RequestOptions o) {
    final path = o.path;
    if (path == '/api/fs/user/info') return FakeHttp.json({'uid': 1000});
    if (path == '/api/fs/metadata/1') {
      return FakeHttp.json({'id': 1, 'crtime': 1700000000000});
    }
    if (path == '/api/fs/metadata/10/children') {
      return FakeHttp.json([_dir(11, '2023')]);
    }
    if (path == '/api/fs/metadata/11/children') {
      return FakeHttp.json([_dir(12, '07')]);
    }
    if (path == '/api/fs/metadata/12/children') {
      return FakeHttp.json([for (final n in month.keys) _file(n)]);
    }
    if (path == '/api/fs/fs/upload') {
      uploads++;
      final form = o.data as FormData;
      final name = form.files.single.value.filename!;
      put(name, sent[name] ?? List.filled(form.files.single.value.length, 0));
      return FakeHttp.json(_file(name));
    }
    for (final name in month.keys) {
      final f = month[name]!;
      if (path == '/api/fs/metadata/${f.ino}') return FakeHttp.json(_file(name));
      if (path == '/api/fs/files/u${f.ino}') {
        final n = f.bytes.length;
        if (o.headers['range'] == null) {
          return ResponseBody.fromBytes(f.bytes, 200);
        }
        return ResponseBody.fromBytes([f.bytes.last], 206, headers: {
          'content-range': ['bytes ${n - 1}-${n - 1}/$n'],
        });
      }
    }
    return FakeHttp.json({'error': 'not_found'}, status: 404);
  }

  /// What an upload under a name carries (the fake does not read the form).
  final Map<String, List<int>> sent = {};
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const paths = MethodChannel('plugins.flutter.io/path_provider');
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;

  late Directory dir;
  late FakePhotos phone;
  late FakeServer server;
  late ApiClient api;

  setUp(() async {
    dir = await Directory.systemTemp.createTemp('originals');
    messenger.setMockMethodCallHandler(paths, (_) async => dir.path);
    SharedPreferences.setMockInitialValues({});
    phone = FakePhotos();
    server = FakeServer();
    api = ApiClient(
        baseUrl: 'http://server',
        httpClientAdapter: FakeHttp(server.respond));
  });
  tearDown(() async {
    phone.dispose();
    messenger.setMockMethodCallHandler(paths, null);
    await dir.delete(recursive: true);
  });

  FakePhoto photo(String id, List<int> bytes,
      {String title = 'IMG_1.DNG', int subtype = 0}) {
    final p = FakePhoto(
        id, File('${dir.path}/$id')..writeAsBytesSync(bytes),
        title: title, subtype: subtype);
    phone.photos.add(p);
    return p;
  }

  Future<SyncOutcome> sync({
    AlbumScope scope = AlbumScope.all,
    List<String> albums = const [],
  }) =>
      SyncEngine(
        api: (_) => api,
        originFile: (a) async =>
            phone.photos.firstWhere((p) => p.id == a.id).file,
      ).run(SyncConfig(
        serverUrl: 'http://server',
        sessionCookie: null,
        destinationIno: 10,
        destinationServer: identity.key,
        includeVideos: false,
        albumScope: scope,
        deviceAlbumIds: albums,
        wifiOnly: false,
        allowedSsids: const [],
        autoSync: false,
      ));

  Future<CleanupResult> cleanup({
    AlbumScope scope = AlbumScope.all,
    List<String> albums = const [],
  }) =>
      CleanupService.run(
        api: api,
        server: identity,
        mode: CleanupMode.age,
        keepDays: 1,
        minFreeGb: 1,
        includeVideos: false,
        albumScope: scope,
        albumIds: albums,
      );

  test('another file of the same name and size is not taken for the photo',
      () async {
    server.put('IMG_1.DNG', [9, 9, 9, 9]);
    server.sent['IMG_1 (1).DNG'] = [1, 2, 3, 4];
    photo('a', [1, 2, 3, 4]);

    final outcome = await sync();
    expect(outcome.errors, isEmpty);
    expect((outcome.uploaded, outcome.skipped), (1, 0));
    expect(server.month['IMG_1.DNG']!.bytes, [9, 9, 9, 9]);
    expect((await SyncStore.open()).recordFor('a')!.path,
        '2023/07/IMG_1 (1).DNG');
    await cleanup();
    expect(phone.deleteRequests, [
      ['a']
    ]);
  });

  test('a file that holds the same bytes is recorded without sending', () async {
    server.put('IMG_1.DNG', [1, 2, 3, 4]);
    photo('a', [1, 2, 3, 4]);
    final outcome = await sync();
    expect((outcome.uploaded, outcome.skipped, server.uploads), (0, 1, 0));
  });

  test('two photos of the phone with one name and size are both sent', () async {
    server.sent['IMG_1.DNG'] = [1, 1, 1, 1];
    server.sent['IMG_1 (1).DNG'] = [2, 2, 2, 2];
    photo('a', [1, 1, 1, 1]);
    photo('b', [2, 2, 2, 2]);
    expect((await sync()).uploaded, 2);
    expect(server.month.keys, ['IMG_1.DNG', 'IMG_1 (1).DNG']);
  });

  test('records of the earlier version do not delete anything', () async {
    photo('a', [1, 2, 3, 4]);
    server.put('IMG_1.DNG', [9, 9, 9, 9]);
    File('${dir.path}/sync_state.json').writeAsStringSync(
        '{"version":3,"records":{"a":{"server":"${identity.key}","ino":100,'
        '"size":4,"mtime":1000,"ctime":1000,"localSize":4,'
        '"created":1690000000,"modified":1690000100,"path":"x"}}}');
    await cleanup();
    expect(phone.deleteRequests, isEmpty);
    expect((await sync()).notice, contains('作り直しています'));
  });

  test('a photo that is more than the file sent, or edited since, stays',
      () async {
    for (final id in ['whole', 'live', 'edited', 'later']) {
      server.sent['$id.HEIC'] = [1, 2, 3, 4];
      photo(id, [1, 2, 3, 4], title: '$id.HEIC', subtype: id == 'live' ? 8 : 0);
    }
    // iOS sends the original; the size is the edited picture's.
    phone.photos[2].size = 7;
    await sync();
    phone.photos[3].modified++;

    final result = await cleanup();
    expect(phone.deleteRequests, [
      ['whole']
    ]);
    expect(result.message, contains('3 件は端末に残しました'));
  });

  test('nothing is synced or deleted while the scope is not chosen', () async {
    photo('a', [1, 2, 3, 4]);
    await sync();
    final outcome = await sync(scope: AlbumScope.unset);
    expect(outcome.fatalError, contains('未設定'));
    await cleanup(scope: AlbumScope.unset);
    expect(phone.deleteRequests, isEmpty);
  });

  test('chosen albums that are gone do not widen to every photo', () async {
    photo('a', [1, 2, 3, 4]);
    photo('b', [5, 6, 7, 8], title: 'IMG_2.DNG');
    await sync();
    for (final albums in [
      ['gone'],
      <String>[],
    ]) {
      expect((await sync(scope: AlbumScope.selected, albums: albums)).fatalError,
          contains('見つかりません'));
      await cleanup(scope: AlbumScope.selected, albums: albums);
      expect(phone.deleteRequests, isEmpty);
    }
    phone.albums['x'] = ['b'];
    final outcome =
        await sync(scope: AlbumScope.selected, albums: ['x', 'gone']);
    expect(outcome.total, 1);
    expect(outcome.notice, contains('1 個が見つかりません'));
    await cleanup(scope: AlbumScope.selected, albums: ['x', 'gone']);
    expect(phone.deleteRequests, [
      ['b']
    ]);
  });
}
