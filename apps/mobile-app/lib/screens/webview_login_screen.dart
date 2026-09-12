import 'package:flutter/material.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';

/// Authentik OIDC ログインを WebView で行い、バックエンドが発行する
/// rag_session Cookie を取得して "rag_session=..." 形式で pop する。
class WebViewLoginScreen extends StatefulWidget {
  final String baseUrl;

  const WebViewLoginScreen({super.key, required this.baseUrl});

  @override
  State<WebViewLoginScreen> createState() => _WebViewLoginScreenState();
}

class _WebViewLoginScreenState extends State<WebViewLoginScreen> {
  static const _cookieName = 'rag_session';
  bool _done = false;
  late final Future<void> _prepared;

  @override
  void initState() {
    super.initState();
    // 失効した古いセッション Cookie が残っていると即 pop してしまうため先に消す
    _prepared = CookieManager.instance().deleteCookie(
      url: WebUri(widget.baseUrl),
      name: _cookieName,
    );
  }

  Future<void> _checkCookie() async {
    if (_done) return;
    final cookies = await CookieManager.instance()
        .getCookies(url: WebUri(widget.baseUrl));
    for (final cookie in cookies) {
      if (cookie.name == _cookieName) {
        _done = true;
        if (mounted) {
          Navigator.of(context).pop('$_cookieName=${cookie.value}');
        }
        return;
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('ログイン')),
      body: FutureBuilder<void>(
        future: _prepared,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          return InAppWebView(
            initialUrlRequest: URLRequest(
              url: WebUri('${widget.baseUrl}/api/auth/login?return_to=/'),
            ),
            initialSettings: InAppWebViewSettings(
              thirdPartyCookiesEnabled: true,
            ),
            onLoadStop: (controller, url) => _checkCookie(),
          );
        },
      ),
    );
  }
}
