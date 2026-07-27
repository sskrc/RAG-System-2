import 'package:flutter/material.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';

/// サーバーの Web UI (写真ビュー) を埋め込む「ギャラリー」タブ。
/// 表示前にアプリが保持するセッション Cookie を WebView に注入する。
/// 一覧性を優先し、このタブ表示中はアプリのフッターを出さない
/// (戻る操作は AppBar の ← か端末の戻るボタン)。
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
    final value = app.sessionCookieValue;
    if (value != null && value.isNotEmpty) {
      await CookieManager.instance().setCookie(
        url: WebUri(url),
        name: 'rag_session',
        value: value,
        path: '/',
      );
    }
    return url;
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    return Scaffold(
      appBar: AppBar(
        leading: IconButton(
          icon: const Icon(Icons.arrow_back),
          tooltip: '同期画面へ戻る',
          onPressed: widget.onExit,
        ),
        title: const Text('ギャラリー'),
        actions: [
          IconButton(
            icon: const Icon(Icons.refresh),
            onPressed: () => _controller?.reload(),
          ),
        ],
      ),
      body: FutureBuilder<String?>(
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
              ),
              onWebViewCreated: (controller) => _controller = controller,
            ),
          );
        },
      ),
    );
  }
}
