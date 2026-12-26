import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';

/// A Dio adapter that answers from [respond] and keeps every request. An
/// answer that takes its time is given up when the request is cancelled.
class FakeHttp implements HttpClientAdapter {
  FakeHttp(this.respond);

  final FutureOr<ResponseBody> Function(RequestOptions options) respond;
  final List<RequestOptions> requests = [];

  static ResponseBody json(
    Object body, {
    int status = 200,
    Map<String, String> headers = const {},
  }) =>
      ResponseBody.fromString(
        jsonEncode(body),
        status,
        headers: {
          Headers.contentTypeHeader: [Headers.jsonContentType],
          for (final e in headers.entries) e.key: [e.value],
        },
      );

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    requests.add(options);
    final answer = Future.sync(() => respond(options));
    if (cancelFuture == null) return answer;
    return Future.any([
      answer,
      cancelFuture.then<ResponseBody>((_) => throw StateError('cancelled')),
    ]);
  }

  @override
  void close({bool force = false}) {}
}
