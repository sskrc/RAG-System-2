import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// The names the server gives its session cookie (api/auth.rs): with the
/// `__Host-` prefix on an https server, plain on an http one
/// (security-review-fixes-2026-10-06.md SR-10).
const sessionCookieNames = ['__Host-rag_session', 'rag_session'];

/// The name and the value of a saved `name=value` session cookie. One saved
/// without a name is taken as `rag_session`.
({String name, String value}) splitSessionCookie(String cookie) {
  final eq = cookie.indexOf('=');
  if (eq < 0) return (name: 'rag_session', value: cookie);
  return (name: cookie.substring(0, eq), value: cookie.substring(eq + 1));
}

/// Where the session cookie (`rag_session=...`) is kept: the Keychain on
/// iOS, the Keystore-backed storage on Android — not SharedPreferences,
/// which is a plain file that also went into Android's auto backup (PA-183).
///
/// The Keychain item is readable after the first unlock (the background sync
/// runs while the phone is locked) and never leaves this device. The app's
/// data is kept out of Android's backup and device transfer altogether
/// (AndroidManifest.xml, data_extraction_rules.xml), which this storage
/// needs anyway: its key stays in the
/// Keystore, so a restored copy could not be read.
class SessionStore {
  static const _key = 'sessionCookie';

  static const _storage = FlutterSecureStorage(
    iOptions: IOSOptions(
      accessibility: KeychainAccessibility.first_unlock_this_device,
    ),
  );

  /// The saved session, or null. A session left in SharedPreferences by an
  /// older version is moved here first.
  static Future<String?> read() async {
    final prefs = await SharedPreferences.getInstance();
    final legacy = prefs.getString(_key);
    if (legacy != null) {
      try {
        await _storage.write(key: _key, value: legacy);
        await prefs.remove(_key);
      } on PlatformException {
        // Left where it is; the next start tries again.
      }
      return legacy;
    }
    try {
      return await _storage.read(key: _key);
    } on PlatformException {
      // Unreadable (e.g. the key is gone): the same as logged out.
      return null;
    }
  }

  /// Saves [cookie], or forgets the session when it is null.
  static Future<void> write(String? cookie) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_key);
    if (cookie == null) {
      await _storage.delete(key: _key);
    } else {
      await _storage.write(key: _key, value: cookie);
    }
  }
}
