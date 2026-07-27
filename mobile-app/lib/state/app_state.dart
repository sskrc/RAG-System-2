import 'dart:io';

import 'package:device_info_plus/device_info_plus.dart';
import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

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

  /// アップロード先ディレクトリの inode 番号と表示用パス
  int? destinationIno;
  String destinationPath = '';

  /// 同期先直下に作るフォルダ名 (この下に 端末名/年/月/ が掘られる)
  String remoteFolderName = 'PhotoSync';
  String deviceFolderName = '';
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

  /// 同期済み写真の端末からの自動削除。デフォルトは削除しない。
  CleanupMode cleanupMode = CleanupMode.none;
  int cleanupKeepDays = 90;
  int cleanupMinFreeGb = 5;

  late SharedPreferences _prefs;

  Future<void> init() async {
    _prefs = await SharedPreferences.getInstance();
    serverUrl = _prefs.getString('serverUrl');
    _sessionCookie = _prefs.getString('sessionCookie');
    destinationIno = _prefs.getInt('destinationIno');
    destinationPath = _prefs.getString('destinationPath') ?? '';
    remoteFolderName = _prefs.getString('remoteFolderName') ?? 'PhotoSync';
    deviceFolderName =
        _prefs.getString('deviceFolderName') ?? await _defaultDeviceName();
    wifiOnly = _prefs.getBool('wifiOnly') ?? true;
    includeVideos = _prefs.getBool('includeVideos') ?? false;
    deviceAlbumIds = _prefs.getStringList('deviceAlbumIds') ?? [];
    deviceAlbumsLabel = _prefs.getString('deviceAlbumsLabel') ?? '';
    allowedSsids = _prefs.getStringList('allowedSsids') ?? [];
    autoSync = _prefs.getBool('autoSync') ?? false;
    cleanupMode = cleanupModeFromName(_prefs.getString('cleanupMode'));
    cleanupKeepDays = _prefs.getInt('cleanupKeepDays') ?? 90;
    cleanupMinFreeGb = _prefs.getInt('cleanupMinFreeGb') ?? 5;

    final url = serverUrl;
    if (url == null || url.isEmpty) {
      status = AuthStatus.needsSetup;
      notifyListeners();
      return;
    }
    api = ApiClient(baseUrl: url, sessionCookie: _sessionCookie);
    try {
      final info = await api!.userInfo();
      _applyUserInfo(info);
      status = AuthStatus.ready;
    } catch (_) {
      // セッション失効 (backend 再起動で Cookie 鍵が変わる) など → 再ログインへ
      status = AuthStatus.needsSetup;
    }
    notifyListeners();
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
      api = client;
      serverUrl = url;
      _sessionCookie = null;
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
      api = client;
      serverUrl = url;
      _sessionCookie = cookieHeader;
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

  Future<void> setDestination(int ino, String path) async {
    destinationIno = ino;
    destinationPath = path;
    await _prefs.setInt('destinationIno', ino);
    await _prefs.setString('destinationPath', path);
    notifyListeners();
  }

  Future<void> setRemoteFolderName(String name) async {
    final v = name.trim().replaceAll(RegExp(r'[/\\]'), '_');
    remoteFolderName = v.isEmpty ? 'PhotoSync' : v;
    await _prefs.setString('remoteFolderName', remoteFolderName);
    notifyListeners();
  }

  Future<void> setDeviceFolderName(String name) async {
    final v = _sanitizeName(name);
    deviceFolderName = v;
    await _prefs.setString('deviceFolderName', v);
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
      await BackgroundSync.enable();
    } else {
      await BackgroundSync.disable();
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

  Future<String> _defaultDeviceName() async {
    try {
      final plugin = DeviceInfoPlugin();
      if (Platform.isAndroid) {
        return _sanitizeName((await plugin.androidInfo).model);
      }
      if (Platform.isIOS) {
        return _sanitizeName((await plugin.iosInfo).name);
      }
    } catch (_) {}
    return 'mobile';
  }

  static String _sanitizeName(String s) {
    final t = s.trim().replaceAll(RegExp(r'[/\\:*?"<>|\s]+'), '-');
    return t.isEmpty ? 'mobile' : t;
  }
}
