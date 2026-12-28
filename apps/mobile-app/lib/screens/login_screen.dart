import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';
import 'webview_login_screen.dart';

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  late final TextEditingController _urlController;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _urlController = TextEditingController(
      text: context.read<AppState>().serverUrl ?? '',
    );
  }

  @override
  void dispose() {
    _urlController.dispose();
    super.dispose();
  }

  Future<void> _connect() async {
    final app = context.read<AppState>();
    final url = AppState.normalizeUrl(_urlController.text);
    setState(() => _busy = true);
    try {
      final result = await app.connect(url);
      if (!mounted) return;
      if (result == 'ok') return; // _RootGate が Home へ切り替える
      if (result != 'login-required') {
        _showMessage(result);
        return;
      }
      // OIDC ログイン (WebView) → rag_session Cookie を取得
      final cookie = await Navigator.of(context).push<String>(
        MaterialPageRoute(
          builder: (_) => WebViewLoginScreen(baseUrl: url),
        ),
      );
      if (!mounted) return;
      if (cookie == null) {
        _showMessage('ログインがキャンセルされました');
        return;
      }
      final verified = await app.completeLogin(url, cookie);
      if (!mounted) return;
      if (verified != 'ok') _showMessage(verified);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _showMessage(String message) {
    ScaffoldMessenger.of(context)
        .showSnackBar(SnackBar(content: Text(message)));
  }

  /// Why the app is here and not at the photos. Nothing on the first start and
  /// after a logout (feature-gaps-2026-12-28.md).
  Widget? _buildReason(AppState app) {
    final unreachable = app.status == AuthStatus.unreachable;
    if (!unreachable && !app.sessionExpired) return null;
    final theme = Theme.of(context);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              unreachable ? 'サーバーに届きません' : 'セッションが切れました',
              style: theme.textTheme.titleMedium,
            ),
            const SizedBox(height: 4),
            Text(
              unreachable
                  ? '${app.sessionCookie != null ? 'ログインは保存されています。' : ''}'
                      'ネットワークとサーバーを確認して、もう一度試してください'
                  : '「接続」からもう一度ログインしてください',
              style: theme.textTheme.bodyMedium,
            ),
            if (unreachable) ...[
              if (app.unreachableDetail != null) ...[
                const SizedBox(height: 4),
                Text(
                  app.unreachableDetail!,
                  style: theme.textTheme.bodySmall,
                  maxLines: 3,
                  overflow: TextOverflow.ellipsis,
                ),
              ],
              const SizedBox(height: 12),
              OutlinedButton.icon(
                onPressed: _busy ? null : app.retry,
                icon: const Icon(Icons.refresh),
                label: const Text('再試行'),
              ),
            ],
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final reason = _buildReason(context.watch<AppState>());
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 480),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Icon(Icons.cloud_sync, size: 64),
                  const SizedBox(height: 12),
                  Text(
                    'RAG Photo Sync',
                    textAlign: TextAlign.center,
                    style: Theme.of(context).textTheme.headlineSmall,
                  ),
                  const SizedBox(height: 4),
                  Text(
                    '端末の写真を RAG-System サーバーへ同期します',
                    textAlign: TextAlign.center,
                    style: Theme.of(context).textTheme.bodyMedium,
                  ),
                  if (reason != null) ...[
                    const SizedBox(height: 24),
                    reason,
                  ],
                  const SizedBox(height: 32),
                  TextField(
                    controller: _urlController,
                    keyboardType: TextInputType.url,
                    autocorrect: false,
                    decoration: const InputDecoration(
                      labelText: 'サーバー URL',
                      hintText: 'http://192.0.2.10:28080',
                      border: OutlineInputBorder(),
                    ),
                    onSubmitted: (_) => _busy ? null : _connect(),
                  ),
                  const SizedBox(height: 16),
                  FilledButton(
                    onPressed: _busy ? null : _connect,
                    child: _busy
                        ? const SizedBox(
                            width: 20,
                            height: 20,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Text('接続'),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
