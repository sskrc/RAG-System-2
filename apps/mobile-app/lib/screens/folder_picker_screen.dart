import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../models/inode.dart';
import '../services/api_client.dart';
import '../state/app_state.dart';

/// VFS のディレクトリを辿って同期先フォルダを選ぶ。
/// 選択結果は `(ino: int, path: String)` のレコードで pop される。
class FolderPickerScreen extends StatefulWidget {
  const FolderPickerScreen({super.key});

  @override
  State<FolderPickerScreen> createState() => _FolderPickerScreenState();
}

class _FolderPickerScreenState extends State<FolderPickerScreen> {
  /// VFS ルートの inode 番号 (FUSE 慣習で 1)
  static const int _rootIno = 1;

  final List<({int ino, String name})> _stack = [(ino: _rootIno, name: '')];
  List<Inode> _dirs = [];
  bool _loading = true;
  String? _error;

  /// The latest listing asked for: an answer for a folder left since then
  /// does not go under the folder shown now.
  int _request = 0;

  ({int ino, String name}) get _current => _stack.last;

  String get _displayPath =>
      '/${_stack.skip(1).map((e) => e.name).join('/')}'.replaceAll('//', '/');

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final api = context.read<AppState>().api;
    if (api == null) return;
    final request = ++_request;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final children = await api.listChildren(_current.ino);
      if (!mounted || request != _request) return;
      final dirs = children.where((c) => c.isDirectory).toList()
        ..sort((a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase()));
      setState(() => _dirs = dirs);
    } catch (e) {
      if (!mounted || request != _request) return;
      setState(() => _error = 'フォルダ一覧を取得できません: $e');
    } finally {
      if (mounted && request == _request) setState(() => _loading = false);
    }
  }

  void _descend(Inode dir) {
    _stack.add((ino: dir.id, name: dir.name));
    _load();
  }

  Future<void> _createFolder() async {
    final api = context.read<AppState>().api;
    if (api == null) return;
    final controller = TextEditingController();
    final name = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('新しいフォルダ'),
        content: TextField(
          controller: controller,
          autofocus: true,
          decoration: const InputDecoration(labelText: 'フォルダ名'),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: const Text('キャンセル'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(context).pop(controller.text.trim()),
            child: const Text('作成'),
          ),
        ],
      ),
    );
    if (name == null || name.isEmpty || !mounted) return;

    try {
      final created =
          await api.createDirectory(parentId: _current.ino, name: name);
      if (!mounted) return;
      _descend(created);
    } on ApiException catch (e) {
      if (!mounted) return;
      final message = switch (e.statusCode) {
        403 => 'この場所にフォルダを作成する権限がありません',
        409 => '同名のフォルダが既に存在します',
        _ => 'フォルダを作成できません: $e',
      };
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(message)));
    }
  }

  bool _ascend() {
    if (_stack.length <= 1) return false;
    _stack.removeLast();
    _load();
    return true;
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: _stack.length <= 1,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _ascend();
      },
      child: Scaffold(
        appBar: AppBar(
          title: Text(_displayPath == '/' ? 'ルート' : _displayPath,
              overflow: TextOverflow.ellipsis),
          actions: [
            IconButton(
              icon: const Icon(Icons.create_new_folder),
              tooltip: '新しいフォルダを作成',
              onPressed: _loading ? null : _createFolder,
            ),
          ],
        ),
        body: _error != null
            ? Center(
                child: Padding(
                  padding: const EdgeInsets.all(24),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(_error!, textAlign: TextAlign.center),
                      const SizedBox(height: 12),
                      OutlinedButton(
                          onPressed: _load, child: const Text('再試行')),
                    ],
                  ),
                ),
              )
            : _loading
                ? const Center(child: CircularProgressIndicator())
                : _dirs.isEmpty
                    ? const Center(child: Text('サブフォルダはありません'))
                    : ListView.builder(
                        itemCount: _dirs.length,
                        itemBuilder: (context, index) {
                          final dir = _dirs[index];
                          return ListTile(
                            leading: const Icon(Icons.folder),
                            title: Text(dir.name),
                            trailing: const Icon(Icons.chevron_right),
                            onTap: () => _descend(dir),
                          );
                        },
                      ),
        bottomNavigationBar: SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: FilledButton.icon(
              icon: const Icon(Icons.check),
              label: const Text('このフォルダを同期先にする'),
              // 一覧を読めていないフォルダは同期先にしない。
              onPressed: _loading || _error != null
                  ? null
                  : () => Navigator.of(context)
                      .pop((ino: _current.ino, path: _displayPath)),
            ),
          ),
        ),
      ),
    );
  }
}
