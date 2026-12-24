import 'package:flutter/material.dart';
import 'package:photo_manager/photo_manager.dart';
import 'package:provider/provider.dart';

import '../services/app_settings.dart';
import '../state/app_state.dart';

/// 画面が返す選択: 端末のすべての写真か、選んだフォルダ (id -> 表示名、空にならない)。
typedef DeviceAlbumChoice = ({bool all, Map<String, String> albums});

/// 端末側の同期対象を選ぶ。「すべての写真」と「選んだフォルダだけ」は別の選択で、
/// フォルダが 1 つも選ばれていないことを「すべて」とは読まない。一覧を読めなかった
/// ときは確定できず、以前に選んだフォルダが一覧に無いときも、その行を残して見せる
/// (黙って外すと、整理と同期の範囲が変わる)。
class DeviceAlbumPickerScreen extends StatefulWidget {
  const DeviceAlbumPickerScreen({super.key});

  @override
  State<DeviceAlbumPickerScreen> createState() =>
      _DeviceAlbumPickerScreenState();
}

/// [count] is null for an album chosen before that the device does not list now.
typedef _AlbumRow = ({String id, String name, int? count});

class _DeviceAlbumPickerScreenState extends State<DeviceAlbumPickerScreen> {
  /// 件数を同時に尋ねるアルバムの数。
  static const int _countBatch = 8;

  List<_AlbumRow> _albums = [];
  late Set<String> _selected;

  /// null はまだどちらも選んでいない (初めて開いたとき)。
  bool? _all;
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    final app = context.read<AppState>();
    _selected = app.deviceAlbumIds.toSet();
    _all = switch (app.albumScope) {
      AlbumScope.unset => null,
      AlbumScope.all => true,
      AlbumScope.selected => false,
    };
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    final app = context.read<AppState>();
    final includeVideos = app.includeVideos;
    final savedIds = app.deviceAlbumIds;
    final savedNames = app.deviceAlbumsLabel.split(', ');
    try {
      final permission = await PhotoManager.requestPermissionExtend();
      if (!mounted) return;
      if (!permission.hasAccess) {
        setState(() => _error = '写真ライブラリへのアクセスが許可されていません');
        return;
      }
      final paths = [
        for (final p in await PhotoManager.getAssetPathList(
          type: includeVideos ? RequestType.common : RequestType.image,
        ))
          if (!p.isAll) p, // 「すべて」は別の選択で表す
      ];
      final rows = <_AlbumRow>[];
      for (var i = 0; i < paths.length; i += _countBatch) {
        if (!mounted) return;
        final batch = paths.skip(i).take(_countBatch).toList();
        final counts = await Future.wait(batch.map((p) => p.assetCountAsync));
        for (var j = 0; j < batch.length; j++) {
          rows.add((id: batch[j].id, name: batch[j].name, count: counts[j]));
        }
      }
      rows.sort((a, b) => b.count!.compareTo(a.count!));
      final listed = {for (final row in rows) row.id};
      final missing = <_AlbumRow>[
        for (final (i, id) in savedIds.indexed)
          if (!listed.contains(id))
            (
              id: id,
              name: savedNames.length == savedIds.length
                  ? savedNames[i]
                  : '名前の分からないフォルダ',
              count: null,
            ),
      ];
      if (!mounted) return;
      setState(() => _albums = [...missing, ...rows]);
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = 'フォルダ一覧を取得できません: $e');
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  bool get _canSave =>
      !_loading &&
      _error == null &&
      (_all == true || (_all == false && _selected.isNotEmpty));

  void _save() {
    final DeviceAlbumChoice choice = (
      all: _all!,
      albums: _all!
          ? const {}
          : {
              for (final row in _albums)
                if (_selected.contains(row.id)) row.id: row.name,
            },
    );
    Navigator.of(context).pop(choice);
  }

  String get _saveLabel => switch (_all) {
        null => '対象を選んでください',
        true => 'すべての写真を対象にする',
        false => _selected.isEmpty
            ? 'フォルダを選んでください'
            : '${_selected.length} 個のフォルダを対象にする',
      };

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('同期する端末フォルダ'),
        actions: [
          if (_all == false && _selected.isNotEmpty)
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
                    const SizedBox(height: 8),
                    const Text('いまの設定は変わっていません。',
                        textAlign: TextAlign.center),
                    const SizedBox(height: 12),
                    OutlinedButton(onPressed: _load, child: const Text('再試行')),
                  ],
                ),
              ),
            )
          : _loading
              ? const Center(child: CircularProgressIndicator())
              : RadioGroup<bool>(
                  groupValue: _all,
                  onChanged: (all) => setState(() => _all = all),
                  child: Column(
                    children: [
                      const RadioListTile<bool>(
                        value: true,
                        title: Text('端末のすべての写真'),
                      ),
                      const RadioListTile<bool>(
                        value: false,
                        title: Text('選んだフォルダだけ'),
                      ),
                      const Divider(height: 1),
                      Expanded(
                        child: _albums.isEmpty
                            ? const Center(child: Text('フォルダが見つかりません'))
                            : ListView.builder(
                                itemCount: _albums.length,
                                itemBuilder: (context, index) {
                                  final row = _albums[index];
                                  return CheckboxListTile(
                                    enabled: _all == false,
                                    value: _selected.contains(row.id),
                                    onChanged: (checked) => setState(() {
                                      if (checked == true) {
                                        _selected.add(row.id);
                                      } else {
                                        _selected.remove(row.id);
                                      }
                                    }),
                                    title: Text(row.name),
                                    subtitle: Text(row.count == null
                                        ? '以前に選んだフォルダ (いまは端末の一覧にありません)'
                                        : '${row.count} 件'),
                                    secondary: Icon(row.count == null
                                        ? Icons.folder_off
                                        : Icons.folder),
                                  );
                                },
                              ),
                      ),
                    ],
                  ),
                ),
      bottomNavigationBar: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: FilledButton.icon(
            icon: const Icon(Icons.check),
            label: Text(_saveLabel),
            onPressed: _canSave ? _save : null,
          ),
        ),
      ),
    );
  }
}
