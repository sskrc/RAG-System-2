import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:rag_photo_sync/screens/device_album_picker_screen.dart';
import 'package:rag_photo_sync/services/app_settings.dart';
import 'package:rag_photo_sync/state/app_state.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/fake_photos.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late FakePhotos phone;
  late AppState app;
  Object? popped;

  setUp(() {
    phone = FakePhotos();
    popped = 'nothing';
  });
  tearDown(() => phone.dispose());

  Future<void> open(WidgetTester tester, Map<String, Object> prefs) async {
    SharedPreferences.setMockInitialValues(prefs);
    FlutterSecureStorage.setMockInitialValues({});
    app = AppState();
    await app.loadSettings();
    await tester.pumpWidget(ChangeNotifierProvider.value(
      value: app,
      child: MaterialApp(
        home: Builder(
          builder: (context) => TextButton(
            onPressed: () async => popped = await Navigator.of(context).push(
                MaterialPageRoute<DeviceAlbumChoice>(
                    builder: (_) => const DeviceAlbumPickerScreen())),
            child: const Text('open'),
          ),
        ),
      ),
    ));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
  }

  bool canSave(WidgetTester tester) =>
      tester
          .widget<ButtonStyleButton>(find.ancestor(
              of: find.byIcon(Icons.check),
              matching: find.bySubtype<ButtonStyleButton>()))
          .onPressed !=
      null;

  const chosen = {
    'albumScope': 'selected',
    'deviceAlbumIds': ['x', 'y'],
    'deviceAlbumsLabel': 'Trip, Cats',
  };

  test('an empty list is never read as "all"', () {
    expect(AlbumScope.of(null, []), AlbumScope.unset);
    expect(AlbumScope.of(null, ['x']), AlbumScope.selected);
    expect(AlbumScope.of('selected', []), AlbumScope.selected);
    expect(AlbumScope.of('all', []), AlbumScope.all);
    expect(AlbumScope.of('junk', []), AlbumScope.unset);
  });

  testWidgets('a refused permission or a failed listing cannot be confirmed',
      (tester) async {
    phone.allowed = false;
    await open(tester, chosen);
    expect(find.textContaining('許可されていません'), findsOneWidget);
    expect(canSave(tester), isFalse);

    phone
      ..allowed = true
      ..listingFails = true;
    await tester.tap(find.text('再試行'));
    await tester.pumpAndSettle();
    expect(find.textContaining('取得できません'), findsOneWidget);
    expect(canSave(tester), isFalse);
  });

  testWidgets('a chosen album that is gone is shown and kept', (tester) async {
    phone.albums['x'] = [];
    await open(tester, chosen);
    expect(find.text('Cats'), findsOneWidget);
    expect(find.textContaining('一覧にありません'), findsOneWidget);
    await tester.tap(find.byIcon(Icons.check));
    await tester.pumpAndSettle();
    final choice = popped! as DeviceAlbumChoice;
    expect(choice.all, isFalse);
    expect(choice.albums.keys, unorderedEquals(['x', 'y']));
  });

  testWidgets('no album chosen is not "all"; "all" is chosen by itself',
      (tester) async {
    phone.albums['x'] = [];
    await open(tester, chosen);
    await tester.tap(find.text('すべて解除'));
    await tester.pumpAndSettle();
    expect(canSave(tester), isFalse);
    await tester.tap(find.text('端末のすべての写真'));
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.check));
    await tester.pumpAndSettle();
    expect((popped! as DeviceAlbumChoice).all, isTrue);
  });

  testWidgets('the first time nothing is chosen yet', (tester) async {
    await open(tester, {});
    expect(find.text('対象を選んでください'), findsOneWidget);
    expect(canSave(tester), isFalse);
  });

  testWidgets('100 albums are counted a few at a time', (tester) async {
    for (var i = 0; i < 100; i++) {
      phone.albums['a$i'] = [];
    }
    await open(tester, {});
    expect(phone.countsAtOnce, inInclusiveRange(2, 8));
    expect(find.byType(CheckboxListTile), findsWidgets);
  });
}
