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

/// What the gallery's WebView does with a page that is to take its place.
enum GalleryNavigation {
  /// A page of the server.
  allow,

  /// Any other site: opened in the system browser.
  external,

  /// The Web UI sends the user to the login: the session has ended.
  login,

  /// The Web UI logs out.
  logout,

  /// The server sent the page on to another site by itself.
  serverRedirect,

  /// Neither a page here nor something the browser opens.
  block,
}

/// Where the gallery's WebView may go. It shows no address, so a page from
/// elsewhere could pass itself off as the server's login: only the server's
/// own pages are shown in it.
///
/// The login's way through the identity provider is not one of them. The
/// WebView has the app's session, so when the Web UI asks to log in, the app
/// has to as well: that happens on the app's login screen, which goes to the
/// provider and back (WebViewLoginScreen).
///
/// The logout is a form the Web UI posts. iOS asks about the form itself;
/// Android asks only about the redirect to the provider that answers it, and
/// says that it is one ([isRedirect]).
GalleryNavigation galleryNavigation(
  Uri server,
  Uri target, {
  bool isRedirect = false,
}) {
  if (sameOrigin(target, server)) {
    return switch (target.path) {
      '/api/auth/login' => GalleryNavigation.login,
      '/api/auth/logout' => GalleryNavigation.logout,
      _ => GalleryNavigation.allow,
    };
  }
  switch (target.scheme) {
    case 'http' || 'https':
      return isRedirect
          ? GalleryNavigation.serverRedirect
          : GalleryNavigation.external;
    case 'mailto' || 'tel':
      return GalleryNavigation.external;
    case 'about' when target.path == 'blank':
      return GalleryNavigation.allow;
    case 'blob':
      // blob:<origin>/<id>, made by a page of that origin.
      final inner = Uri.tryParse(target.path);
      return inner != null && sameOrigin(inner, server)
          ? GalleryNavigation.allow
          : GalleryNavigation.block;
    default:
      return GalleryNavigation.block;
  }
}
