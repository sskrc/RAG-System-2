import 'package:flutter/foundation.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../models/server_identity.dart';
import '../services/api_client.dart';
import '../services/app_settings.dart';
import '../services/background_sync.dart';
import '../services/cleanup_service.dart';
import '../services/origin.dart';
import '../services/session_store.dart';

enum AuthStatus {
  loading,

  /// No server yet, or the server wants a login.
  needsSetup,

  /// The saved server did not answer as expected. That says nothing about the
  /// session, so it is kept (feature-gaps-2026-12-28.md).
  unreachable,
  ready,
}

/// サーバー接続情報・同期設定を保持するアプリ全体の状態。
class AppState extends ChangeNotifier {
  AuthStatus status = AuthStatus.loading;
  ApiClient? api;

  /// Why the login is asked for: the server refused the session the app had.
  bool sessionExpired = false;

  /// What went wrong while [status] is [AuthStatus.unreachable].
  String? unreachableDetail;

  /// Replaced in tests.
  @visibleForTesting
  ApiClient Function({required String baseUrl, String? sessionCookie})
      newClient = ApiClient.new;

  String? serverUrl;
  String? _sessionCookie;
  String? username;

  /// 接続中のサーバー (とその上のユーザー)。status が ready の間は必ずある。
  ServerIdentity? serverIdentity;

  /// アップロード先ディレクトリの inode 番号と表示用パス。
  /// どちらも prefs の destinationServer のサーバーでの値 (PA-173)。
  int? destinationIno;
  String destinationPath = '';

  bool wifiOnly = true;
  bool includeVideos = false;

  /// 同期対象にする端末側アルバム (photo_manager の AssetPathEntity.id)。
  /// 端末のすべての写真を対象にするかは [albumScope] が決める (空のリストは「すべて」ではない)。
  AlbumScope albumScope = AlbumScope.unset;
  List<String> deviceAlbumIds = [];
  String deviceAlbumsLabel = '';

  /// 同期を許可する Wi-Fi の SSID。空なら (wifiOnly 時) すべての Wi-Fi を許可。
  List<String> allowedSsids = [];

  /// Wi-Fi 接続時のバックグラウンド自動同期 (Android のみ)。
  bool autoSync = false;

  /// 自動同期の間隔 (秒)。アプリがフォアグラウンドの間はこの間隔どおりに動く。
  /// バックグラウンド (Android WorkManager) は OS 制約で 15 分未満にできない。
  int autoSyncIntervalSeconds = 300;

  /// 同期済み写真の端末からの自動削除。デフォルトは削除しない。
  CleanupMode cleanupMode = CleanupMode.none;
  int cleanupKeepDays = 90;
  int cleanupMinFreeGb = 5;

  late SharedPreferences _prefs;

  Future<void> init() async {
    await loadSettings();

    final url = serverUrl;
    if (url == null || url.isEmpty) {
      status = AuthStatus.needsSetup;
      notifyListeners();
      return;
    }
    api = newClient(baseUrl: url, sessionCookie: _sessionCookie);
    try {
      final info = await api!.userInfo();
      await adoptServer(await api!.serverIdentity(info));
      _applyUserInfo(info);
      _enter();
      return;
    } on ApiException catch (e) {
      if (e.isAuthError) {
        // セッション失効 (FS_SESSION_MAX_AGE_SECONDS 超え・FS_SESSION_GENERATION の変更) → 再ログインへ
        sessionExpired = _sessionCookie != null;
        status = AuthStatus.needsSetup;
      } else {
        _setUnreachable(e);
      }
    } catch (e) {
      _setUnreachable(e);
    }
    notifyListeners();
  }

  /// The session may well be alive (no network, the server restarting), so
  /// nothing saved is touched (feature-gaps-2026-12-28.md).
  void _setUnreachable(Object error) {
    status = AuthStatus.unreachable;
    unreachableDetail = '$error';
  }

  void _enter() {
    sessionExpired = false;
    unreachableDetail = null;
    status = AuthStatus.ready;
    notifyListeners();
  }

  /// Tries the saved server again with the saved session.
  Future<void> retry() async {
    if (status != AuthStatus.unreachable) return;
    status = AuthStatus.loading;
    notifyListeners();
    await init();
  }

  /// 保存済みの設定を読む (サーバーには問い合わせない)。
  Future<void> loadSettings() async {
    _prefs = await SharedPreferences.getInstance();
    serverUrl = AppSettings.serverUrl.read(_prefs);
    _sessionCookie = await SessionStore.read();
    destinationIno = AppSettings.destinationIno.read(_prefs);
    destinationPath = AppSettings.destinationPath.read(_prefs);
    wifiOnly = AppSettings.wifiOnly.read(_prefs);
    includeVideos = AppSettings.includeVideos.read(_prefs);
    deviceAlbumIds = List.of(AppSettings.deviceAlbumIds.read(_prefs));
    albumScope =
        AlbumScope.of(AppSettings.albumScope.read(_prefs), deviceAlbumIds);
    deviceAlbumsLabel = AppSettings.deviceAlbumsLabel.read(_prefs);
    allowedSsids = List.of(AppSettings.allowedSsids.read(_prefs));
    autoSync = AppSettings.autoSync.read(_prefs);
    autoSyncIntervalSeconds = AppSettings.autoSyncIntervalSeconds.read(_prefs);
    cleanupMode = cleanupModeFromName(AppSettings.cleanupMode.read(_prefs));
    cleanupKeepDays = AppSettings.cleanupKeepDays.read(_prefs);
    cleanupMinFreeGb = AppSettings.cleanupMinFreeGb.read(_prefs);
  }

  /// 接続したサーバーを覚え、同期先が別のサーバー (または作り直す前のこのサーバー) で
  /// 選んだものなら未設定に戻す。その inode 番号はここでは別のフォルダを指す (PA-173)。
  /// どのサーバーで選んだか記録の無い同期先 (PA-173 より前の設定) も戻す。
  Future<void> adoptServer(ServerIdentity identity) async {
    serverIdentity = identity;
    if (AppSettings.destinationServer.read(_prefs) != identity.key &&
        (destinationIno != null || AppSettings.destinationServer.isSet(_prefs))) {
      await clearDestination();
    }
  }

  static String normalizeUrl(String input) {
    var url = input.trim();
    while (url.endsWith('/')) {
      url = url.substring(0, url.length - 1);
    }
    return url;
  }

  /// 接続を試みる。戻り値: 'ok' | 'login-required' | エラーメッセージ。
  Future<String> connect(String inputUrl) async {
    final url = normalizeUrl(inputUrl);
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      return 'URL は http:// または https:// で始めてください';
    }
    // The saved session first, when it is this server's: it may still be
    // alive, and a login would start another. Never to another origin
    // (feature-gaps-2026-12-28.md).
    final cookie = _isSavedServer(url) ? _sessionCookie : null;
    final client = newClient(baseUrl: url, sessionCookie: cookie);
    try {
      // 認証無効サーバーなら Cookie が無くても成功する
      final info = await client.userInfo();
      final identity = await client.serverIdentity(info);
      api = client;
      serverUrl = url;
      _sessionCookie = cookie;
      await adoptServer(identity);
      _applyUserInfo(info);
      await _persistServer();
      _enter();
      return 'ok';
    } on ApiException catch (e) {
      if (e.isAuthError) {
        if (cookie != null) markSessionExpired();
        return 'login-required';
      }
      return '接続できません: $e';
    } catch (e) {
      return '接続できません: $e';
    }
  }

  bool _isSavedServer(String url) {
    final saved = Uri.tryParse(serverUrl ?? '');
    final target = Uri.tryParse(url);
    return saved != null && target != null && sameOrigin(saved, target);
  }

  /// WebView ログインで得た Cookie でセッションを確立する。
  Future<String> completeLogin(String inputUrl, String cookieHeader) async {
    final url = normalizeUrl(inputUrl);
    final client = newClient(baseUrl: url, sessionCookie: cookieHeader);
    try {
      final info = await client.userInfo();
      final identity = await client.serverIdentity(info);
      api = client;
      serverUrl = url;
      _sessionCookie = cookieHeader;
      await adoptServer(identity);
      _applyUserInfo(info);
      await _persistServer();
      _enter();
      return 'ok';
    } on ApiException catch (e) {
      return 'ログインの検証に失敗しました: $e';
    } catch (e) {
      return 'ログインの検証に失敗しました: $e';
    }
  }

  void _applyUserInfo(Map<String, dynamic> info) {
    username = info['username']?.toString();
  }

  Future<void> _persistServer() async {
    await AppSettings.serverUrl.write(_prefs, serverUrl!);
    await SessionStore.write(_sessionCookie);
  }

  /// 同期中に 401 (セッション切れ) を受けたときに呼ばれ、再ログイン画面へ戻す。
  void markSessionExpired() {
    sessionExpired = true;
    status = AuthStatus.needsSetup;
    notifyListeners();
  }

  /// サーバーが、アプリのセッションをもう受け付けないか。確かめられなければ false。
  Future<bool> sessionEnded() async {
    try {
      await api?.userInfo();
      return false;
    } on ApiException catch (e) {
      return e.isAuthError;
    }
  }

  /// WebView の Cookie を全部消す処理 (アプリのセッションも IdP のセッションも)。
  /// テストで差し替える。
  @visibleForTesting
  Future<void> Function() clearWebViewCookies = _clearAllWebViewCookies;

  static Future<void> _clearAllWebViewCookies() async {
    await CookieManager.instance().deleteAllCookies();
  }

  /// サーバーのセッションも、WebView の Cookie も終える
  /// (security-review-2026-10-07.md SC-30)。端末の保存を消すだけでは、
  /// サーバーの行は 7 日残り、ギャラリーのタブに入れたセッションの Cookie と
  /// IdP の Cookie も残って、次に「ログイン」を押した人がパスワード無しで同じ
  /// 利用者として入れた。サーバーに届かなくても (オフライン) 端末の側は消す。
  Future<void> logout() async {
    final client = api;
    if (client != null) {
      try {
        await client.logout();
      } catch (e) {
        debugPrint('サーバーのログアウトに失敗しました: $e');
      }
    }
    try {
      await clearWebViewCookies();
    } catch (e) {
      debugPrint('WebView の Cookie を消せませんでした: $e');
    }
    _sessionCookie = null;
    api = null;
    username = null;
    await SessionStore.write(null);
    sessionExpired = false;
    status = AuthStatus.needsSetup;
    notifyListeners();
  }

  /// 同期先を、いま接続しているサーバーのものとして保存する。
  Future<void> setDestination(int ino, String path) async {
    final identity = serverIdentity;
    if (identity == null) {
      throw StateError('サーバーに接続していないため同期先を保存できません');
    }
    destinationIno = ino;
    destinationPath = path;
    await AppSettings.destinationIno.write(_prefs, ino);
    await AppSettings.destinationPath.write(_prefs, path);
    await AppSettings.destinationServer.write(_prefs, identity.key);
    notifyListeners();
  }

  Future<void> clearDestination() async {
    destinationIno = null;
    destinationPath = '';
    await AppSettings.destinationIno.clear(_prefs);
    await AppSettings.destinationPath.clear(_prefs);
    await AppSettings.destinationServer.clear(_prefs);
    notifyListeners();
  }

  Future<void> setWifiOnly(bool value) async {
    wifiOnly = value;
    await AppSettings.wifiOnly.write(_prefs, value);
    notifyListeners();
  }

  Future<void> setIncludeVideos(bool value) async {
    includeVideos = value;
    await AppSettings.includeVideos.write(_prefs, value);
    notifyListeners();
  }

  /// 端末のすべての写真を同期の対象にする。
  Future<void> setAllPhotos() => _setAlbums(AlbumScope.all, const {});

  /// 端末側の同期対象アルバムを設定する (id -> 表示名)。
  Future<void> setDeviceAlbums(Map<String, String> idToName) {
    if (idToName.isEmpty) {
      throw ArgumentError.value(idToName, 'idToName', 'フォルダが選ばれていません');
    }
    return _setAlbums(AlbumScope.selected, idToName);
  }

  Future<void> _setAlbums(
      AlbumScope scope, Map<String, String> idToName) async {
    albumScope = scope;
    deviceAlbumIds = idToName.keys.toList();
    deviceAlbumsLabel = idToName.values.join(', ');
    // 途中で落ちても範囲が広がらない順に書く: 狭めるときは範囲を先に、
    // 「すべて」にするときは範囲を最後に。
    if (scope == AlbumScope.selected) {
      await AppSettings.albumScope.write(_prefs, scope.name);
    }
    await AppSettings.deviceAlbumIds.write(_prefs, deviceAlbumIds);
    await AppSettings.deviceAlbumsLabel.write(_prefs, deviceAlbumsLabel);
    if (scope == AlbumScope.all) {
      await AppSettings.albumScope.write(_prefs, scope.name);
    }
    notifyListeners();
  }

  Future<void> setAutoSync(bool value) async {
    autoSync = value;
    await AppSettings.autoSync.write(_prefs, value);
    if (value) {
      await BackgroundSync.enable(intervalSeconds: autoSyncIntervalSeconds);
    } else {
      await BackgroundSync.disable();
    }
    notifyListeners();
  }

  Future<void> setAutoSyncIntervalSeconds(int seconds) async {
    autoSyncIntervalSeconds = seconds < 10 ? 10 : seconds;
    await AppSettings.autoSyncIntervalSeconds.write(_prefs, autoSyncIntervalSeconds);
    if (autoSync) {
      await BackgroundSync.enable(intervalSeconds: autoSyncIntervalSeconds);
    }
    notifyListeners();
  }

  Future<void> setCleanupMode(CleanupMode mode) async {
    cleanupMode = mode;
    await AppSettings.cleanupMode.write(_prefs, mode.name);
    notifyListeners();
  }

  Future<void> setCleanupKeepDays(int days) async {
    cleanupKeepDays = days < 1 ? 1 : days;
    await AppSettings.cleanupKeepDays.write(_prefs, cleanupKeepDays);
    notifyListeners();
  }

  Future<void> setCleanupMinFreeGb(int gb) async {
    cleanupMinFreeGb = gb < 1 ? 1 : gb;
    await AppSettings.cleanupMinFreeGb.write(_prefs, cleanupMinFreeGb);
    notifyListeners();
  }

  Future<void> setAllowedSsids(List<String> ssids) async {
    allowedSsids =
        ssids.map((s) => s.trim()).where((s) => s.isNotEmpty).toList();
    await AppSettings.allowedSsids.write(_prefs, allowedSsids);
    notifyListeners();
  }

  /// WebView に注入するためのセッション Cookie の名前と値。
  /// 名前はサーバーが付けたもの (https なら `__Host-rag_session`)。
  ({String name, String value})? get sessionCookie {
    final cookie = _sessionCookie;
    if (cookie == null) return null;
    return splitSessionCookie(cookie);
  }

}
