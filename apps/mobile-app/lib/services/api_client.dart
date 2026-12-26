import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:path_provider/path_provider.dart';

import '../models/inode.dart';
import '../models/server_identity.dart';
import 'origin.dart';

class ApiException implements Exception {
  final int? statusCode;
  final String message;

  ApiException(this.statusCode, this.message);

  /// The session is gone: log in again. Only 401 — the server answers a
  /// missing write permission with 403, and that is not cured by logging in
  /// (PA-182).
  bool get isAuthError => statusCode == 401;

  /// The caller may not do this here, e.g. write into the sync destination.
  bool get isForbidden => statusCode == 403;
  bool get isConflict => statusCode == 409;

  @override
  String toString() =>
      statusCode == null ? message : 'HTTP $statusCode: $message';
}

/// RAG-System backend-rs のクライアント。
///
/// バックエンドは公開パス /api/fs/* をそのまま受けるので、ここではすべて
/// /api/fs/... を叩く。認証は Authentik OIDC で得た
/// rag_session Cookie を Cookie ヘッダとして、サーバーと同じ origin への
/// リクエストにだけ付与する (PA-158)。
class ApiClient {
  /// 例: http://192.0.2.10:28080 (末尾スラッシュなし)
  final String baseUrl;

  /// "rag_session=..." 形式。null なら未認証 (auth 無効サーバー用)。
  String? sessionCookie;

  late final Dio _dio;

  ApiClient({
    required this.baseUrl,
    this.sessionCookie,
    @visibleForTesting HttpClientAdapter? httpClientAdapter,
  }) {
    _dio = Dio(BaseOptions(
      baseUrl: baseUrl,
      connectTimeout: const Duration(seconds: 15),
      receiveTimeout: const Duration(minutes: 2),
    ));
    if (httpClientAdapter != null) _dio.httpClientAdapter = httpClientAdapter;
    _dio.interceptors.add(InterceptorsWrapper(
      onRequest: (options, handler) {
        final cookie = cookieFor(options.uri);
        if (cookie != null) {
          options.headers[HttpHeaders.cookieHeader] = cookie;
        }
        handler.next(options);
      },
    ));
  }

  /// The Cookie header for a request to [url]: the session, and only when
  /// [url] is on the server's origin. Absolute URLs come in from the WebView
  /// (a download link can point anywhere), and the session is as good as the
  /// user's password for its lifetime (PA-158).
  @visibleForTesting
  String? cookieFor(Uri url) {
    final cookie = sessionCookie;
    if (cookie == null || cookie.isEmpty) return null;
    return sameOrigin(url, Uri.parse(baseUrl)) ? cookie : null;
  }

  /// サーバーの URL を認証付きで端末のダウンロード相当フォルダへ保存する。
  /// サーバーの外の URL は受け付けない (外部のものはブラウザに渡す)。
  Future<File> downloadToDirectory({
    required Uri url,
    required String suggestedFilename,
    ProgressCallback? onReceiveProgress,
  }) async {
    if (!sameOrigin(url, Uri.parse(baseUrl))) {
      throw ArgumentError.value(url, 'url', 'サーバーの外の URL');
    }
    final directory = await _downloadDirectory();
    await directory.create(recursive: true);

    final targetPath = await _uniqueDownloadPath(
      directory,
      _sanitizeFilename(suggestedFilename),
    );

    try {
      await _dio.downloadUri(
        url,
        targetPath,
        onReceiveProgress: onReceiveProgress,
        options: Options(
          // ギャラリーの画像/動画はサイズが大きいことがあるので、
          // 通常の API 呼び出しより長めに待つ。
          receiveTimeout: const Duration(minutes: 30),
          // 確かめたのは最初の URL のオリジンだけなので、転送は追わない
          // (サーバーはファイルの取得で転送しない。github-issues-2-13-2026-11-24.md A26)。
          followRedirects: false,
        ),
      );
      return File(targetPath);
    } on DioException catch (e) {
      _convert(e);
    }
  }

  /// サーバーのエラーは `{"error": <コード>, "message": <文>}` の 1 つの形。
  /// 文が空ならステータスがすべてを言っている (architecture-review AR-8)。
  Never _convert(DioException e) {
    final status = e.response?.statusCode;
    var message = e.message ?? '通信エラー';
    final data = e.response?.data;
    if (data is Map) {
      final text = data['message'];
      if (text is String && text.isNotEmpty) message = text;
    }
    throw ApiException(status, message);
  }

  /// サーバーのセッションを終える。端末の保存を消すだけでは、サーバーの行は
  /// 期限 (7 日) まで残っていた (security-review-2026-10-07.md SC-30)。
  /// ログアウトは POST だけ (SC-29)。IdP のログアウトのページへの転送は
  /// 追わない (IdP のセッションは WebView の Cookie を消して終える)。
  Future<void> logout() async {
    try {
      await _dio.post(
        '/api/auth/logout',
        options: Options(
          followRedirects: false,
          validateStatus: (status) => status != null && status < 400,
        ),
      );
    } on DioException catch (e) {
      _convert(e);
    }
  }

  /// セッションの生存確認を兼ねたユーザー情報取得。
  Future<Map<String, dynamic>> userInfo() async {
    try {
      final res = await _dio.get('/api/fs/user/info');
      return Map<String, dynamic>.from(res.data as Map);
    } on DioException catch (e) {
      _convert(e);
    }
  }

  /// All children of a directory. The server pages the listing
  /// (X-Has-More / X-Next-Offset); a month folder can hold thousands of
  /// photos, and a name missed on a later page would be taken as free.
  Future<List<Inode>> listChildren(int ino) async {
    const pageSize = 1000;
    final children = <Inode>[];
    var offset = 0;
    try {
      while (true) {
        final res = await _dio.get(
          '/api/fs/metadata/$ino/children',
          queryParameters: {'offset': offset, 'limit': pageSize},
        );
        // The server answers with an array (its children, one page).
        final list = res.data as List;
        children.addAll([
          for (final e in list)
            Inode.fromJson(Map<String, dynamic>.from(e as Map))
        ]);
        final next = int.tryParse(res.headers.value('x-next-offset') ?? '');
        if (res.headers.value('x-has-more') != 'true' ||
            next == null ||
            next <= offset) {
          return children;
        }
        offset = next;
      }
    } on DioException catch (e) {
      _convert(e);
    }
  }

  /// `GET /metadata/:ino` as JSON (the inode's fields plus `virtual_path`).
  Future<Map<String, dynamic>> metadata(int ino) async {
    try {
      final res = await _dio.get('/api/fs/metadata/$ino');
      return Map<String, dynamic>.from(res.data as Map);
    } on DioException catch (e) {
      _convert(e);
    }
  }

  Future<Inode> inode(int ino) async => Inode.fromJson(await metadata(ino));

  /// Whether the server's file [uuid] holds exactly the bytes of [local].
  /// Reads only up to the first difference. A file the server cannot hand
  /// out (404: a row without its content; 403: a folder that can be written
  /// but not read) does not match: nothing was shown to be there.
  /// [cancel] stops the reading; it is also cancelled here when the answer is
  /// known before the end of the file, so it is the caller's for this call only.
  Future<bool> contentEquals(String uuid, File local,
      {CancelToken? cancel}) async {
    cancel ??= CancelToken();
    final raf = await local.open();
    try {
      final res = await _dio.get<ResponseBody>(
        '/api/fs/files/$uuid',
        cancelToken: cancel,
        options: Options(responseType: ResponseType.stream),
      );
      await for (final chunk in res.data!.stream) {
        var offset = 0;
        while (offset < chunk.length) {
          final mine = await raf.read(chunk.length - offset);
          if (mine.isEmpty) return false;
          for (var i = 0; i < mine.length; i++) {
            if (mine[i] != chunk[offset + i]) return false;
          }
          offset += mine.length;
        }
      }
      return (await raf.read(1)).isEmpty;
    } on DioException catch (e) {
      final status = e.response?.statusCode;
      if (status == 404 || status == 403) return false;
      _convert(e);
    } finally {
      cancel.cancel();
      await raf.close();
    }
  }

  /// Whether the server can hand out the content of [uuid] up to its last
  /// byte, [size] bytes in all. The inode row alone does not show that: the
  /// content is a separate file in the storage pools.
  Future<bool> contentReadable(String uuid, int size) async {
    if (size <= 0) return false;
    try {
      final res = await _dio.get<List<int>>(
        '/api/fs/files/$uuid',
        options: Options(
          responseType: ResponseType.bytes,
          headers: {HttpHeaders.rangeHeader: 'bytes=${size - 1}-${size - 1}'},
        ),
      );
      return res.statusCode == HttpStatus.partialContent &&
          res.data?.length == 1 &&
          res.headers.value(HttpHeaders.contentRangeHeader) ==
              'bytes ${size - 1}-${size - 1}/$size';
    } on DioException catch (e) {
      final status = e.response?.statusCode;
      if (status == 404 || status == 416) return false;
      _convert(e);
    }
  }

  /// Who this server says we are: the reply of `userInfo()` plus the VFS
  /// root (PA-173).
  Future<ServerIdentity> serverIdentity(Map<String, dynamic> userInfo) async =>
      ServerIdentity.fromJson(
        userInfo: userInfo,
        root: await metadata(ServerIdentity.rootIno),
      );

  /// 指定ディレクトリの直下に新しいフォルダを作成する。
  /// 書き込み権限がない場合はサーバーが 403 (ApiException.isForbidden) を返す。
  Future<Inode> createDirectory({
    required int parentId,
    required String name,
  }) async {
    try {
      final res = await _dio.post('/api/fs/fs/directories', data: {
        'parent_id': parentId,
        'name': name,
      });
      return Inode.fromJson(Map<String, dynamic>.from(res.data as Map));
    } on DioException catch (e) {
      _convert(e);
    }
  }

  /// 一括アップロード (小さいファイル向け)。
  ///
  /// relPath の中間ディレクトリはサーバー側で自動作成される。
  /// 既存ファイルがあると HTTP 409 (ApiException.isConflict)。
  Future<Inode> uploadFile({
    required int parentId,
    required String relPath,
    required String filename,
    required File file,
    bool overwrite = false,
    CancelToken? cancel,
  }) async {
    // サーバー仕様: parent_id フィールドは file より前に必要
    final form = FormData();
    form.fields
      ..add(MapEntry('parent_id', '$parentId'))
      ..add(MapEntry('overwrite', overwrite ? 'true' : 'false'))
      ..add(MapEntry('path', relPath));
    form.files.add(MapEntry(
      'file',
      await MultipartFile.fromFile(file.path, filename: filename),
    ));
    try {
      final res = await _dio.post(
        '/api/fs/fs/upload',
        data: form,
        cancelToken: cancel,
        options: Options(sendTimeout: const Duration(minutes: 30)),
      );
      return Inode.fromJson(Map<String, dynamic>.from(res.data as Map));
    } on DioException catch (e) {
      _convert(e);
    }
  }

  Future<String> uploadInit({
    required String filename,
    required int parentId,
    required String relPath,
  }) async {
    try {
      final res = await _dio.post('/api/fs/fs/upload/init', data: {
        'filename': filename,
        'parent_id': parentId,
        'path': relPath,
      });
      return (res.data as Map)['upload_id'] as String;
    } on DioException catch (e) {
      _convert(e);
    }
  }

  Future<void> uploadChunk(String uploadId, int index, Uint8List bytes,
      {CancelToken? cancel}) async {
    try {
      await _dio.post(
        '/api/fs/fs/upload/chunk/$uploadId',
        queryParameters: {'index': index},
        data: Stream<Uint8List>.fromIterable([bytes]),
        cancelToken: cancel,
        options: Options(
          contentType: 'application/octet-stream',
          headers: {Headers.contentLengthHeader: bytes.length},
          sendTimeout: const Duration(minutes: 10),
        ),
      );
    } on DioException catch (e) {
      _convert(e);
    }
  }

  /// 送りかけのセッションを終える。呼ばなければ、送ったチャンクは期限
  /// (FS_UPLOAD_SESSION_TTL_SECONDS) までサーバーに残る。
  Future<void> uploadAbort(String uploadId) async {
    try {
      await _dio.post(
        '/api/fs/fs/upload/abort/$uploadId',
        options: Options(receiveTimeout: const Duration(seconds: 15)),
      );
    } on DioException catch (e) {
      _convert(e);
    }
  }

  Future<Directory> _downloadDirectory() async {
    final downloads = await getDownloadsDirectory();
    if (downloads != null) return downloads;
    return getApplicationDocumentsDirectory();
  }

  String _sanitizeFilename(String input) {
    final sanitized =
        input.replaceAll(RegExp(r'[\\/:*?"<>|\x00-\x1F]'), '_').trim();
    return sanitized.isEmpty ? 'download' : sanitized;
  }

  Future<String> _uniqueDownloadPath(
      Directory directory, String filename) async {
    final dot = filename.lastIndexOf('.');
    final hasExtension = dot > 0 && dot < filename.length - 1;
    final stem = hasExtension ? filename.substring(0, dot) : filename;
    final extension = hasExtension ? filename.substring(dot) : '';

    var candidate = '${directory.path}/$filename';
    var counter = 1;
    while (await File(candidate).exists()) {
      candidate = '${directory.path}/$stem ($counter)$extension';
      counter++;
    }
    return candidate;
  }

  Future<Inode> uploadFinish({
    required String uploadId,
    required String filename,
    required int parentId,
    required int totalChunks,
    required String relPath,
    bool overwrite = false,
  }) async {
    try {
      final res = await _dio.post(
        '/api/fs/fs/upload/finish/$uploadId',
        data: {
          'filename': filename,
          'parent_id': parentId,
          'total_chunks': totalChunks,
          'overwrite': overwrite,
          'path': relPath,
        },
        options: Options(receiveTimeout: const Duration(minutes: 10)),
      );
      return Inode.fromJson(Map<String, dynamic>.from(res.data as Map));
    } on DioException catch (e) {
      _convert(e);
    }
  }
}
