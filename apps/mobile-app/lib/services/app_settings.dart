import 'package:shared_preferences/shared_preferences.dart';

/// Which photos of the device are synced (and may be cleaned up).
enum AlbumScope {
  /// Not chosen yet: nothing is synced.
  unset,

  /// Every photo of the device.
  all,

  /// The chosen albums only, also when none of them is there any more.
  selected;

  /// What prefs hold. Without a stored choice, albums picked before the
  /// choice existed keep their scope; an empty list is not taken for "all",
  /// which a failed listing could leave behind.
  static AlbumScope of(String? stored, List<String> albumIds) =>
      AlbumScope.values.asNameMap()[stored] ??
      (albumIds.isEmpty ? unset : selected);
}

/// The app's settings in SharedPreferences, each with its key and its
/// default: the screens (AppState) and the background sync (SyncConfig)
/// read the same entries, so the two cannot disagree on a default
/// (architecture-review-mobile-2026-10-19.md).
abstract final class AppSettings {
  static const serverUrl = OptionalStringSetting('serverUrl');

  /// The sync's destination folder, and the `ServerIdentity.key` of the
  /// server it was picked on (an inode number means another folder on
  /// another server, PA-173).
  static const destinationIno = OptionalIntSetting('destinationIno');
  static const destinationPath = StringSetting('destinationPath', '');
  static const destinationServer = OptionalStringSetting('destinationServer');

  static const wifiOnly = BoolSetting('wifiOnly', true);
  static const allowedSsids = StringListSetting('allowedSsids');
  static const includeVideos = BoolSetting('includeVideos', false);

  /// Which photos of the device to sync, by [AlbumScope.name]; the chosen
  /// albums, and their names for the screen. That it is all of them is a
  /// choice of its own: an empty list of albums never means it.
  static const albumScope = OptionalStringSetting('albumScope');
  static const deviceAlbumIds = StringListSetting('deviceAlbumIds');
  static const deviceAlbumsLabel = StringSetting('deviceAlbumsLabel', '');

  static const autoSync = BoolSetting('autoSync', false);
  static const autoSyncIntervalSeconds = IntSetting('autoSyncIntervalSeconds', 300);

  /// `CleanupMode.name`; none is the mode's own default.
  static const cleanupMode = OptionalStringSetting('cleanupMode');
  static const cleanupKeepDays = IntSetting('cleanupKeepDays', 90);
  static const cleanupMinFreeGb = IntSetting('cleanupMinFreeGb', 5);
}

class BoolSetting {
  const BoolSetting(this.key, this.fallback);
  final String key;
  final bool fallback;
  bool read(SharedPreferences prefs) => prefs.getBool(key) ?? fallback;
  Future<bool> write(SharedPreferences prefs, bool value) => prefs.setBool(key, value);
}

class IntSetting {
  const IntSetting(this.key, this.fallback);
  final String key;
  final int fallback;
  int read(SharedPreferences prefs) => prefs.getInt(key) ?? fallback;
  Future<bool> write(SharedPreferences prefs, int value) => prefs.setInt(key, value);
}

class StringSetting {
  const StringSetting(this.key, this.fallback);
  final String key;
  final String fallback;
  String read(SharedPreferences prefs) => prefs.getString(key) ?? fallback;
  Future<bool> write(SharedPreferences prefs, String value) => prefs.setString(key, value);
  Future<bool> clear(SharedPreferences prefs) => prefs.remove(key);
}

class StringListSetting {
  const StringListSetting(this.key);
  final String key;
  List<String> read(SharedPreferences prefs) => prefs.getStringList(key) ?? const [];
  Future<bool> write(SharedPreferences prefs, List<String> value) => prefs.setStringList(key, value);
}

/// A setting with no default: absent until it is set.
class OptionalStringSetting {
  const OptionalStringSetting(this.key);
  final String key;
  String? read(SharedPreferences prefs) => prefs.getString(key);
  bool isSet(SharedPreferences prefs) => prefs.containsKey(key);
  Future<bool> write(SharedPreferences prefs, String value) => prefs.setString(key, value);
  Future<bool> clear(SharedPreferences prefs) => prefs.remove(key);
}

class OptionalIntSetting {
  const OptionalIntSetting(this.key);
  final String key;
  int? read(SharedPreferences prefs) => prefs.getInt(key);
  Future<bool> write(SharedPreferences prefs, int value) => prefs.setInt(key, value);
  Future<bool> clear(SharedPreferences prefs) => prefs.remove(key);
}
