use super::*;

/// PA-193: a user's script is served as text on the app's origin, with
/// `nosniff`, so no page of the origin can run it; other types keep
/// their own.
#[test]
fn scripts_are_served_as_text() {
    for mime in ["text/javascript", "application/javascript", "application/x-javascript; charset=utf-8"] {
        assert_eq!(served_content_type(mime), "text/plain; charset=utf-8", "{mime}");
    }
    assert_eq!(served_content_type("text/css"), "text/css; charset=utf-8");
    assert_eq!(served_content_type("image/png"), "image/png");
    let mjs = crate::common::media_types::content_type_for_name("app.mjs");
    assert_eq!(served_content_type(&mjs), "text/plain; charset=utf-8", "{mjs}");
    let response = guard_user_content(axum::response::Response::builder(), &served_content_type("text/javascript"))
        .body(())
        .unwrap();
    assert_eq!(response.headers()["X-Content-Type-Options"], "nosniff");
}
