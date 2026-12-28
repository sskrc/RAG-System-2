import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../services/sync_service.dart';
import '../state/app_state.dart';
import '../widgets/failed_files_card.dart';
import 'manual_upload_screen.dart';

class SyncScreen extends StatelessWidget {
  const SyncScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final app = context.watch<AppState>();
    final sync = context.watch<SyncService>();
    final theme = Theme.of(context);
    final hasDestination = app.destinationIno != null;

    return Scaffold(
      appBar: AppBar(title: const Text('写真の同期')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Card(
            child: ListTile(
              leading: const Icon(Icons.folder),
              title: const Text('同期先'),
              subtitle: Text(
                hasDestination
                    ? '${app.destinationPath}/(年)/(月)/'
                    : '未設定 — 設定タブから同期先フォルダを選択してください',
              ),
            ),
          ),
          const SizedBox(height: 8),
          Card(
            child: Column(
              children: [
                ListTile(
                  leading: const Icon(Icons.history),
                  title: const Text('最終同期'),
                  subtitle: Text(
                      lastSyncLabel(sync.lastSyncAt, sync.lastSyncFailed)),
                ),
                const Divider(height: 1),
                ListTile(
                  leading: const Icon(Icons.photo),
                  title: const Text('同期済みの中で一番新しい撮影日時'),
                  subtitle: Text(_dateTimeLabel(sync.newestSyncedPhotoDate)),
                ),
              ],
            ),
          ),
          const SizedBox(height: 8),
          if (sync.phase != SyncPhase.idle)
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(_phaseLabel(sync.phase),
                        style: theme.textTheme.titleMedium),
                    const SizedBox(height: 12),
                    LinearProgressIndicator(
                      value: sync.total > 0
                          ? sync.processed / sync.total
                          : (sync.running ? null : 0),
                    ),
                    const SizedBox(height: 12),
                    Text('${sync.processed} / ${sync.total} 件処理'),
                    if (sync.notice != null)
                      Padding(
                        padding: const EdgeInsets.symmetric(vertical: 4),
                        child: Text(sync.notice!),
                      ),
                    Text('アップロード: ${sync.uploaded}  '
                        'スキップ: ${sync.skipped}  '
                        '失敗: ${sync.failed}'),
                    if (sync.currentName != null) ...[
                      const SizedBox(height: 4),
                      Text(
                        sync.currentName!,
                        style: theme.textTheme.bodySmall,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ],
                  ],
                ),
              ),
            ),
          if (sync.cleanupSummary != null)
            Card(
              child: ListTile(
                leading: const Icon(Icons.cleaning_services),
                title: const Text('端末の整理'),
                subtitle: Text(sync.cleanupSummary!),
              ),
            ),
          if (sync.fatalError != null)
            Card(
              color: theme.colorScheme.errorContainer,
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Text(
                  sync.fatalError!,
                  style: TextStyle(color: theme.colorScheme.onErrorContainer),
                ),
              ),
            ),
          if (sync.errors.isNotEmpty)
            FailedFilesCard(failed: sync.failed, errors: sync.errors),
          const SizedBox(height: 16),
          sync.running
              ? OutlinedButton.icon(
                  onPressed: sync.cancel,
                  icon: const Icon(Icons.stop),
                  label: const Text('キャンセル'),
                )
              : FilledButton.icon(
                  onPressed: hasDestination
                      ? () => context.read<SyncService>().start()
                      : null,
                  icon: const Icon(Icons.cloud_upload),
                  label: const Padding(
                    padding: EdgeInsets.symmetric(vertical: 12),
                    child: Text('同期を開始'),
                  ),
                ),
          const SizedBox(height: 8),
          OutlinedButton.icon(
            onPressed: hasDestination && !sync.running
                ? () => Navigator.of(context).push(MaterialPageRoute(
                    builder: (_) => const ManualUploadScreen()))
                : null,
            icon: const Icon(Icons.add_photo_alternate),
            label: const Padding(
              padding: EdgeInsets.symmetric(vertical: 12),
              child: Text('写真を選んでアップロード'),
            ),
          ),
          const SizedBox(height: 8),
          Text(
            '同期済みの写真は、端末内の履歴と、サーバー上のファイルの中身に照らして、送り直しません。'
            'アップロード済みの写真は「写真を選んでアップロード」画面でチェックマーク付きで表示されます。',
            style: theme.textTheme.bodySmall,
          ),
        ],
      ),
    );
  }

  /// The last sync's date, and how many photos it left behind
  /// (feature-gaps-2026-12-28.md).
  @visibleForTesting
  static String lastSyncLabel(DateTime? at, int failed) =>
      '${_dateTimeLabel(at)}'
      '${at != null && failed > 0 ? '（$failed 件は送れていません）' : ''}';

  static String _dateTimeLabel(DateTime? dt) {
    if (dt == null) return '(まだありません)';
    final local = dt.toLocal();
    String two(int n) => n.toString().padLeft(2, '0');
    return '${local.year}/${two(local.month)}/${two(local.day)} '
        '${two(local.hour)}:${two(local.minute)}';
  }

  String _phaseLabel(SyncPhase phase) {
    switch (phase) {
      case SyncPhase.idle:
        return '';
      case SyncPhase.preparing:
        return '準備中…';
      case SyncPhase.running:
        return '同期中…';
      case SyncPhase.done:
        return '完了';
      case SyncPhase.cancelled:
        return 'キャンセルしました';
      case SyncPhase.error:
        return 'エラー';
    }
  }
}
