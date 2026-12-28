import 'dart:async';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:photo_manager/photo_manager.dart';
import 'package:rag_photo_sync/models/server_identity.dart';
import 'package:rag_photo_sync/services/api_client.dart';
import 'package:rag_photo_sync/services/app_settings.dart';
import 'package:rag_photo_sync/services/cleanup_service.dart';
import 'package:rag_photo_sync/services/sync_engine.dart';
import 'package:rag_photo_sync/services/sync_service.dart';
import 'package:rag_photo_sync/services/sync_store.dart';
import 'package:rag_photo_sync/state/app_state.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/fake_http.dart';
import 'support/fake_photos.dart';

const identity = ServerIdentity(uid: 1000, rootCreatedMs: 1700000000000);

/// 10: the destination, 11: 2023, 12: 2023/07.
class FakeServer {
  final Map<String, ({int ino, Uint8List bytes})> month = {};
  int uploads = 0;
  final List<String> chunked = [];

  /// How long an upload takes to answer, and how many were under way at once.
  Duration uploadTakes = Duration.zero;
  int sending = 0;
  int sendingAtOnce = 0;

  /// Answers an upload instead of the server.
  ResponseBody? Function(String name)? onUpload;

  /// Answers a chunk instead of the server.
  FutureOr<ResponseBody> Function(int index)? onChunk;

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

  FutureOr<ResponseBody> respond(RequestOptions o) {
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
      return _upload(o.data as FormData);
    }
    if (path.startsWith('/api/fs/fs/upload/')) {
      final step = path.split('/')[5];
      chunked.add(step);
      if (step == 'init') return FakeHttp.json({'upload_id': 's1'});
      if (step == 'chunk') {
        return onChunk?.call(o.queryParameters['index'] as int) ??
            FakeHttp.json({});
      }
      if (step == 'abort') return ResponseBody.fromString('', 204);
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

  Future<ResponseBody> _upload(FormData form) async {
    uploads++;
    final name = form.files.single.value.filename!;
    sending++;
    if (sending > sendingAtOnce) sendingAtOnce = sending;
    if (uploadTakes > Duration.zero) await Future<void>.delayed(uploadTakes);
    sending--;
    final instead = onUpload?.call(name);
    if (instead != null) return instead;
    if (month.containsKey(name)) {
      return FakeHttp.json({'error': 'already_exists'}, status: 409);
    }
    put(name, sent[name] ?? List.filled(form.files.single.value.length, 0));
    return FakeHttp.json(_file(name));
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

  /// On iOS what `originFile` hands out is a copy, removed after the upload.
  SyncEngine engine({bool isIOS = false}) => SyncEngine(
        api: (_) => api,
        isIOS: isIOS,
        originFile: (a) async {
          final file = phone.photos.firstWhere((p) => p.id == a.id).file;
          return isIOS ? file.copy('${file.path}.copy') : file;
        },
      );

  SyncConfig config(
          [AlbumScope scope = AlbumScope.all,
          List<String> albums = const []]) =>
      SyncConfig(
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
      );

  Future<SyncOutcome> sync({
    AlbumScope scope = AlbumScope.all,
    List<String> albums = const [],
    bool Function()? shouldCancel,
    bool isIOS = false,
  }) =>
      engine(isIOS: isIOS)
          .run(config(scope, albums), shouldCancel: shouldCancel);

  Future<CleanupResult> cleanup({
    AlbumScope scope = AlbumScope.all,
    List<String> albums = const [],
    bool isIOS = false,
  }) =>
      CleanupService.run(
        isIOS: isIOS,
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

  test('an edit that keeps the size is sent, and what was sent before stays',
      () async {
    server.sent['IMG_1.DNG'] = [1, 2, 3, 4];
    server.sent['IMG_1 (1).DNG'] = [5, 6, 7, 8];
    final p = photo('a', [1, 2, 3, 4]);
    await sync();
    p.file.writeAsBytesSync([5, 6, 7, 8]);
    p.modified++;

    final again = await sync();
    expect((again.uploaded, again.skipped, again.failed), (1, 0, 0));
    expect(server.month['IMG_1.DNG']!.bytes, [1, 2, 3, 4]);
    expect(server.month['IMG_1 (1).DNG']!.bytes, [5, 6, 7, 8]);
    expect((await sync()).skipped, 1);
  });

  test('a changed time alone is compared, not sent again', () async {
    server.sent['IMG_1.DNG'] = [1, 2, 3, 4];
    photo('a', [1, 2, 3, 4]);
    await sync();
    phone.photos.single.modified++;
    final again = await sync();
    expect((again.uploaded, again.skipped, server.uploads), (0, 1, 1));
  });

  test('on iOS the original on the server does not let an edited photo go',
      () async {
    // The edit is not in the file iOS sends, and happens to have its size.
    server.sent['IMG_1.DNG'] = [1, 2, 3, 4];
    photo('a', [1, 2, 3, 4]);
    await sync(isIOS: true);
    phone.photos.single.modified++;
    for (var i = 0; i < 2; i++) {
      expect((await sync(isIOS: true)).skipped, 1);
      await cleanup();
      expect(phone.deleteRequests, isEmpty);
      phone.photos.single.modified++;
    }
  });

  test('a photo that has not changed is not asked for its size', () async {
    server.sent['IMG_1.DNG'] = [1, 2, 3, 4];
    photo('a', [1, 2, 3, 4]);
    await sync();
    phone.sizesAsked = 0;
    expect((await sync()).skipped, 1);
    expect(phone.sizesAsked, 0);
    // The auto-delete does ask.
    phone.photos.single.size = 5;
    await cleanup();
    expect(phone.sizesAsked, 1);
    expect(phone.deleteRequests, isEmpty);
  });

  test('sizes are asked for a hundred at a time', () async {
    final store = await SyncStore.openFile(File('${dir.path}/s.json'));
    final assets = [
      for (var i = 0; i < 250; i++)
        AssetEntity(
            id: '$i', typeInt: 1, width: 1, height: 1, createDateSecond: 7),
    ];
    for (final asset in assets) {
      photo(asset.id, [1]);
      await store.markSynced(
          asset.id,
          SyncRecord(
              server: identity.key, ino: 1, size: 1, mtime: 1, ctime: 1,
              localSize: 1, created: 7, modified: 0, path: 'x'));
    }
    final ids = await SyncEngine.upToDateIds(store, identity.key, assets);
    expect(ids, hasLength(250));
    expect(phone.sizesAtOnce, 100);
  });

  test('a cancelled sync is not the last sync', () async {
    photo('a', [1, 2, 3, 4]);
    final outcome = await sync(shouldCancel: () => true);
    expect((outcome.cancelled, outcome.processed), (true, 0));
    expect(await SyncEngine.lastSyncAt(), isNull);
    await sync();
    expect(await SyncEngine.lastSyncAt(), isNotNull);
  });

  test('the last sync says how many photos it could not send', () async {
    photo('a', [1, 2, 3, 4]);
    server.onUpload = (_) => FakeHttp.json({'message': 'full'}, status: 507);
    expect((await sync()).failed, 1);
    expect(await SyncEngine.lastSyncAt(), isNotNull);
    expect(await SyncEngine.lastSyncFailed(), 1);
    // A manual upload is not a sync.
    final asset =
        AssetEntity(id: 'a', typeInt: 1, width: 1, height: 1);
    server.onUpload = null;
    server.sent['IMG_1.DNG'] = [1, 2, 3, 4];
    await engine().uploadAssets(config(), [asset]);
    expect(await SyncEngine.lastSyncFailed(), 1);
    // The next clean sync takes it back.
    expect((await sync()).failed, 0);
    expect(await SyncEngine.lastSyncFailed(), 0);
  });

  test('the screen is told how many the last sync left behind', () async {
    FlutterSecureStorage.setMockInitialValues({});
    SharedPreferences.setMockInitialValues(
        {'lastSyncAt': '2026-12-28T09:05:00', 'lastSyncFailed': 3});
    final service = SyncService(AppState());
    await service.refreshSyncMeta(reload: true);
    expect((service.lastSyncAt, service.lastSyncFailed),
        (DateTime(2026, 12, 28, 9, 5), 3));
    service.dispose();
  });

  test('two cleanups at once are one, and the next one runs again', () async {
    server.sent['IMG_1.DNG'] = [1, 2, 3, 4];
    photo('a', [1, 2, 3, 4]);
    await sync();
    final both = [cleanup(), cleanup()];
    expect(CleanupService.running.value, isTrue);
    final results = await Future.wait(both);
    expect([for (final r in results) r.deletedCount], [1, 1]);
    expect(phone.deleteRequests, hasLength(1));
    expect(CleanupService.running.value, isFalse);
    // (The fake keeps the photo, so there is one to delete again.)
    await cleanup();
    expect(phone.deleteRequests, hasLength(2));
  });

  test('a cleanup that fails does not hold up the next', () async {
    phone.listingFails = true;
    await expectLater(cleanup(), throwsA(isA<PlatformException>()));
    expect(CleanupService.running.value, isFalse);
    phone.listingFails = false;
    expect((await cleanup()).deletedCount, 0);
  });

  test('the result says where the photos went', () async {
    server.sent['IMG_1.DNG'] = [1, 2, 3, 4];
    photo('a', [1, 2, 3, 4]);
    await sync();
    expect((await cleanup()).message, '1 件を端末から削除しました');
    expect((await cleanup(isIOS: true)).message, contains('最近削除した項目'));
  });

  test('an unexpected end keeps the records made before it', () async {
    server.sent['IMG_1.DNG'] = [1, 2, 3, 4];
    photo('a', [1, 2, 3, 4]);
    phone.pagesFailFrom = 1;
    expect((await sync()).fatalError, contains('エラー'));
    final onDisk =
        await SyncStore.openFile(File('${dir.path}/sync_state.json'));
    expect(onDisk.recordFor('a'), isNotNull);
  });

  test('a photo another isolate has sent meanwhile is not sent again',
      () async {
    photo('a', [1, 2, 3, 4]);
    server.sent['IMG_1.DNG'] = [1, 2, 3, 4];
    await sync();
    final other = await SyncStore.openFile(File('${dir.path}/sync_state.json'));
    final record = other.recordFor('a')!;
    await SyncStore.clear();
    // Recorded between the look at the page and the photo's turn.
    final outcome = await engine().run(config(), onProgress: (o) async {
      if (o.currentName == null && o.processed == 0) {
        await other.markSynced('a', record);
        await other.flush();
      }
    });
    expect((outcome.skipped, server.uploads), (1, 1));
  });

  group('several photos at once', () {
    setUp(() => server.uploadTakes = const Duration(milliseconds: 100));

    test('are sent side by side', () async {
      for (var i = 0; i < 12; i++) {
        photo('p$i', [1, 2, 3, 4], title: 'IMG_$i.DNG');
      }
      final took = Stopwatch()..start();
      final outcome = await sync();
      debugPrint('12 photos: ${took.elapsedMilliseconds} ms');
      expect((outcome.uploaded, outcome.processed), (12, 12));
      expect(server.sendingAtOnce, SyncEngine.photosAtOnce);
      final store = await SyncStore.open();
      expect([for (var i = 0; i < 12; i++) store.recordFor('p$i')],
          everyElement(isNotNull));
    });

    test('of one name wait for each other', () async {
      for (var i = 0; i < 4; i++) {
        photo('p$i', [1, 2, 3, i], title: 'image.jpg');
        server.sent[i == 0 ? 'image.jpg' : 'image ($i).jpg'] = [1, 2, 3, i];
      }
      final outcome = await sync();
      expect((outcome.uploaded, outcome.failed), (4, 0));
      // None was refused because another had just taken the name.
      expect((server.uploads, server.sendingAtOnce), (4, 1));
    });

    test('stop together when the session is gone', () async {
      for (var i = 0; i < 12; i++) {
        photo('p$i', [1, 2, 3, 4], title: 'IMG_$i.DNG');
      }
      server.onUpload = (name) => name == 'IMG_1.DNG'
          ? FakeHttp.json({'error': 'unauthorized'}, status: 401)
          : null;
      final outcome = await sync();
      expect(outcome.abortReason, SyncAbortReason.auth);
      expect(outcome.failed, 0);
      expect(server.uploads, lessThanOrEqualTo(SyncEngine.photosAtOnce + 1));
      // What was sent before is recorded, and nothing runs on behind.
      final recorded = server.month.length;
      await Future<void>.delayed(const Duration(milliseconds: 300));
      expect(server.month, hasLength(recorded));
    });
  });

  group('a photo sent in parts', () {
    setUp(() => photo('big', List.filled(9 * 1024 * 1024, 1)));

    test('gives the session up when a part fails', () async {
      server.onChunk = (index) => index == 0
          ? FakeHttp.json({})
          : FakeHttp.json({'error': 'x'}, status: 500);
      final outcome = await sync();
      expect((outcome.failed, outcome.uploaded), (1, 0));
      expect(server.chunked, ['init', 'chunk', 'chunk', 'abort']);
    });

    test('stops in the middle of a part when cancelled', () async {
      var cancelled = false;
      server.onChunk = (_) {
        cancelled = true;
        return Completer<ResponseBody>().future; // never answers
      };
      final outcome = await sync(shouldCancel: () => cancelled);
      expect((outcome.cancelled, outcome.failed, outcome.processed),
          (true, 0, 0));
      expect(outcome.errors, isEmpty);
      expect(server.chunked, ['init', 'chunk', 'abort']);
    });
  });
}
