import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../models/server_identity.dart';
import '../services/api_client.dart';
import '../services/background_sync.dart';
import '../services/cleanup_service.dart';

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
      // セッション失効 (backend 再起動で Cookie 鍵が変わる) など → 再ログインへ
      status = AuthStatus.needsSetup;
    }
    notifyListeners();
  }

  /// 保存済みの設定を読む (サーバーには問い合わせない)。
  Future<void> loadSettings() async {
    _prefs = await SharedPreferences.getInstance();
    serverUrl = _prefs.getString('serverUrl');
    _sessionCookie = _prefs.getString('sessionCookie');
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
    final cookie = _sessionCookie;
    if (cookie == null) {
      await _prefs.remove('sessionCookie');
    } else {
      await _prefs.setString('sessionCookie', cookie);
    }
  }

  /// 同期中に 401/403 を受けたときに呼ばれ、再ログイン画面へ戻す。
  void markSessionExpired() {
    status = AuthStatus.needsSetup;
    notifyListeners();
  }

  Future<void> logout() async {
    _sessionCookie = null;
    api = null;
    username = null;
    await _prefs.remove('sessionCookie');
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

  /// WebView に注入するためのセッション Cookie 値 (rag_session= を除いた部分)。
  String? get sessionCookieValue {
    final cookie = _sessionCookie;
    if (cookie == null) return null;
    final eq = cookie.indexOf('=');
    return eq < 0 ? cookie : cookie.substring(eq + 1);
  }

}
