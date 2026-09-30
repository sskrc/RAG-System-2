import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rag_photo_sync/models/server_identity.dart';
import 'package:rag_photo_sync/state/app_state.dart';
import 'package:shared_preferences/shared_preferences.dart';

const here = ServerIdentity(uid: 1000, rootCreatedMs: 1700000000000);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('ServerIdentity', () {
    test('is the uid and the creation time of the VFS root', () {
      final identity = ServerIdentity.fromJson(
        userInfo: {'uid': 1000, 'username': 'alice', 'is_admin': false},
        root: {'id': 1, 'name': '.', 'crtime': 1700000000000},
      );
      expect(identity, here);
      expect(identity.key, 'uid=1000;root=1700000000000');
      // The same server under another address is the same server.
      expect(
          ServerIdentity.fromJson(
              userInfo: {'uid': 1000}, root: {'crtime': 1700000000000}).key,
          identity.key);
    });

    test('a database made anew, or another user, is another identity', () {
      expect(const ServerIdentity(uid: 1000, rootCreatedMs: 1800000000000),
          isNot(here));
      expect(const ServerIdentity(uid: 1001, rootCreatedMs: 1700000000000),
          isNot(here));
    });

    test('refuses replies it cannot read', () {
      for (final (info, root) in [
        (<String, dynamic>{}, <String, dynamic>{'crtime': 1}),
        (<String, dynamic>{'uid': 1}, <String, dynamic>{}),
        (<String, dynamic>{'uid': '1'}, <String, dynamic>{'crtime': 1}),
        (<String, dynamic>{'uid': 1}, <String, dynamic>{'crtime': 0}),
      ]) {
        expect(() => ServerIdentity.fromJson(userInfo: info, root: root),
            throwsFormatException);
      }
    });
  });

  group('AppState binds the destination to the server (PA-173)', () {
    Future<AppState> appWith(Map<String, Object> prefs) async {
      SharedPreferences.setMockInitialValues(prefs);
      FlutterSecureStorage.setMockInitialValues({});
      final app = AppState();
      await app.loadSettings();
      return app;
    }

    Future<Map<String, Object?>> destinationPrefs() async {
      final prefs = await SharedPreferences.getInstance();
      return {
        'ino': prefs.getInt('destinationIno'),
        'path': prefs.getString('destinationPath'),
        'server': prefs.getString('destinationServer'),
      };
    }

    test('keeps a destination picked on this server', () async {
      final app = await appWith({
        'destinationIno': 57,
        'destinationPath': '/photos',
        'destinationServer': here.key,
      });
      await app.adoptServer(here);
      expect(app.destinationIno, 57);
      expect(app.serverIdentity, here);
      expect(await destinationPrefs(),
          {'ino': 57, 'path': '/photos', 'server': here.key});
    });

    test('drops a destination picked on another server', () async {
      final app = await appWith({
        'destinationIno': 57,
        'destinationPath': '/photos',
        'destinationServer': 'uid=1000;root=1600000000000',
      });
      await app.adoptServer(here);
      expect(app.destinationIno, isNull);
      expect(app.destinationPath, '');
      expect(await destinationPrefs(),
          {'ino': null, 'path': null, 'server': null});
    });

    test('drops a destination that says nothing of its server', () async {
      // Saved before PA-173: the ino may be from any server.
      final app = await appWith({
        'destinationIno': 57,
        'destinationPath': '/photos',
      });
      await app.adoptServer(here);
      expect(app.destinationIno, isNull);
    });

    test('a new destination is saved with the server it was picked on',
        () async {
      final app = await appWith({});
      await app.adoptServer(here);
      await app.setDestination(99, '/phone');
      expect(await destinationPrefs(),
          {'ino': 99, 'path': '/phone', 'server': here.key});
    });

    test('no destination can be saved before a server is known', () async {
      final app = await appWith({});
      expect(() => app.setDestination(99, '/phone'), throwsStateError);
    });
  });
}
