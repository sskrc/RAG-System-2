import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rag_photo_sync/services/session_store.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    FlutterSecureStorage.setMockInitialValues({});
  });

  test('the session is kept in the secure storage, not in prefs', () async {
    await SessionStore.write('rag_session=abc');
    expect(await SessionStore.read(), 'rag_session=abc');
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString('sessionCookie'), isNull);
    expect(await const FlutterSecureStorage().read(key: 'sessionCookie'),
        'rag_session=abc');
  });

  test('a session an older version left in prefs is moved (PA-183)',
      () async {
    SharedPreferences.setMockInitialValues({'sessionCookie': 'rag_session=old'});
    expect(await SessionStore.read(), 'rag_session=old');
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.containsKey('sessionCookie'), isFalse);
    expect(await SessionStore.read(), 'rag_session=old');
  });

  test('the saved cookie keeps the name the server gave it (SR-10)', () {
    expect(sessionCookieNames, contains('__Host-rag_session'));
    expect(sessionCookieNames, contains('rag_session'));
    final secure = splitSessionCookie('__Host-rag_session=v3:abc=');
    expect(secure.name, '__Host-rag_session');
    expect(secure.value, 'v3:abc=');
    final plain = splitSessionCookie('rag_session=v3:abc');
    expect(plain.name, 'rag_session');
    expect(plain.value, 'v3:abc');
    final bare = splitSessionCookie('v3');
    expect(bare.name, 'rag_session');
    expect(bare.value, 'v3');
  });

  test('writing null forgets it everywhere', () async {
    SharedPreferences.setMockInitialValues({'sessionCookie': 'rag_session=old'});
    FlutterSecureStorage.setMockInitialValues({'sessionCookie': 'rag_session=x'});
    await SessionStore.write(null);
    expect(await SessionStore.read(), isNull);
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.containsKey('sessionCookie'), isFalse);
  });
}
