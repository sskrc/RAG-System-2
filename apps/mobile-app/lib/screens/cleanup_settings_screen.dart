import 'dart:io';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../services/cleanup_service.dart';
import '../state/app_state.dart';

/// 端末の空き容量管理 (同期済み写真の自動削除) の設定画面。
///
/// 端末から写真を消す破壊的な機能なので、設定タブ直下には置かず
/// この専用画面に隔離し、無効 → 有効に切り替えるときは警告ダイアログで
/// 明示的な確認を取る。
class CleanupSettingsScreen extends StatelessWidget {
  const CleanupSettingsScreen({super.key, @visibleForTesting this.isIOS});

  /// The device's own when null.
  final bool? isIOS;

  /// iOS keeps deleted photos in "Recently Deleted" for up to 40 days, and the
  /// space with them; on Android they are gone at once
  /// (feature-gaps-2026-12-28.md).
  bool get _isIOS => isIOS ?? Platform.isIOS;

  /// 無効 → 有効への切り替え時のみ警告を出してから反映する。
  Future<void> _changeMode(BuildContext context, CleanupMode mode) async {
    final app = context.read<AppState>();
    if (mode == app.cleanupMode) return;
    if (mode != CleanupMode.none && app.cleanupMode == CleanupMode.none) {
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          icon: const Icon(Icons.warning_amber),
          title: const Text('自動削除を有効にしますか?'),
          content: Text(
              'この機能は端末から写真を削除します。\n\n'
              '・対象は「同期済み」と記録された写真のみです (未同期・同期失敗のものは削除されません)\n'
              '${_isIOS ? '・削除した写真は「最近削除した項目」に最大 40 日残り、空き容量はすぐには増えません\n'
                  '・「最近削除した項目」から消えたあとに取り戻すには、サーバー側のファイルが必要です\n' : '・削除された写真は端末には残りません。取り戻すにはサーバー側のファイルが必要です\n'}'
              '・削除の実行時には OS の確認ダイアログが表示されます\n\n'
              '内容を理解した上で有効にしてください。'),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(false),
              child: const Text('キャンセル'),
            ),
            FilledButton(
              onPressed: () => Navigator.of(context).pop(true),
              child: const Text('理解して有効にする'),
            ),
          ],
        ),
      );
      if (confirmed != true) return;
    }
    await app.setCleanupMode(mode);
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
    String message;
    try {
      final result = await CleanupService.run(
        api: app.api,
        server: app.serverIdentity,
        mode: app.cleanupMode,
        keepDays: app.cleanupKeepDays,
        minFreeGb: app.cleanupMinFreeGb,
        includeVideos: app.includeVideos,
        albumScope: app.albumScope,
        albumIds: app.deviceAlbumIds,
      );
      message = result.message;
    } catch (e) {
      message = '整理できませんでした: $e';
    }
    messenger.showSnackBar(SnackBar(content: Text(message)));
  }

  @override
  Widget build(BuildContext context) {
    final app = context.watch<AppState>();

    return Scaffold(
      appBar: AppBar(title: const Text('端末の空き容量管理')),
      body: ListView(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
            child: Text(
              '同期済みの写真を端末から自動削除して空き容量を確保します。'
              '同期済みの写真のみが対象で、未同期・同期失敗のものは削除されません。'
              '${_isIOS ? '削除した写真は「最近削除した項目」に最大 40 日残り、空き容量が増えるのはそこから消えたあとです。' : '削除した写真は端末には残りません。'}'
              '有効化は慎重に行ってください。',
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ),
          RadioGroup<CleanupMode>(
            groupValue: app.cleanupMode,
            onChanged: (v) {
              if (v != null) _changeMode(context, v);
            },
            child: Column(
              children: [
                const RadioListTile<CleanupMode>(
                  value: CleanupMode.none,
                  title: Text('削除しない'),
                ),
                RadioListTile<CleanupMode>(
                  value: CleanupMode.age,
                  title: const Text('古い写真を端末から削除'),
                  subtitle:
                      Text('${app.cleanupKeepDays} 日より古い同期済み写真を削除'),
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
                  title: const Text('空き容量が少ないとき削除'),
                  subtitle: Text(
                      '空き容量が ${app.cleanupMinFreeGb} GB を下回ったら古い同期済み写真から削除'
                      '${_isIOS ? '(削除した写真は「最近削除した項目」に最大 40 日残り、'
                          'その間は空いたものとして数えます)' : ''}'),
                ),
              ],
            ),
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
          if (app.cleanupMode != CleanupMode.none) ...[
            const Divider(),
            // Also while the one after a sync runs: a second would only join it.
            ValueListenableBuilder<bool>(
              valueListenable: CleanupService.running,
              builder: (context, running, _) => ListTile(
                enabled: !running,
                leading: running
                    ? const SizedBox(
                        width: 24,
                        height: 24,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Icon(Icons.cleaning_services),
                title: const Text('今すぐ整理を実行'),
                subtitle: Text(running
                    ? '整理を実行しています…'
                    : '削除時は OS の確認ダイアログが表示されます'),
                onTap: () => _runCleanupNow(context),
              ),
            ),
          ],
        ],
      ),
    );
  }
}
