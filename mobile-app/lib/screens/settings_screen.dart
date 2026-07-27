import 'package:flutter/material.dart';
import 'package:network_info_plus/network_info_plus.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:provider/provider.dart';

import '../services/api_client.dart';
import '../services/background_sync.dart';
import '../services/cleanup_service.dart';
import '../services/sync_store.dart';
import '../state/app_state.dart';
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
    final result = await Navigator.of(context).push<Map<String, String>>(
      MaterialPageRoute(builder: (_) => const DeviceAlbumPickerScreen()),
    );
    if (result != null) {
      await app.setDeviceAlbums(result);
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

  Future<void> _editText(
    BuildContext context, {
    required String title,
    required String initial,
    required Future<void> Function(String) onSave,
  }) async {
    final controller = TextEditingController(text: initial);
    final value = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(title),
        content: TextField(controller: controller, autofocus: true),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: const Text('キャンセル'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(context).pop(controller.text),
            child: const Text('保存'),
          ),
        ],
      ),
    );
    if (value != null) await onSave(value);
  }

  /// 同期先直下の PhotoSync フォルダを写真インデックスのルートに登録する。
  Future<void> _registerPhotoRoot(BuildContext context) async {
    final app = context.read<AppState>();
    final api = app.api;
    final destIno = app.destinationIno;
    if (api == null || destIno == null) {
      _showMessage(context, '先に同期先フォルダを設定してください');
      return;
    }
    try {
      final children = await api.listChildren(destIno);
      final folder = children.where(
        (c) => c.isDirectory && c.name == app.remoteFolderName,
      );
      if (folder.isEmpty) {
        if (context.mounted) {
          _showMessage(context,
              '「${app.remoteFolderName}」フォルダがまだありません。先に一度同期を実行してください');
        }
        return;
      }
      await api.createPhotoRoot(folder.first.id);
      if (context.mounted) {
        _showMessage(context, '写真インデックスに登録しました。サーバー側でスキャンが始まります');
      }
    } on ApiException catch (e) {
      if (context.mounted) _showMessage(context, '登録に失敗しました: $e');
    } catch (e) {
      if (context.mounted) _showMessage(context, '登録に失敗しました: $e');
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

  Future<void> _runCleanupNow(BuildContext context) async {
    final app = context.read<AppState>();
    if (app.cleanupMode == CleanupMode.none) return;
    final messenger = ScaffoldMessenger.of(context);
    messenger.showSnackBar(const SnackBar(content: Text('整理を実行しています…')));
    final result = await CleanupService.run(
      mode: app.cleanupMode,
      keepDays: app.cleanupKeepDays,
      minFreeGb: app.cleanupMinFreeGb,
      includeVideos: app.includeVideos,
      albumIds: app.deviceAlbumIds,
    );
    messenger.hideCurrentSnackBar();
    messenger.showSnackBar(SnackBar(content: Text(result.message)));
  }

  Future<void> _resetHistory(BuildContext context) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('同期履歴をリセット'),
        content: const Text(
            '端末内の「アップロード済み」記録を消去します。次回の同期は全件をアップロード試行します'
            '(サーバーに既にあるファイルは 409 でスキップされます)。よろしいですか?'),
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
              app.destinationIno == null ? '未設定' : app.destinationPath,
            ),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => _pickDestination(context),
          ),
          ListTile(
            leading: const Icon(Icons.create_new_folder),
            title: const Text('保存フォルダ名'),
            subtitle: Text(app.remoteFolderName),
            onTap: () => _editText(
              context,
              title: '保存フォルダ名',
              initial: app.remoteFolderName,
              onSave: app.setRemoteFolderName,
            ),
          ),
          ListTile(
            leading: const Icon(Icons.smartphone),
            title: const Text('端末フォルダ名'),
            subtitle: Text(app.deviceFolderName),
            onTap: () => _editText(
              context,
              title: '端末フォルダ名',
              initial: app.deviceFolderName,
              onSave: app.setDeviceFolderName,
            ),
          ),
          ListTile(
            leading: const Icon(Icons.photo_library),
            title: const Text('同期する端末フォルダ'),
            subtitle: Text(
              app.deviceAlbumIds.isEmpty
                  ? 'すべての写真'
                  : app.deviceAlbumsLabel,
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
            subtitle: Text(BackgroundSync.isSupported
                ? 'アプリを起動していなくても、Wi-Fi 接続中に約15分間隔でバックグラウンド同期します'
                : 'この機能は Android のみ対応です'),
            value: app.autoSync && BackgroundSync.isSupported,
            onChanged: BackgroundSync.isSupported ? app.setAutoSync : null,
          ),
          const Divider(),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
            child: Text(
              '端末の空き容量管理 (同期済みの写真のみ削除。未同期・同期失敗のものは削除されません)',
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ),
          RadioListTile<CleanupMode>(
            value: CleanupMode.none,
            groupValue: app.cleanupMode,
            onChanged: (v) => app.setCleanupMode(v!),
            title: const Text('削除しない'),
          ),
          RadioListTile<CleanupMode>(
            value: CleanupMode.age,
            groupValue: app.cleanupMode,
            onChanged: (v) => app.setCleanupMode(v!),
            title: const Text('古い写真を端末から削除'),
            subtitle: Text('${app.cleanupKeepDays} 日より古い同期済み写真を削除'),
          ),
          if (app.cleanupMode == CleanupMode.age)
            ListTile(
              leading: const SizedBox(width: 24),
              title: const Text('保持期間'),
              subtitle: Text('${app.cleanupKeepDays} 日'),
              onTap: () => _editNumber(
                context,
                title: '保持期間',
                suffix: '日',
                initial: app.cleanupKeepDays,
                onSave: app.setCleanupKeepDays,
              ),
            ),
          RadioListTile<CleanupMode>(
            value: CleanupMode.space,
            groupValue: app.cleanupMode,
            onChanged: (v) => app.setCleanupMode(v!),
            title: const Text('空き容量が少ないとき削除'),
            subtitle: Text(
                '空き容量が ${app.cleanupMinFreeGb} GB を下回ったら古い同期済み写真から削除'),
          ),
          if (app.cleanupMode == CleanupMode.space)
            ListTile(
              leading: const SizedBox(width: 24),
              title: const Text('確保する空き容量'),
              subtitle: Text('${app.cleanupMinFreeGb} GB'),
              onTap: () => _editNumber(
                context,
                title: '確保する空き容量',
                suffix: 'GB',
                initial: app.cleanupMinFreeGb,
                onSave: app.setCleanupMinFreeGb,
              ),
            ),
          if (app.cleanupMode != CleanupMode.none)
            ListTile(
              leading: const Icon(Icons.cleaning_services),
              title: const Text('今すぐ整理を実行'),
              subtitle: const Text('削除時は OS の確認ダイアログが表示されます'),
              onTap: () => _runCleanupNow(context),
            ),
          const Divider(),
          ListTile(
            leading: const Icon(Icons.image_search),
            title: const Text('写真インデックスに登録'),
            subtitle: const Text('同期先をサーバーの写真ビューに表示させる'),
            onTap: () => _registerPhotoRoot(context),
          ),
          ListTile(
            leading: const Icon(Icons.restart_alt),
            title: const Text('同期履歴をリセット'),
            onTap: () => _resetHistory(context),
          ),
        ],
      ),
    );
  }
}
