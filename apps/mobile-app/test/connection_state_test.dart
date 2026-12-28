import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:rag_photo_sync/screens/login_screen.dart';
import 'package:rag_photo_sync/services/api_client.dart';
import 'package:rag_photo_sync/services/session_store.dart';
import 'package:rag_photo_sync/state/app_state.dart';
import 'package:rag_photo_sync/widgets/leave_pushed_screens.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/fake_http.dart';

/// feature-gaps-2026-12-28.md: a server that cannot be reached is not an
/// ended session, and the app says which of the two it is.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  const saved = 'rag_session=abc';
  late FakeHttp http;
  late ResponseBody Function(RequestOptions) answer;

  ResponseBody signedIn(RequestOptions o) =>
      o.path == '/api/fs/user/info'
          ? FakeHttp.json({'uid': 1000, 'username': 'alice'})
          : FakeHttp.json({'id': 1, 'crtime': 1700000000000});
  ResponseBody refused(RequestOptions o) =>
      FakeHttp.json({'error': 'unauthorized'}, status: 401);
  ResponseBody offline(RequestOptions o) =>
      throw const SocketException('offline');

  Future<AppState> started(ResponseBody Function(RequestOptions) first,
      {String? cookie = saved}) async {
    SharedPreferences.setMockInitialValues({'serverUrl': 'http://server'});
    FlutterSecureStorage.setMockInitialValues({});
    await SessionStore.write(cookie);
    answer = first;
    http = FakeHttp((o) => answer(o));
    final app = AppState();
    app.newClient = ({required baseUrl, sessionCookie}) => ApiClient(
        baseUrl: baseUrl,
        sessionCookie: sessionCookie,
        httpClientAdapter: http);
    await app.init();
    return app;
  }

  group('opening the app', () {
    test('without reaching the server keeps the session, and retries with it',
        () async {
      final app = await started(offline);
      expect((app.status, app.sessionExpired), (AuthStatus.unreachable, false));
      expect(await SessionStore.read(), saved);
      answer = signedIn;
      await app.retry();
      expect(app.status, AuthStatus.ready);
      expect(app.unreachableDetail, isNull);
      expect(http.requests.last.headers['cookie'], saved);
    });

    test('an error of the server is not an ended session', () async {
      final app = await started((_) => FakeHttp.json({}, status: 502));
      expect(app.status, AuthStatus.unreachable);
    });

    test('a refused session asks for the login and says so', () async {
      final app = await started(refused);
      expect((app.status, app.sessionExpired), (AuthStatus.needsSetup, true));
    });

    test('after a logout nothing has expired', () async {
      final app = await started(refused, cookie: null);
      expect((app.status, app.sessionExpired), (AuthStatus.needsSetup, false));
    });
  });

  group('connecting', () {
    test('to the saved server takes up the saved session', () async {
      final app = await started(offline);
      answer = signedIn;
      expect(await app.connect('http://server/'), 'ok');
      expect(http.requests.last.headers['cookie'], saved);
      expect(await SessionStore.read(), saved);
      expect(app.sessionCookie?.value, 'abc');
    });

    test('goes to the login when that session has ended', () async {
      final app = await started(offline);
      answer = refused;
      expect(await app.connect('http://server'), 'login-required');
      expect((app.status, app.sessionExpired), (AuthStatus.needsSetup, true));
    });

    test('keeps the session when the server is still away', () async {
      final app = await started(offline);
      expect(await app.connect('http://server'), startsWith('接続できません'));
      expect(app.status, AuthStatus.unreachable);
      expect(await SessionStore.read(), saved);
    });

    test('to another origin never sends it', () async {
      for (final other in [
        'http://other',
        'https://server',
        'http://server:8080',
      ]) {
        final app = await started(offline);
        http.requests.clear();
        answer = refused;
        expect(await app.connect(other), 'login-required');
        expect(app.sessionExpired, isFalse);
        answer = signedIn;
        expect(await app.connect(other), 'ok');
        expect(http.requests, isNotEmpty);
        for (final request in http.requests) {
          expect(request.headers.containsKey('cookie'), isFalse);
        }
        // The other server's session (none) replaces it.
        expect(await SessionStore.read(), isNull);
      }
    });
  });

  group('the login screen', () {
    Future<void> show(WidgetTester tester, AppState app) =>
        tester.pumpWidget(ChangeNotifierProvider.value(
          value: app,
          child: const MaterialApp(home: LoginScreen()),
        ));

    testWidgets('says the server is away and offers to try again',
        (tester) async {
      final app = (await tester.runAsync(() => started(offline)))!;
      await show(tester, app);
      expect(find.text('サーバーに届きません'), findsOneWidget);
      answer = signedIn;
      await tester.runAsync(() async {
        await tester.tap(find.text('再試行'));
        await Future<void>.delayed(const Duration(milliseconds: 100));
      });
      expect(app.status, AuthStatus.ready);
    });

    testWidgets('says the session has ended', (tester) async {
      final app = (await tester.runAsync(() => started(refused)))!;
      await show(tester, app);
      expect(find.text('セッションが切れました'), findsOneWidget);
      expect(find.text('再試行'), findsNothing);
    });
  });

  testWidgets('leaving ready goes back to the first screen, nothing else does',
      (tester) async {
    final app = AppState()..status = AuthStatus.needsSetup;
    final key = GlobalKey<NavigatorState>();
    await tester.pumpWidget(ChangeNotifierProvider.value(
      value: app,
      child: LeavePushedScreens(
        navigatorKey: key,
        child: MaterialApp(navigatorKey: key, home: const Text('first')),
      ),
    ));
    void push() => key.currentState!
        .push(MaterialPageRoute<void>(builder: (_) => const Text('pushed')));

    push();
    await tester.pumpAndSettle();
    // The login's own screen stays while the reason changes.
    app.markSessionExpired();
    await tester.pumpAndSettle();
    expect(find.text('pushed'), findsOneWidget);

    app.status = AuthStatus.ready;
    app.notifyListeners();
    await tester.pumpAndSettle();
    expect(find.text('pushed'), findsOneWidget);

    app.markSessionExpired();
    await tester.pumpAndSettle();
    expect(find.text('pushed'), findsNothing);
    expect(find.text('first'), findsOneWidget);
  });
}
