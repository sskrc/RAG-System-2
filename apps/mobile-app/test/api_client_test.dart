import 'package:flutter_test/flutter_test.dart';
import 'package:rag_photo_sync/services/api_client.dart';

import 'support/fake_http.dart';

Map<String, dynamic> child(int id) =>
    {'id': id, 'parent_id': 10, 'name': 'f$id', 'kind': 'File', 'size': id};

void main() {
  test('only a 401 sends the user back to the login (PA-182)', () {
    expect(ApiException(401, 'x').isAuthError, isTrue);
    // No write permission on the destination: logging in again does not help.
    expect(ApiException(403, 'Write access denied').isAuthError, isFalse);
    expect(ApiException(403, 'Write access denied').isForbidden, isTrue);
    expect(ApiException(401, 'x').isForbidden, isFalse);
    expect(ApiException(null, 'network').isAuthError, isFalse);
    expect(ApiException(500, 'x').isForbidden, isFalse);
  });

  test('listChildren follows the pages to the end', () async {
    // 2500 children, served 1000 at a time as the server pages them.
    final http = FakeHttp((options) {
      final offset = options.queryParameters['offset'] as int;
      final limit = options.queryParameters['limit'] as int;
      final end = (offset + limit).clamp(0, 2500);
      return FakeHttp.json(
        [for (var i = offset; i < end; i++) child(i)],
        headers: {
          'x-has-more': '${end < 2500}',
          'x-next-offset': '$end',
        },
      );
    });
    final api = ApiClient(baseUrl: 'http://server', httpClientAdapter: http);
    final children = await api.listChildren(10);
    expect(children.length, 2500);
    expect(children.last.id, 2499);
    expect(http.requests.map((r) => r.queryParameters['offset']),
        [0, 1000, 2000]);
  });

  test('listChildren takes a reply without paging headers as whole', () async {
    final http = FakeHttp((_) => FakeHttp.json([child(1), child(2)]));
    final api = ApiClient(baseUrl: 'http://server', httpClientAdapter: http);
    expect((await api.listChildren(10)).length, 2);
    expect(http.requests.length, 1);
  });

  test('a failure carries the server\'s message, not its code (AR-8)', () async {
    final http = FakeHttp((_) => FakeHttp.json(
        {'error': 'forbidden', 'message': 'Write access denied'},
        status: 403));
    final api = ApiClient(baseUrl: 'http://server', httpClientAdapter: http);
    await expectLater(
      api.listChildren(10),
      throwsA(isA<ApiException>()
          .having((e) => e.statusCode, 'statusCode', 403)
          .having((e) => e.message, 'message', 'Write access denied')),
    );
  });

  test('serverIdentity reads the uid and the root creation time', () async {
    final http = FakeHttp((options) {
      expect(options.path, '/api/fs/metadata/1');
      return FakeHttp.json(
          {'id': 1, 'kind': 'Directory', 'name': '.', 'crtime': 1789951097362});
    });
    final api = ApiClient(baseUrl: 'http://server', httpClientAdapter: http);
    final identity = await api.serverIdentity({'uid': 1000});
    expect(identity.key, 'uid=1000;root=1789951097362');
  });
}
