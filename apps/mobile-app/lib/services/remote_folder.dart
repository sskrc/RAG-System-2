import '../models/inode.dart';

/// The name an asset goes under in its month folder, given what the folder
/// already holds (PA-157).
///
/// The first name that is free wins: `IMG_1.HEIC`, then `IMG_1 (1).HEIC`,
/// `IMG_1 (2).HEIC`, ... A file already under one of these names with the
/// asset's size may be this asset from an earlier run, and is handed back for
/// the caller to compare the bytes: the same size alone does not show it
/// (uncompressed RAW files of one camera all have the same size). A name the
/// caller found to hold other bytes goes into [others], and the next name is
/// tried, as for any other size — two phones' IMG_4210 in the same month,
/// Android's many `image.jpg`. The order is fixed, so a later run lands on
/// the same name.
({String name, Inode? existing}) chooseRemoteName(
  String name,
  int size,
  Map<String, Inode> taken, {
  Set<String> others = const {},
  int maxTries = 1000,
}) {
  final dot = name.lastIndexOf('.');
  final hasExtension = dot > 0 && dot < name.length - 1;
  final stem = hasExtension ? name.substring(0, dot) : name;
  final extension = hasExtension ? name.substring(dot) : '';
  for (var n = 0; n < maxTries; n++) {
    final candidate = n == 0 ? name : '$stem ($n)$extension';
    final existing = taken[candidate];
    if (existing == null) return (name: candidate, existing: null);
    if (existing.isFile &&
        existing.size == size &&
        !others.contains(candidate)) {
      return (name: candidate, existing: existing);
    }
  }
  throw StateError('「$name」と同じ名前のファイルが多すぎます');
}

/// Listings of the folders under the destination, each read once per run.
///
/// [entries] hands out the same mutable map for a folder every time, so the
/// caller adds what it uploaded and the next asset sees it without a new
/// listing.
class RemoteFolderCache {
  RemoteFolderCache(this._destinationIno, this._list);

  final int _destinationIno;
  final Future<List<Inode>> Function(int ino) _list;
  final Map<String, Future<Map<String, Inode>>> _entries = {};

  /// The entries of [relDir] (`2026/09`, or `''` for the destination itself)
  /// by name; empty when the folder does not exist yet. A failed listing is
  /// not kept, so the next asset asks again.
  Future<Map<String, Inode>> entries(String relDir) =>
      _entries.putIfAbsent(relDir, () async {
        try {
          return await _load(relDir);
        } catch (_) {
          _entries.remove(relDir);
          rethrow;
        }
      });

  /// Forgets every listing. After a 409 something else wrote into the
  /// folder since it was read.
  void invalidate() => _entries.clear();

  Future<Map<String, Inode>> _load(String relDir) async {
    final parts = relDir.split('/').where((p) => p.isNotEmpty).toList();
    var ino = _destinationIno;
    for (var i = 0; i < parts.length; i++) {
      final parent = await entries(parts.take(i).join('/'));
      final dir = parent[parts[i]];
      if (dir == null || !dir.isDirectory) return {};
      ino = dir.id;
    }
    return {for (final child in await _list(ino)) child.name: child};
  }
}
