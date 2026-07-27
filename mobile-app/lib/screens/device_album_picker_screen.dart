import 'package:flutter/material.dart';
import 'package:photo_manager/photo_manager.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';

/// 端末側の同期対象フォルダ (アルバム) を複数選択する。
/// 何も選択しない場合は端末のすべての写真が同期対象になる。
class DeviceAlbumPickerScreen extends StatefulWidget {
  const DeviceAlbumPickerScreen({super.key});

  @override
  State<DeviceAlbumPickerScreen> createState() =>
      _DeviceAlbumPickerScreenState();
}

class _AlbumRow {
  final AssetPathEntity path;
  final int count;
  _AlbumRow(this.path, this.count);
}

class _DeviceAlbumPickerScreenState extends State<DeviceAlbumPickerScreen> {
  List<_AlbumRow> _albums = [];
  late Set<String> _selected;
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _selected = context.read<AppState>().deviceAlbumIds.toSet();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    final includeVideos = context.read<AppState>().includeVideos;
    try {
      final permission = await PhotoManager.requestPermissionExtend();
      if (!permission.hasAccess) {
        setState(() => _error = '写真ライブラリへのアクセスが許可されていません');
        return;
      }
      final paths = await PhotoManager.getAssetPathList(
        type: includeVideos ? RequestType.common : RequestType.image,
      );
      final rows = <_AlbumRow>[];
      for (final p in paths) {
        if (p.isAll) continue; // 「すべて」は未選択状態で表現する
        rows.add(_AlbumRow(p, await p.assetCountAsync));
      }
      rows.sort((a, b) => b.count.compareTo(a.count));
      if (!mounted) return;
      setState(() => _albums = rows);
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = 'フォルダ一覧を取得できません: $e');
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _save() {
    final idToName = <String, String>{
      for (final row in _albums)
        if (_selected.contains(row.path.id)) row.path.id: row.path.name,
    };
    Navigator.of(context).pop(idToName);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('同期する端末フォルダ'),
        actions: [
          if (_selected.isNotEmpty)
            TextButton(
              onPressed: () => setState(() => _selected.clear()),
              child: const Text('すべて解除'),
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
                    OutlinedButton(onPressed: _load, child: const Text('再試行')),
                  ],
                ),
              ),
            )
          : _loading
              ? const Center(child: CircularProgressIndicator())
              : Column(
                  children: [
                    Padding(
                      padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
                      child: Text(
                        '何も選択しない場合は端末のすべての写真が同期対象になります。',
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ),
                    Expanded(
                      child: _albums.isEmpty
                          ? const Center(child: Text('フォルダが見つかりません'))
                          : ListView.builder(
                              itemCount: _albums.length,
                              itemBuilder: (context, index) {
                                final row = _albums[index];
                                return CheckboxListTile(
                                  value: _selected.contains(row.path.id),
                                  onChanged: (checked) => setState(() {
                                    if (checked == true) {
                                      _selected.add(row.path.id);
                                    } else {
                                      _selected.remove(row.path.id);
                                    }
                                  }),
                                  title: Text(row.path.name),
                                  subtitle: Text('${row.count} 件'),
                                  secondary: const Icon(Icons.folder),
                                );
                              },
                            ),
                    ),
                  ],
                ),
      bottomNavigationBar: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: FilledButton.icon(
            icon: const Icon(Icons.check),
            label: Text(_selected.isEmpty
                ? 'すべての写真を対象にする'
                : '${_selected.length} 個のフォルダを対象にする'),
            onPressed: _loading ? null : _save,
          ),
        ),
      ),
    );
  }
}
