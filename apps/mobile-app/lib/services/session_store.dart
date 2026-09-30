import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Where the session cookie (`rag_session=...`) is kept: the Keychain on
/// iOS, the Keystore-backed storage on Android — not SharedPreferences,
/// which is a plain file that also went into Android's auto backup (PA-183).
///
/// The Keychain item is readable after the first unlock (the background sync
/// runs while the phone is locked) and never leaves this device. The app's
/// data is kept out of Android's backup and device transfer altogether
/// (setup.sh), which this storage needs anyway: its key stays in the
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
