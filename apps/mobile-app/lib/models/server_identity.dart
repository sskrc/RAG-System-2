/// Which server, and which user on it, a destination folder and the sync
/// records belong to (PA-173).
///
/// The server has no instance id, so this is built from what it already
/// reports: the caller's uid (`GET /user/info`) and the creation time of the
/// VFS root (`GET /metadata/1`). The root is made once, together with the
/// database, so the time survives restarts and a change of address (the LAN
/// and the VPN address of the same server), and changes when the database is
/// made anew — which is exactly when inode numbers start over and an old
/// destination ino or record would point at some other folder or file.
class ServerIdentity {
  const ServerIdentity({required this.uid, required this.rootCreatedMs});

  final int uid;

  /// The VFS root's `crtime` (milliseconds since the epoch).
  final int rootCreatedMs;

  /// What prefs and sync_state.json store.
  String get key => 'uid=$uid;root=$rootCreatedMs';

  /// The root inode of the VFS (FUSE convention).
  static const int rootIno = 1;

  static ServerIdentity fromJson({
    required Map<String, dynamic> userInfo,
    required Map<String, dynamic> root,
  }) {
    final uid = userInfo['uid'];
    final crtime = root['crtime'];
    if (uid is! num || crtime is! num || crtime <= 0) {
      throw const FormatException('サーバーの識別子 (uid とルートの作成日時) を読めません');
    }
    return ServerIdentity(uid: uid.toInt(), rootCreatedMs: crtime.toInt());
  }

  @override
  bool operator ==(Object other) =>
      other is ServerIdentity && other.key == key;

  @override
  int get hashCode => key.hashCode;

  @override
  String toString() => key;
}
