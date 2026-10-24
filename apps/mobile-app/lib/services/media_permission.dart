import 'origin.dart';

/// What a page in the WebView may be given: the chat's voice input and
/// camera (chat-media-input-2026-10-24.md).
enum MediaResource { microphone, camera }

/// What to grant a page of [requestOrigin] that asked for [asked] (`null` for
/// a resource this app never gives, such as the screen or MIDI): the
/// microphone and the camera, and only for the server's own origin. `null`
/// is a refusal of the whole request, as is a request with anything else in
/// it; a page of another origin (a link the user followed, an ad in a
/// preview) gets nothing.
Set<MediaResource>? mediaToGrant(
  Uri server,
  Uri requestOrigin,
  Iterable<MediaResource?> asked,
) {
  if (!sameOrigin(requestOrigin, server)) return null;
  final wanted = asked.toList();
  if (wanted.isEmpty || wanted.any((resource) => resource == null)) return null;
  return wanted.whereType<MediaResource>().toSet();
}
