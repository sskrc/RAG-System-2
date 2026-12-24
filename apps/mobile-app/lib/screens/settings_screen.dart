import 'package:flutter/material.dart';
import 'package:network_info_plus/network_info_plus.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:provider/provider.dart';

import '../services/app_settings.dart';
import '../services/background_sync.dart';
import '../services/cleanup_service.dart';
import '../services/sync_store.dart';
import '../state/app_state.dart';
import 'cleanup_settings_screen.dart';
import 'device_album_picker_screen.dart';
import 'folder_picker_screen.dart';

class SettingsScreen extends StatelessWidget {
  const SettingsScreen({super.key});

  void _showMessage(BuildContext context, String message) {
    ScaffoldMessenger.of(context)
        .showSnackBar(SnackBar(content: Text(message)));
  }

  Future<void> _pickDestination(BuildContext context) async {
    final app = context.read<AppState>();
    final result = await Navigator.of(context).push<({int ino, String path})>(
      MaterialPageRoute(builder: (_) => const FolderPickerScreen()),
    );
    if (result != null) {
      await app.setDestination(result.ino, result.path);
    }
  }

  Future<void> _pickDeviceAlbums(BuildContext context) async {
    final app = context.read<AppState>();
    final result = await Navigator.of(context).push<DeviceAlbumChoice>(
      MaterialPageRoute(builder: (_) => const DeviceAlbumPickerScreen()),
    );
    if (result == null) return;
    if (result.all) {
      await app.setAllPhotos();
    } else {
      await app.setDeviceAlbums(result.albums);
    }
  }

  /// 同期を許可する Wi-Fi (SSID) の管理ダイアログ。
  Future<void> _manageSsids(BuildContext context) async {
    final app = context.read<AppState>();
    final ssids = List<String>.from(app.allowedSsids);
    final controller = TextEditingController();

    final saved = await showDialog<bool>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, setState) {
          Future<void> addCurrent() async {
            // Android で SSID を取得するには位置情報の権限が必要
            final status = await Permission.locationWhenInUse.request();
            if (!status.isGranted) {
              if (context.mounted) {
                ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
                    content: Text('SSID の取得には位置情報の権限が必要です')));
              }
              return;
            }
            final raw = await NetworkInfo().getWifiName();
            final ssid = raw?.replaceAll('"', '') ?? '';
            if (ssid.isEmpty) {
              if (context.mounted) {
                ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
                    content:
                        Text('Wi-Fi 名を取得できません (Wi-Fi 接続と位置情報サービスを確認)')));
              }
              return;
            }
            setState(() {
              if (!ssids.contains(ssid)) ssids.add(ssid);
            });
          }

          void addManual() {
            final ssid = controller.text.trim();
            if (ssid.isEmpty) return;
            setState(() {
              if (!ssids.contains(ssid)) ssids.add(ssid);
              controller.clear();
            });
          }

          return AlertDialog(
            title: const Text('同期を許可する Wi-Fi'),
            content: SizedBox(
              width: double.maxFinite,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    '未登録の場合はすべての Wi-Fi で同期します。',
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                  const SizedBox(height: 8),
                  if (ssids.isEmpty)
                    const Padding(
                      padding: EdgeInsets.symmetric(vertical: 8),
                      child: Text('登録された Wi-Fi はありません'),
                    )
                  else
                    Wrap(
                      spacing: 8,
                      runSpacing: 4,
                      children: [
                        for (final ssid in ssids)
                          Chip(
                            label: Text(ssid),
                            onDeleted: () =>
                                setState(() => ssids.remove(ssid)),
                          ),
                      ],
                    ),
                  const SizedBox(height: 8),
                  OutlinedButton.icon(
                    icon: const Icon(Icons.wifi),
                    label: const Text('接続中の Wi-Fi を追加'),
                    onPressed: addCurrent,
                  ),
                  const SizedBox(height: 8),
                  Row(
                    children: [
                      Expanded(
                        child: TextField(
                          controller: controller,
                          decoration: const InputDecoration(
                            labelText: 'SSID を手入力',
                            isDense: true,
                          ),
                          onSubmitted: (_) => addManual(),
                        ),
                      ),
                      IconButton(
                        icon: const Icon(Icons.add),
                        onPressed: addManual,
                      ),
                    ],
                  ),
                ],
              ),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(context).pop(false),
                child: const Text('キャンセル'),
              ),
              FilledButton(
                onPressed: () => Navigator.of(context).pop(true),
                child: const Text('保存'),
              ),
            ],
          );
        },
      ),
    );
    if (saved == true) {
      await app.setAllowedSsids(ssids);
    }
  }

  Future<void> _editNumber(
    BuildContext context, {
    required String title,
    required String suffix,
    required int initial,
    required Future<void> Function(int) onSave,
  }) async {
    final controller = TextEditingController(text: '$initial');
    final value = await showDialog<int>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(title),
        content: TextField(
          controller: controller,
          autofocus: true,
          keyboardType: TextInputType.number,
          decoration: InputDecoration(suffixText: suffix),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: const Text('キャンセル'),
          ),
          FilledButton(
            onPressed: () =>
                Navigator.of(context).pop(int.tryParse(controller.text.trim())),
            child: const Text('保存'),
          ),
        ],
      ),
    );
    if (value != null && value > 0) await onSave(value);
  }

  String _intervalLabel(int seconds) {
    if (seconds < 60) return '$seconds 秒';
    if (seconds % 60 == 0) return '$seconds 秒 (${seconds ~/ 60} 分)';
    return '$seconds 秒 (${(seconds / 60).toStringAsFixed(1)} 分)';
  }

  String _cleanupModeLabel(AppState app) {
    switch (app.cleanupMode) {
      case CleanupMode.none:
        return '無効 (削除しない)';
      case CleanupMode.age:
        return '${app.cleanupKeepDays} 日より古い同期済み写真を削除';
      case CleanupMode.space:
        return '空き容量 ${app.cleanupMinFreeGb} GB 未満で古い同期済み写真を削除';
    }
  }

  Future<void> _resetHistory(BuildContext context) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('同期履歴をリセット'),
        content: const Text(
            '端末内の「アップロード済み」記録を消去します。次回の同期はすべての写真をサーバーと'
            '照らし合わせ直します (同じ名前・同じ大きさのファイルがサーバーにあれば読み出して比べ、'
            '中身も同じなら送らずに記録し直し、違えば名前を変えて送ります)。よろしいですか?'),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: const Text('キャンセル'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(context).pop(true),
            child: const Text('リセット'),
          ),
        ],
      ),
    );
    if (confirmed == true) {
      await SyncStore.clear();
      if (context.mounted) _showMessage(context, '同期履歴をリセットしました');
    }
  }

  Future<void> _logout(BuildContext context) async {
    final app = context.read<AppState>();
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('ログアウト'),
        content: const Text('サーバーとのセッションを破棄します。よろしいですか?'),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: const Text('キャンセル'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(context).pop(true),
            child: const Text('ログアウト'),
          ),
        ],
      ),
    );
    if (confirmed == true) await app.logout();
  }

  @override
  Widget build(BuildContext context) {
    final app = context.watch<AppState>();

    return Scaffold(
      appBar: AppBar(title: const Text('設定')),
      body: ListView(
        children: [
          ListTile(
            leading: const Icon(Icons.dns),
            title: Text(app.serverUrl ?? '未接続'),
            subtitle: Text('ユーザー: ${app.username ?? '-'}'),
            trailing: TextButton(
              onPressed: () => _logout(context),
              child: const Text('ログアウト'),
            ),
          ),
          const Divider(),
          ListTile(
            leading: const Icon(Icons.folder),
            title: const Text('同期先フォルダ'),
            subtitle: Text(
              app.destinationIno == null
                  ? '未設定 — タップして同期先フォルダを選択 (年/月ごとのフォルダはこの下に自動作成されます)'
                  : '${app.destinationPath}/(年)/(月)/',
            ),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => _pickDestination(context),
          ),
          ListTile(
            leading: const Icon(Icons.photo_library),
            title: const Text('同期する端末フォルダ'),
            subtitle: Text(
              switch (app.albumScope) {
                AlbumScope.unset => '未設定 — タップして「すべての写真」かフォルダを選択',
                AlbumScope.all => 'すべての写真',
                AlbumScope.selected => app.deviceAlbumsLabel,
              },
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
            ),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => _pickDeviceAlbums(context),
          ),
          const Divider(),
          SwitchListTile(
            secondary: const Icon(Icons.wifi),
            title: const Text('Wi-Fi 接続時のみ同期'),
            value: app.wifiOnly,
            onChanged: app.setWifiOnly,
          ),
          ListTile(
            enabled: app.wifiOnly,
            leading: const Icon(Icons.wifi_lock),
            title: const Text('同期を許可する Wi-Fi'),
            subtitle: Text(
              app.allowedSsids.isEmpty
                  ? 'すべての Wi-Fi'
                  : app.allowedSsids.join(', '),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
            ),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => _manageSsids(context),
          ),
          SwitchListTile(
            secondary: const Icon(Icons.videocam),
            title: const Text('動画も同期する'),
            value: app.includeVideos,
            onChanged: app.setIncludeVideos,
          ),
          SwitchListTile(
            secondary: const Icon(Icons.schedule),
            title: const Text('Wi-Fi 接続時に自動同期'),
            subtitle: Text(BackgroundSync.behaviorNote),
            value: app.autoSync,
            onChanged: app.setAutoSync,
          ),
          if (app.autoSync)
            ListTile(
              leading: const SizedBox(width: 24),
              title: const Text('自動同期の間隔'),
              subtitle: Text(_intervalLabel(app.autoSyncIntervalSeconds)),
              onTap: () => _editNumber(
                context,
                title: '自動同期の間隔',
                suffix: '秒',
                initial: app.autoSyncIntervalSeconds,
                onSave: app.setAutoSyncIntervalSeconds,
              ),
            ),
          const Divider(),
          ListTile(
            leading: const Icon(Icons.restart_alt),
            title: const Text('同期履歴をリセット'),
            onTap: () => _resetHistory(context),
          ),
          const Divider(),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
            child: Text(
              '上級者向け',
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ),
          // 端末から写真を消す破壊的な機能なので、専用画面に隔離している
          // (有効化時は CleanupSettingsScreen 側で警告を出す)
          ListTile(
            leading: const Icon(Icons.auto_delete),
            title: const Text('端末の空き容量管理 (自動削除)'),
            subtitle: Text(_cleanupModeLabel(app)),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => Navigator.of(context).push(MaterialPageRoute(
                builder: (_) => const CleanupSettingsScreen())),
          ),
        ],
      ),
    );
  }
}
