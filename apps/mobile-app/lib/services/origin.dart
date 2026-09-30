/// Whether two URLs have the same origin: scheme, host and port (the
/// browser's rule). `Uri.port` fills in 80 / 443, so `http://h` and
/// `http://h:80` are the same origin.
bool sameOrigin(Uri a, Uri b) =>
    a.hasScheme &&
    b.hasScheme &&
    a.host.isNotEmpty &&
    a.scheme.toLowerCase() == b.scheme.toLowerCase() &&
    a.host.toLowerCase() == b.host.toLowerCase() &&
    a.port == b.port;
