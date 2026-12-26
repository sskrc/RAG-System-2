import 'dart:async';

/// Passes on at most one update per [interval]: the first at once, and the
/// last of those that came too soon when the interval ends. A sync reports
/// twice per photo, and drawing the screen and posting the notification each
/// time cost more than anyone sees (Android drops notification updates that
/// come faster than about five a second).
class ProgressThrottle {
  ProgressThrottle(this.interval);

  final Duration interval;
  Timer? _timer;
  void Function()? _waiting;

  void call(void Function() update) {
    if (_timer != null) {
      _waiting = update;
      return;
    }
    update();
    _timer = Timer(interval, _next);
  }

  void _next() {
    _timer = null;
    final update = _waiting;
    _waiting = null;
    if (update != null) call(update);
  }

  /// Drops the update that waits. The end of a run is shown as itself, and
  /// nothing of the run may come after it.
  void stop() {
    _timer?.cancel();
    _timer = null;
    _waiting = null;
  }
}
