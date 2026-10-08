import 'package:flutter/foundation.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../models/server_identity.dart';
import '../services/api_client.dart';
import '../services/background_sync.dart';
import '../services/cleanup_service.dart';
import '../services/session_store.dart';

enum AuthStatus { loading, needsSetup, ready }

/// サーバー接続情報・同期設定を保持するアプリ全体の状態。
class AppState extends ChangeNotifier {
  AuthStatus status = AuthStatus.loading;
  ApiClient? api;

  String? serverUrl;
  String? _sessionCookie;
  String? username;
  bool isAdmin = false;

  /// 接続中のサーバー (とその上のユーザー)。status が ready の間は必ずある。
  ServerIdentity? serverIdentity;

  /// アップロード先ディレクトリの inode 番号と表示用パス。
  /// どちらも prefs の destinationServer のサーバーでの値 (PA-173)。
  int? destinationIno;
  String destinationPath = '';

  bool wifiOnly = true;
  bool includeVideos = false;

  /// 同期対象にする端末側アルバム (photo_manager の AssetPathEntity.id)。
  /// 空なら端末のすべての写真が対象。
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
    api = ApiClient(baseUrl: url, sessionCookie: _sessionCookie);
    try {
      final info = await api!.userInfo();
      await adoptServer(await api!.serverIdentity(info));
      _applyUserInfo(info);
      status = AuthStatus.ready;
    } catch (_) {
      // セッション失効 (FS_SESSION_MAX_AGE_SECONDS 超え・FS_SESSION_GENERATION の変更) や、サーバーに届かないとき → 再ログインへ
      status = AuthStatus.needsSetup;
    }
    notifyListeners();
  }

  /// 保存済みの設定を読む (サーバーには問い合わせない)。
  Future<void> loadSettings() async {
    _prefs = await SharedPreferences.getInstance();
    serverUrl = _prefs.getString('serverUrl');
    _sessionCookie = await SessionStore.read();
    destinationIno = _prefs.getInt('destinationIno');
    destinationPath = _prefs.getString('destinationPath') ?? '';
    wifiOnly = _prefs.getBool('wifiOnly') ?? true;
    includeVideos = _prefs.getBool('includeVideos') ?? false;
    deviceAlbumIds = _prefs.getStringList('deviceAlbumIds') ?? [];
    deviceAlbumsLabel = _prefs.getString('deviceAlbumsLabel') ?? '';
    allowedSsids = _prefs.getStringList('allowedSsids') ?? [];
    autoSync = _prefs.getBool('autoSync') ?? false;
    autoSyncIntervalSeconds = _prefs.getInt('autoSyncIntervalSeconds') ?? 300;
    cleanupMode = cleanupModeFromName(_prefs.getString('cleanupMode'));
    cleanupKeepDays = _prefs.getInt('cleanupKeepDays') ?? 90;
    cleanupMinFreeGb = _prefs.getInt('cleanupMinFreeGb') ?? 5;
  }

  /// 接続したサーバーを覚え、同期先が別のサーバー (または作り直す前のこのサーバー) で
  /// 選んだものなら未設定に戻す。その inode 番号はここでは別のフォルダを指す (PA-173)。
  /// どのサーバーで選んだか記録の無い同期先 (PA-173 より前の設定) も戻す。
  Future<void> adoptServer(ServerIdentity identity) async {
    serverIdentity = identity;
    if (_prefs.getString('destinationServer') != identity.key &&
        (destinationIno != null || _prefs.containsKey('destinationServer'))) {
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
    final client = ApiClient(baseUrl: url);
    try {
      // 認証無効サーバーならこれが素通しで成功する
      final info = await client.userInfo();
      final identity = await client.serverIdentity(info);
      api = client;
      serverUrl = url;
      _sessionCookie = null;
      await adoptServer(identity);
      _applyUserInfo(info);
      await _persistServer();
      status = AuthStatus.ready;
      notifyListeners();
      return 'ok';
    } on ApiException catch (e) {
      if (e.isAuthError) return 'login-required';
      return '接続できません: $e';
    } catch (e) {
      return '接続できません: $e';
    }
  }

  /// WebView ログインで得た Cookie でセッションを確立する。
  Future<String> completeLogin(String inputUrl, String cookieHeader) async {
    final url = normalizeUrl(inputUrl);
    final client = ApiClient(baseUrl: url, sessionCookie: cookieHeader);
    try {
      final info = await client.userInfo();
      final identity = await client.serverIdentity(info);
      api = client;
      serverUrl = url;
      _sessionCookie = cookieHeader;
      await adoptServer(identity);
      _applyUserInfo(info);
      await _persistServer();
      status = AuthStatus.ready;
      notifyListeners();
      return 'ok';
    } on ApiException catch (e) {
      return 'ログインの検証に失敗しました: $e';
    } catch (e) {
      return 'ログインの検証に失敗しました: $e';
    }
  }

  void _applyUserInfo(Map<String, dynamic> info) {
    username = info['username']?.toString();
    isAdmin = info['is_admin'] == true;
  }

  Future<void> _persistServer() async {
    await _prefs.setString('serverUrl', serverUrl!);
    await SessionStore.write(_sessionCookie);
  }

  /// 同期中に 401 (セッション切れ) を受けたときに呼ばれ、再ログイン画面へ戻す。
  void markSessionExpired() {
    status = AuthStatus.needsSetup;
    notifyListeners();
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
    await _prefs.setInt('destinationIno', ino);
    await _prefs.setString('destinationPath', path);
    await _prefs.setString('destinationServer', identity.key);
    notifyListeners();
  }

  Future<void> clearDestination() async {
    destinationIno = null;
    destinationPath = '';
    await _prefs.remove('destinationIno');
    await _prefs.remove('destinationPath');
    await _prefs.remove('destinationServer');
    notifyListeners();
  }

  Future<void> setWifiOnly(bool value) async {
    wifiOnly = value;
    await _prefs.setBool('wifiOnly', value);
    notifyListeners();
  }

  Future<void> setIncludeVideos(bool value) async {
    includeVideos = value;
    await _prefs.setBool('includeVideos', value);
    notifyListeners();
  }

  /// 端末側の同期対象アルバムを設定する (id -> 表示名)。空マップで「すべて」。
  Future<void> setDeviceAlbums(Map<String, String> idToName) async {
    deviceAlbumIds = idToName.keys.toList();
    deviceAlbumsLabel = idToName.values.join(', ');
    await _prefs.setStringList('deviceAlbumIds', deviceAlbumIds);
    await _prefs.setString('deviceAlbumsLabel', deviceAlbumsLabel);
    notifyListeners();
  }

  Future<void> setAutoSync(bool value) async {
    autoSync = value;
    await _prefs.setBool('autoSync', value);
    if (value) {
      await BackgroundSync.enable(intervalSeconds: autoSyncIntervalSeconds);
    } else {
      await BackgroundSync.disable();
    }
    notifyListeners();
  }

  Future<void> setAutoSyncIntervalSeconds(int seconds) async {
    autoSyncIntervalSeconds = seconds < 10 ? 10 : seconds;
    await _prefs.setInt('autoSyncIntervalSeconds', autoSyncIntervalSeconds);
    if (autoSync) {
      await BackgroundSync.enable(intervalSeconds: autoSyncIntervalSeconds);
    }
    notifyListeners();
  }

  Future<void> setCleanupMode(CleanupMode mode) async {
    cleanupMode = mode;
    await _prefs.setString('cleanupMode', mode.name);
    notifyListeners();
  }

  Future<void> setCleanupKeepDays(int days) async {
    cleanupKeepDays = days < 1 ? 1 : days;
    await _prefs.setInt('cleanupKeepDays', cleanupKeepDays);
    notifyListeners();
  }

  Future<void> setCleanupMinFreeGb(int gb) async {
    cleanupMinFreeGb = gb < 1 ? 1 : gb;
    await _prefs.setInt('cleanupMinFreeGb', cleanupMinFreeGb);
    notifyListeners();
  }

  Future<void> setAllowedSsids(List<String> ssids) async {
    allowedSsids =
        ssids.map((s) => s.trim()).where((s) => s.isNotEmpty).toList();
    await _prefs.setStringList('allowedSsids', allowedSsids);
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
