import 'dart:ffi';
import 'dart:io';

import 'package:ffi/ffi.dart';

/// An exclusive lock on a file, held for one synchronous piece of work.
///
/// The background sync runs in a second isolate of the app's own process.
/// `RandomAccessFile.lock` is fcntl's record lock, which belongs to the
/// process: both isolates get it at once. flock(2) belongs to the open file,
/// so it keeps isolates apart as well as processes, and the system lets go of
/// it when the process ends.
///
/// [run]'s work is synchronous on purpose: an isolate that is torn down
/// between two events never leaves with the lock held, and two callers in one
/// isolate never meet.
class IsolateFileLock {
  IsolateFileLock(this._file);

  final File _file;

  static const _openReadWrite = 2; // O_RDWR
  static const _exclusiveNow = 2 | 4; // LOCK_EX | LOCK_NB
  static const _retry = Duration(milliseconds: 20);

  static final DynamicLibrary _libc = DynamicLibrary.process();
  // Without O_CREAT there is no third argument, so the variadic open(2) is
  // called as the two-argument function it then is.
  static final int Function(Pointer<Utf8>, int) _open = _libc.lookupFunction<
      Int Function(Pointer<Utf8>, Int),
      int Function(Pointer<Utf8>, int)>('open');
  static final int Function(int, int) _flock = _libc
      .lookupFunction<Int Function(Int, Int), int Function(int, int)>('flock');
  static final int Function(int) _close =
      _libc.lookupFunction<Int Function(Int), int Function(int)>('close');

  /// Runs [work] with the lock held. Waits for another holder up to
  /// [timeout], without blocking the isolate, and then throws.
  Future<T> run<T>(
    T Function() work, {
    Duration timeout = const Duration(seconds: 15),
  }) async {
    final waited = Stopwatch()..start();
    while (true) {
      final fd = _openFile();
      try {
        if (_flock(fd, _exclusiveNow) == 0) return work();
      } finally {
        _close(fd); // lets go of the lock too
      }
      if (waited.elapsed >= timeout) {
        throw FileSystemException('ファイルのロックを取れません', _file.path);
      }
      await Future<void>.delayed(_retry);
    }
  }

  int _openFile() {
    if (!_file.existsSync()) _file.createSync();
    final path = _file.path.toNativeUtf8();
    try {
      final fd = _open(path, _openReadWrite);
      if (fd < 0) throw FileSystemException('ファイルを開けません', _file.path);
      return fd;
    } finally {
      malloc.free(path);
    }
  }
}
