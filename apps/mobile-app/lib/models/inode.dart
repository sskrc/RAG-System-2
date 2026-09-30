/// backend-rs の Inode JSON (common/inode.rs) のうちアプリが使う部分。
class Inode {
  final int id;
  final int parentId;
  final String name;
  final String kind; // "File" | "Directory"
  final int size;
  final String? contentHash;
  final String? fileUuid;

  const Inode({
    required this.id,
    required this.parentId,
    required this.name,
    required this.kind,
    required this.size,
    this.contentHash,
    this.fileUuid,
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
    );
  }
}
