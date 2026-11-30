//! The guard for a user's bytes served on the app's own origin: the type
//! they are served as, `nosniff`, and the sandbox for active content.

/// Content types that can carry executable script when opened as a top-level
/// document: HTML, and every XML MIME type (WHATWG: `text/xml`,
/// `application/xml`, or any subtype ending in `+xml` -- SVG, XHTML, RSS,
/// Atom, RDF, X3D...), because an XML document can declare the XHTML namespace
/// and run `<script>`. Raw user files of these types must not run with the
/// app's origin, otherwise a shared file becomes stored XSS against everyone
/// who can view it.
pub(crate) fn is_active_content_type(content_type: &str) -> bool {
    let base = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if matches!(base.as_str(), "text/html" | "text/xml" | "application/xml") {
        return true;
    }
    base.split_once('/')
        .is_some_and(|(_, subtype)| subtype.ends_with("+xml"))
}

/// Whether the browser is fetching this as the stylesheet of an XML document
/// on the app's own origin (`Sec-Fetch-Dest: xslt`, `Sec-Fetch-Site:
/// same-origin`). A stylesheet is code that rewrites the page it styles, and a
/// user's file of any XML type could be named by an `xml-stylesheet`
/// instruction of a page that is on this origin; nothing of the app loads one.
/// [`guard_user_content_with`] only sees the answer being built, not the
/// request, so the request side is refused for every route at once by
/// `middleware::refuse_xslt_fetch` (security-leftovers-fixes-2026-10-30.md
/// 47c). A browser that sends no fetch metadata is not refused.
pub(crate) fn fetched_as_xslt(headers: &axum::http::HeaderMap) -> bool {
    let header = |name: &str| {
        headers
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(|value| value.trim().to_ascii_lowercase())
    };
    header("sec-fetch-site").as_deref() == Some("same-origin") && header("sec-fetch-dest").as_deref() == Some("xslt")
}

/// The guard for raw user bytes served inline on the app origin. Every route
/// that answers with a user file's own bytes and a Content-Type derived from
/// its name goes through this (published pages through
/// [`guard_user_content_with`]); a route that builds its own response and
/// skips it serves stored XSS. `nosniff` stops browsers from upgrading e.g.
/// text/plain to HTML; for active content a `sandbox` CSP puts the document
/// in an opaque origin so its scripts cannot use the viewer's session cookie.
/// Has no effect on <img>/<video>/fetch uses.
pub(crate) fn guard_user_content(
    builder: axum::http::response::Builder,
    content_type: &str,
) -> axum::http::response::Builder {
    guard_user_content_with(builder, content_type, "sandbox")
}

/// [`guard_user_content`] with a caller-chosen sandbox policy. Published pages
/// pass one that still allows scripts and forms, just never `allow-same-origin`.
pub(crate) fn guard_user_content_with(
    builder: axum::http::response::Builder,
    content_type: &str,
    sandbox_csp: &str,
) -> axum::http::response::Builder {
    let builder = builder.header("X-Content-Type-Options", "nosniff");
    if is_active_content_type(content_type) {
        builder.header("Content-Security-Policy", sandbox_csp)
    } else {
        builder
    }
}

/// The type a user's file is served as on the app's own origin. Scripts go
/// out as text: with `nosniff` a browser then refuses to run them, so no page
/// of this origin can load a user's `.js` as a script — which is also what a
/// `script-src 'self'` policy would otherwise let through (PA-193). Published
/// pages, on their own sandboxed policy, still serve scripts as scripts.
pub(crate) fn served_content_type(mime_type: &str) -> String {
    let base = mime_type.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    let script = matches!(
        base.as_str(),
        "text/javascript"
            | "application/javascript"
            | "application/x-javascript"
            | "text/ecmascript"
            | "application/ecmascript"
    );
    if script {
        "text/plain; charset=utf-8".to_string()
    } else {
        utf8_content_type(mime_type)
    }
}

fn utf8_content_type(mime_type: &str) -> String {
    if mime_type.starts_with("text/")
        || mime_type == "application/json"
        || mime_type == "application/xml"
        || mime_type == "application/javascript"
    {
        format!("{mime_type}; charset=utf-8")
    } else {
        mime_type.to_string()
    }
}
