import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rag_photo_sync/services/api_client.dart';
import 'package:rag_photo_sync/services/session_store.dart';
import 'package:rag_photo_sync/state/app_state.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/fake_http.dart';

// security-review-2026-10-07.md SC-30: logging out in the app ends the
// session on the server and the WebView's cookies too, not only what the
// device stored.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  Future<AppState> signedIn(FakeHttp http) async {
    SharedPreferences.setMockInitialValues({});
    FlutterSecureStorage.setMockInitialValues({});
    final app = AppState();
    await app.loadSettings();
    await SessionStore.write('rag_session=abc');
    app.api = ApiClient(
      baseUrl: 'http://server',
      sessionCookie: 'rag_session=abc',
      httpClientAdapter: http,
    );
    return app;
  }

  test('ends the server session and clears the WebView cookies', () async {
    final http = FakeHttp((options) => FakeHttp.json({}, status: 303));
    final app = await signedIn(http);
    var cleared = false;
    app.clearWebViewCookies = () async => cleared = true;

    await app.logout();

    expect(http.requests, hasLength(1));
    expect(http.requests.single.method, 'POST');
    expect(http.requests.single.path, '/api/auth/logout');
    expect(http.requests.single.headers['cookie'], 'rag_session=abc');
    expect(cleared, isTrue);
    expect(app.api, isNull);
    expect(await SessionStore.read(), isNull);
  });

  test('logs out on the device even when the server cannot be reached',
      () async {
    final http = FakeHttp((options) => throw StateError('offline'));
    final app = await signedIn(http);
    var cleared = false;
    app.clearWebViewCookies = () async => cleared = true;

    await app.logout();

    expect(cleared, isTrue);
    expect(app.api, isNull);
    expect(await SessionStore.read(), isNull);
  });

  test('the session counts as ended only when the server says so', () async {
    var status = 200;
    final app = await signedIn(
        FakeHttp((_) => FakeHttp.json({'uid': 1}, status: status)));
    expect(await app.sessionEnded(), isFalse);
    status = 401;
    expect(await app.sessionEnded(), isTrue);
    status = 502;
    expect(await app.sessionEnded(), isFalse);
  });
}
