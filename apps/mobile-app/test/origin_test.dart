import 'package:flutter_test/flutter_test.dart';
import 'package:rag_photo_sync/services/api_client.dart';
import 'package:rag_photo_sync/services/origin.dart';

import 'support/fake_http.dart';

const server = 'http://100.89.33.65:28080';
const cookie = 'rag_session=secret';

void main() {
  group('sameOrigin', () {
    test('scheme, host and port must all agree', () {
      final base = Uri.parse(server);
      expect(sameOrigin(Uri.parse('$server/api/fs/files/x/a.pdf'), base), isTrue);
      expect(sameOrigin(Uri.parse('HTTP://100.89.33.65:28080/x'), base), isTrue);
      expect(sameOrigin(Uri.parse('http://100.89.33.65:28081/x'), base), isFalse);
      expect(sameOrigin(Uri.parse('https://100.89.33.65:28080/x'), base), isFalse);
      expect(sameOrigin(Uri.parse('http://attacker.example:28080/x'), base),
          isFalse);
      // A host that only starts like the server's.
      expect(sameOrigin(Uri.parse('http://100.89.33.65.attacker.example:28080/'),
          base), isFalse);
    });

    test('the default port is the same as no port', () {
      expect(sameOrigin(Uri.parse('https://example.org:443/a'),
          Uri.parse('https://example.org')), isTrue);
      expect(sameOrigin(Uri.parse('http://example.org/a'),
          Uri.parse('http://example.org:80')), isTrue);
    });

    test('URLs without a host never match', () {
      final base = Uri.parse(server);
      expect(sameOrigin(Uri.parse('blob:$server/1234'), base), isFalse);
      expect(sameOrigin(Uri.parse('data:text/plain,hi'), base), isFalse);
      expect(sameOrigin(Uri.parse('/relative'), base), isFalse);
    });
  });

  group('the session cookie stays on the server (PA-158)', () {
    test('only requests to the server origin carry it', () {
      final api = ApiClient(baseUrl: server, sessionCookie: cookie);
      expect(api.cookieFor(Uri.parse('$server/api/fs/user/info')), cookie);
      expect(api.cookieFor(Uri.parse('https://attacker.example/report.pdf')),
          isNull);
      expect(api.cookieFor(Uri.parse('http://100.89.33.65:9980/x')), isNull);
      expect(ApiClient(baseUrl: server).cookieFor(Uri.parse('$server/x')),
          isNull);
    });

    test('API requests are sent with it', () async {
      final http = FakeHttp((_) => FakeHttp.json({'uid': 1000}));
      final api = ApiClient(
          baseUrl: server, sessionCookie: cookie, httpClientAdapter: http);
      await api.userInfo();
      expect(http.requests.single.headers['cookie'], cookie);
    });

    test('a download from another site is refused before any request',
        () async {
      final http = FakeHttp((_) => FakeHttp.json({}));
      final api = ApiClient(
          baseUrl: server, sessionCookie: cookie, httpClientAdapter: http);
      await expectLater(
        api.downloadToDirectory(
          url: Uri.parse('https://attacker.example/report.pdf'),
          suggestedFilename: 'report.pdf',
        ),
        throwsArgumentError,
      );
      expect(http.requests, isEmpty);
    });
  });
}
