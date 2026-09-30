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

  test('writing null forgets it everywhere', () async {
    SharedPreferences.setMockInitialValues({'sessionCookie': 'rag_session=old'});
    FlutterSecureStorage.setMockInitialValues({'sessionCookie': 'rag_session=x'});
    await SessionStore.write(null);
    expect(await SessionStore.read(), isNull);
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.containsKey('sessionCookie'), isFalse);
  });
}
