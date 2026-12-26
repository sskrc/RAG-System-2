import 'package:flutter_test/flutter_test.dart';
import 'package:rag_photo_sync/services/api_client.dart';
import 'package:rag_photo_sync/services/origin.dart';

import 'support/fake_http.dart';

const server = 'http://192.0.2.10:28080';
const cookie = 'rag_session=secret';

void main() {
  group('sameOrigin', () {
    test('scheme, host and port must all agree', () {
      final base = Uri.parse(server);
      expect(sameOrigin(Uri.parse('$server/api/fs/files/x/a.pdf'), base), isTrue);
      expect(sameOrigin(Uri.parse('HTTP://192.0.2.10:28080/x'), base), isTrue);
      expect(sameOrigin(Uri.parse('http://192.0.2.10:28081/x'), base), isFalse);
      expect(sameOrigin(Uri.parse('https://192.0.2.10:28080/x'), base), isFalse);
      expect(sameOrigin(Uri.parse('http://attacker.example:28080/x'), base),
          isFalse);
      // A host that only starts like the server's.
      expect(sameOrigin(Uri.parse('http://192.0.2.10.attacker.example:28080/'),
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
      expect(api.cookieFor(Uri.parse('http://192.0.2.10:9980/x')), isNull);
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

  group('the gallery stays on the server\'s pages', () {
    GalleryNavigation go(String url, {bool isRedirect = false}) =>
        galleryNavigation(Uri.parse(server), Uri.parse(url),
            isRedirect: isRedirect);

    test('pages of the server open in it', () {
      expect(go('$server/photos'), GalleryNavigation.allow);
      expect(go('$server/api/fs/files/x/a.pdf'), GalleryNavigation.allow);
      expect(go('$server/', isRedirect: true), GalleryNavigation.allow);
      expect(go('about:blank'), GalleryNavigation.allow);
      expect(go('blob:$server/1234'), GalleryNavigation.allow);
    });

    test('other sites open in the browser', () {
      expect(go('https://attacker.example/login'), GalleryNavigation.external);
      // The same host on another port is another site.
      expect(go('http://192.0.2.10:9980/'), GalleryNavigation.external);
      expect(go('http://192.0.2.10:28080@attacker.example/'),
          GalleryNavigation.external);
      expect(go('mailto:a@example.com'), GalleryNavigation.external);
    });

    test('what neither shows is refused', () {
      for (final url in [
        'blob:https://attacker.example/1',
        'data:text/html,x',
        'javascript:1',
        'file:///etc/hosts',
        'intent://x#Intent;end',
      ]) {
        expect(go(url), GalleryNavigation.block, reason: url);
      }
    });

    test('the login and the logout are the app\'s', () {
      expect(go('$server/api/auth/login?return_to=%2Fphotos'),
          GalleryNavigation.login);
      expect(go('$server/api/auth/logout'), GalleryNavigation.logout);
      // Android, after the logout's form: the way to the provider's page.
      expect(go('https://idp.example/end-session', isRedirect: true),
          GalleryNavigation.serverRedirect);
    });
  });
}
