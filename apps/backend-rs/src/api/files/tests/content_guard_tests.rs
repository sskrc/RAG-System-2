use super::*;

#[test]
fn every_xml_mime_type_is_active_content() {
    for ct in [
        "text/html",
        "text/html; charset=utf-8",
        "TEXT/HTML",
        "text/xml",
        "application/xml",
        "application/xhtml+xml",
        "image/svg+xml",
        "application/rss+xml",
        "application/atom+xml",
        "application/rdf+xml",
        "model/x3d+xml",
        "model/vnd.collada+xml",
    ] {
        assert!(is_active_content_type(ct), "{ct} should be sandboxed");
    }
    for ct in [
        "text/plain",
        "image/png",
        "application/json",
        "application/pdf",
        "video/mp4",
        "application/octet-stream",
        "application/xml-dtd",
    ] {
        assert!(!is_active_content_type(ct), "{ct} is not a document that runs script");
    }
}

#[test]
fn the_guard_adds_nosniff_always_and_the_sandbox_only_to_active_content() {
    let html = guard_user_content(axum::response::Response::builder(), "application/rss+xml")
        .body(())
        .unwrap();
    assert_eq!(html.headers()["X-Content-Type-Options"], "nosniff");
    assert_eq!(html.headers()["Content-Security-Policy"], "sandbox");

    let png = guard_user_content(axum::response::Response::builder(), "image/png")
        .body(())
        .unwrap();
    assert_eq!(png.headers()["X-Content-Type-Options"], "nosniff");
    assert!(png.headers().get("Content-Security-Policy").is_none());
}
