import 'package:flutter_test/flutter_test.dart';
import 'package:rag_photo_sync/services/progress_throttle.dart';

void main() {
  testWidgets('the first update at once, then the latest per interval',
      (tester) async {
    final shown = <int>[];
    final throttle = ProgressThrottle(const Duration(milliseconds: 200));
    for (var i = 1; i <= 5; i++) {
      throttle(() => shown.add(i));
    }
    expect(shown, [1]);
    await tester.pump(const Duration(milliseconds: 200));
    expect(shown, [1, 5]);
    // Nothing waits: the next one after the interval is shown at once again.
    await tester.pump(const Duration(milliseconds: 200));
    throttle(() => shown.add(6));
    expect(shown, [1, 5, 6]);
    throttle.stop();
  });

  testWidgets('nothing is shown after the end', (tester) async {
    final shown = <int>[];
    final throttle = ProgressThrottle(const Duration(milliseconds: 200));
    throttle(() => shown.add(1));
    throttle(() => shown.add(2));
    throttle.stop();
    await tester.pump(const Duration(seconds: 1));
    expect(shown, [1]);
  });
}
