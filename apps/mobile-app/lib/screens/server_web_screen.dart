import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:provider/provider.dart';

import '../services/api_client.dart';
import '../services/origin.dart';
import '../state/app_state.dart';

/// サーバーの Web UI (写真ビュー) を埋め込む「ギャラリー」タブ。
/// 表示前にアプリが保持するセッション Cookie を WebView に注入する。
/// 一覧性を優先し、このタブ表示中はヘッダーを出さない
/// (戻る操作は端末の戻るボタンで WebView 内履歴 → 同期タブの順に遡る)。
class ServerWebScreen extends StatefulWidget {
  /// ギャラリーから同期タブへ戻るときに呼ばれる。
  final VoidCallback? onExit;

  const ServerWebScreen({super.key, this.onExit});

  @override
  State<ServerWebScreen> createState() => _ServerWebScreenState();
}

class _ServerWebScreenState extends State<ServerWebScreen>
    with AutomaticKeepAliveClientMixin {
  InAppWebViewController? _controller;
  late final Future<String?> _prepared;

  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    _prepared = _prepare();
  }

  /// Cookie を注入してから表示する URL を返す。未接続なら null。
  Future<String?> _prepare() async {
    final app = context.read<AppState>();
    final url = app.serverUrl;
    if (url == null) return null;
    final cookie = app.sessionCookie;
    if (cookie != null && cookie.value.isNotEmpty) {
      // The attributes the server gives its own session cookie (api/auth.rs):
      // without HttpOnly the Web UI's scripts could read it (PA-171). Secure
      // only on https, or the WebView would not send it to an http server;
      // a `__Host-` name is always Secure, with Path=/ and no domain (SR-10).
      await CookieManager.instance().setCookie(
        url: WebUri(url),
        name: cookie.name,
        value: cookie.value,
        path: '/',
        isHttpOnly: true,
        isSecure: Uri.parse(url).isScheme('https') ||
            cookie.name.startsWith('__Host-'),
        sameSite: HTTPCookieSameSitePolicy.LAX,
      );
    }
    return url;
  }

  void _showMessage(String message) {
    if (!mounted) return;
    final messenger = ScaffoldMessenger.maybeOf(context);
    messenger?.showSnackBar(
      SnackBar(content: Text(message)),
    );
  }

  Future<void> _handleDownloadStartRequest(DownloadStartRequest request) async {
    final app = context.read<AppState>();
    final api = app.api;
    final serverUrl = app.serverUrl;
    if (api == null || serverUrl == null || serverUrl.isEmpty) {
      _showMessage('ダウンロードするにはサーバーに接続してください');
      return;
    }

    // Links in the Web UI can lead anywhere (shared documents, chat
    // citations). A download from another site goes to the system browser:
    // the app would fetch it with the session (PA-158).
    final url = request.url.uriValue;
    if (!sameOrigin(url, Uri.parse(serverUrl))) {
      if (url.isScheme('http') || url.isScheme('https')) {
        await InAppBrowser.openWithSystemBrowser(url: request.url);
      } else {
        _showMessage('このダウンロードはアプリでは保存できません');
      }
      return;
    }

    final filename = (request.suggestedFilename?.trim().isNotEmpty ?? false)
        ? request.suggestedFilename!.trim()
        : 'download';

    try {
      final file = await api.downloadToDirectory(
        url: url,
        suggestedFilename: filename,
      );
      if (!mounted) return;
      _showMessage('ダウンロードしました: ${file.path.split('/').last}');
    } on ApiException catch (e) {
      if (!mounted) return;
      _showMessage('ダウンロードに失敗しました: ${e.message}');
    } catch (e) {
      if (!mounted) return;
      _showMessage('ダウンロードに失敗しました: $e');
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    return Scaffold(
      body: SafeArea(
        child: FutureBuilder<String?>(
          future: _prepared,
          builder: (context, snapshot) {
            if (snapshot.connectionState != ConnectionState.done) {
              return const Center(child: CircularProgressIndicator());
            }
            final url = snapshot.data;
            if (url == null) {
              return const Center(child: Text('サーバーに接続していません'));
            }
            return PopScope(
              canPop: false,
              onPopInvokedWithResult: (didPop, _) async {
                final controller = _controller;
                if (didPop) return;
                // WebView 内の履歴を優先し、それも無ければ同期タブへ戻る
                if (controller != null && await controller.canGoBack()) {
                  await controller.goBack();
                } else {
                  widget.onExit?.call();
                }
              },
              child: InAppWebView(
                // 既定で写真ビューを開く (Web 側が /photos をタブとして解釈する)
                initialUrlRequest: URLRequest(url: WebUri('$url/photos')),
                initialSettings: InAppWebViewSettings(
                  thirdPartyCookiesEnabled: true,
                  useOnDownloadStart: true,
                ),
                onWebViewCreated: (controller) => _controller = controller,
                onDownloadStartRequest: (_, request) {
                  unawaited(_handleDownloadStartRequest(request));
                },
              ),
            );
          },
        ),
      ),
    );
  }
}
