import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:rag_photo_sync/main.dart';

void main() {
  testWidgets('初回起動はサーバー接続 (ログイン) 画面を表示する', (tester) async {
    SharedPreferences.setMockInitialValues({});
    FlutterSecureStorage.setMockInitialValues({});
    await tester.pumpWidget(const RagPhotoSyncApp());
    await tester.pumpAndSettle();

    expect(find.text('RAG Photo Sync'), findsOneWidget);
    expect(find.text('接続'), findsOneWidget);
  });
}
