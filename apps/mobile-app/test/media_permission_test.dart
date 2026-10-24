import 'package:flutter_test/flutter_test.dart';
import 'package:rag_photo_sync/services/media_permission.dart';

void main() {
  final server = Uri.parse('https://rag.example.org');

  test('the server origin gets the microphone and the camera', () {
    expect(
      mediaToGrant(server, Uri.parse('https://rag.example.org/'),
          [MediaResource.microphone]),
      {MediaResource.microphone},
    );
    expect(
      mediaToGrant(server, Uri.parse('https://rag.example.org:443'),
          [MediaResource.camera, MediaResource.microphone]),
      {MediaResource.camera, MediaResource.microphone},
    );
  });

  test('another origin gets nothing', () {
    expect(
      mediaToGrant(server, Uri.parse('https://evil.example.org'),
          [MediaResource.microphone]),
      isNull,
    );
    expect(
      mediaToGrant(server, Uri.parse('http://rag.example.org'),
          [MediaResource.camera]),
      isNull,
      reason: 'the scheme is part of the origin',
    );
  });

  test('a request with anything else in it, or nothing, is refused', () {
    expect(
      mediaToGrant(server, Uri.parse('https://rag.example.org'),
          [MediaResource.microphone, null]),
      isNull,
    );
    expect(mediaToGrant(server, Uri.parse('https://rag.example.org'), []),
        isNull);
  });
}
