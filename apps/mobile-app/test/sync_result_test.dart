import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:rag_photo_sync/models/server_identity.dart';
import 'package:rag_photo_sync/screens/cleanup_settings_screen.dart';
import 'package:rag_photo_sync/screens/sync_screen.dart';
import 'package:rag_photo_sync/services/api_client.dart';
import 'package:rag_photo_sync/services/cleanup_service.dart';
import 'package:rag_photo_sync/services/sync_engine.dart';
import 'package:rag_photo_sync/services/sync_notification_service.dart';
import 'package:rag_photo_sync/state/app_state.dart';
import 'package:rag_photo_sync/widgets/failed_files_card.dart';

/// What the app says of photos that were not sent, and of those it deletes
/// (feature-gaps-2026-12-28.md).
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('the last sync names what it left behind', () {
    final at = DateTime(2026, 12, 28, 9, 5);
    expect(SyncScreen.lastSyncLabel(null, 0), '(まだありません)');
    expect(SyncScreen.lastSyncLabel(at, 0), '2026/12/28 09:05');
    expect(SyncScreen.lastSyncLabel(at, 3), '2026/12/28 09:05（3 件は送れていません）');
  });

  test('the notification says so in its title', () {
    String title(SyncOutcome o) => SyncNotificationService.resultText(o).title;
    expect(title(SyncOutcome()), '同期が完了しました');
    final some = SyncOutcome()..failed = 3;
    expect(title(some), contains('3 件は送れていません'));
    expect(SyncNotificationService.resultText(some).body, contains('失敗: 3件'));
    expect(title(SyncOutcome()..cancelled = true), '同期をキャンセルしました');
    final broken = SyncNotificationService.resultText(
        SyncOutcome()..fatalError = 'reason');
    expect(broken, (title: '同期に失敗しました', body: 'reason'));
  });

  testWidgets('the reasons unfold, within the height there is', (tester) async {
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: const SizedBox.expand(),
        bottomNavigationBar: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            FailedFilesCard(
              failed: 60,
              errors: [for (var i = 0; i < 50; i++) 'IMG_$i: HTTP 507'],
              maxHeight: 200,
            ),
          ],
        ),
      ),
    ));
    expect(find.text('IMG_0: HTTP 507'), findsNothing);
    await tester.tap(find.text('失敗したファイル (60)'));
    await tester.pumpAndSettle();
    expect(find.text('IMG_0: HTTP 507'), findsOneWidget);
    expect(tester.getSize(find.byType(SingleChildScrollView)).height, 200);
    await tester.scrollUntilVisible(find.text('ほか 10 件'), 400,
        scrollable: find.byType(Scrollable).last);
    expect(tester.takeException(), isNull);
  });

  group('the cleanup screen', () {
    Future<void> show(WidgetTester tester, AppState app, {bool isIOS = false}) =>
        tester.pumpWidget(ChangeNotifierProvider.value(
          value: app,
          child: MaterialApp(home: CleanupSettingsScreen(isIOS: isIOS)),
        ));

    for (final isIOS in [true, false]) {
      testWidgets('warns as it is on ${isIOS ? 'iOS' : 'Android'}',
          (tester) async {
        await show(tester, AppState(), isIOS: isIOS);
        await tester.tap(find.text('古い写真を端末から削除'));
        await tester.pumpAndSettle();
        final warning = tester
            .widget<Text>(find.descendant(
                of: find.byType(AlertDialog),
                matching: find.textContaining('同期済み')))
            .data!;
        expect(warning.contains('最近削除した項目'), isIOS);
        expect(warning.contains('端末には残りません'), !isIOS);
      });
    }

    testWidgets('cannot be started twice, and shows that it runs',
        (tester) async {
      // Held at the permission, before anything is looked at.
      final permission = Completer<int>();
      var asked = 0;
      const photos = MethodChannel('com.fluttercandies/photo_manager');
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(photos,
          (_) {
        asked++;
        return permission.future;
      });
      addTearDown(() => tester.binding.defaultBinaryMessenger
          .setMockMethodCallHandler(photos, null));
      final app = AppState()
        ..cleanupMode = CleanupMode.age
        ..api = ApiClient(baseUrl: 'http://server')
        ..serverIdentity = const ServerIdentity(uid: 1, rootCreatedMs: 1);
      await show(tester, app);
      final tile = find.widgetWithText(ListTile, '今すぐ整理を実行');
      await tester.tap(tile);
      await tester.pump();
      expect(tester.widget<ListTile>(tile).enabled, isFalse);
      expect(find.text('整理を実行しています…'), findsOneWidget);
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      await tester.tap(tile, warnIfMissed: false);
      await tester.pump();
      expect(asked, 1);

      permission.complete(2);
      await tester.pumpAndSettle();
      expect(tester.widget<ListTile>(tile).enabled, isTrue);
      expect(find.text('写真ライブラリへのアクセスが許可されていません'), findsOneWidget);
    });
  });
}
