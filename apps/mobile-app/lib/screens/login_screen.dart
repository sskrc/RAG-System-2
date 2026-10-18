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

  @override
  Widget build(BuildContext context) {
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
                  const SizedBox(height: 32),
                  TextField(
                    controller: _urlController,
                    keyboardType: TextInputType.url,
                    autocorrect: false,
                    decoration: const InputDecoration(
                      labelText: 'サーバー URL',
                      hintText: 'http://192.168.1.10:28080',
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
