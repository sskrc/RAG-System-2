/// backend-rs の Inode JSON (common/inode.rs) のうちアプリが使う部分。
class Inode {
  final int id;
  final int parentId;
  final String name;
  final String kind; // "File" | "Directory"
  final int size;
  final String? contentHash;
  final String? fileUuid;

  /// When the content and the inode last changed, in milliseconds since the
  /// epoch, as the server reports them. 0 when the server sent none. A write
  /// to the file (another user's PUT, a rewrite over SMB) moves both, and
  /// only the owner can set mtime back, so a recorded pair that no longer
  /// matches means the file is not what the app saw (SE-50).
  final int mtime;
  final int ctime;

  const Inode({
    required this.id,
    required this.parentId,
    required this.name,
    required this.kind,
    required this.size,
    this.contentHash,
    this.fileUuid,
    this.mtime = 0,
    this.ctime = 0,
  });

  bool get isDirectory => kind == 'Directory';
  bool get isFile => kind == 'File';

  factory Inode.fromJson(Map<String, dynamic> json) {
    // kind は文字列 or {"Variant": ...} 形式の両方に耐える
    final rawKind = json['kind'];
    final String kind;
    if (rawKind is String) {
      kind = rawKind;
    } else if (rawKind is Map && rawKind.isNotEmpty) {
      kind = rawKind.keys.first.toString();
    } else {
      kind = 'Unknown';
    }
    return Inode(
      id: (json['id'] as num).toInt(),
      parentId: (json['parent_id'] as num?)?.toInt() ?? 0,
      name: json['name']?.toString() ?? '',
      kind: kind,
      size: (json['size'] as num?)?.toInt() ?? 0,
      contentHash: json['content_hash']?.toString(),
      fileUuid: json['file_uuid']?.toString(),
      mtime: (json['mtime'] as num?)?.toInt() ?? 0,
      ctime: (json['ctime'] as num?)?.toInt() ?? 0,
    );
  }
}
