import 'dart:async';

/// Runs the photos of a sync a few at a time (performance-2026-12-26.md).
///
/// [start] waits for a free lane, so the caller walks the library no faster
/// than it is sent. A task that throws ends the run: the ones under way see
/// [stopped], no other begins, and [start] or [finish] throws what it threw.
class UploadLanes {
  UploadLanes(this._lanes);

  final int _lanes;
  final Set<Future<void>> _running = {};
  final Map<String, Future<void>> _turns = {};
  Object? _error;
  StackTrace? _trace;

  /// A task has thrown: the others are to give up what they are doing.
  bool get stopped => _error != null;

  Future<void> start(Future<void> Function() task) async {
    while (!stopped && _running.length >= _lanes) {
      await Future.any(_running);
    }
    if (stopped) return finish();
    late final Future<void> run;
    run = Future.sync(task).then<void>((_) {}, onError: (Object e, StackTrace s) {
      _error ??= e;
      _trace ??= s;
    }).whenComplete(() => _running.remove(run));
    _running.add(run);
  }

  /// Waits for what is under way, and throws what one of them threw.
  Future<void> finish() async {
    await settle();
    final error = _error;
    if (error != null) Error.throwWithStackTrace(error, _trace!);
  }

  /// Waits for what is under way, whatever became of it.
  Future<void> settle() async {
    while (_running.isNotEmpty) {
      await Future.wait(_running.toList());
    }
  }

  /// Runs [work] after every earlier one of the same [key] has ended.
  Future<T> inTurn<T>(String key, Future<T> Function() work) async {
    final before = _turns[key];
    final done = Completer<void>();
    _turns[key] = done.future;
    try {
      if (before != null) await before;
      return await work();
    } finally {
      if (identical(_turns[key], done.future)) _turns.remove(key);
      done.complete();
    }
  }
}
