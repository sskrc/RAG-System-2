import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

import 'package:rag_photo_sync/services/background_sync.dart';

/// What android/ and ios/ hold for the app, which the repository tracks as
/// they are (architecture-review-mobile-2026-10-19.md).
void main() {
  test('the background task has one name on iOS and in Dart', () {
    final plist = File('ios/Runner/Info.plist').readAsStringSync();
    final delegate = File('ios/Runner/AppDelegate.swift').readAsStringSync();
    expect(plist, contains('<string>$backgroundSyncTaskId</string>'));
    expect(delegate, contains('withIdentifier: "$backgroundSyncTaskId"'));
  });

  test('the Android manifest asks for what the sync uses and backs nothing up', () {
    final manifest = File('android/app/src/main/AndroidManifest.xml').readAsStringSync();
    for (final permission in [
      'android.permission.INTERNET',
      'android.permission.READ_MEDIA_IMAGES',
      'android.permission.READ_MEDIA_VIDEO',
      'android.permission.ACCESS_MEDIA_LOCATION',
      'android.permission.ACCESS_FINE_LOCATION',
      'android.permission.POST_NOTIFICATIONS',
    ]) {
      expect(manifest, contains('android:name="$permission"'));
    }
    // The asset ids and the session's key are this device's (PA-174, PA-183).
    expect(manifest, contains('android:allowBackup="false"'));
    expect(manifest, contains('android:dataExtractionRules="@xml/data_extraction_rules"'));
    final rules = File('android/app/src/main/res/xml/data_extraction_rules.xml').readAsStringSync();
    for (final domain in ['root', 'file', 'database', 'sharedpref', 'external']) {
      expect(rules, contains('<exclude domain="$domain" path="." />'));
    }
  });
}
