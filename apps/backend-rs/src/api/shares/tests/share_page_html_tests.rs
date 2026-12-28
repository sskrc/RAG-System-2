use super::*;
use crate::api::test_support::{make_inode, test_state};
use crate::common::inode::FileKind;
use crate::common::metadata::ROOT_INODE;
use axum::body::Body;
use tower::ServiceExt;

fn share(token: &str, password_hash: Option<String>) -> Share {
    Share {
        token: token.to_string(),
        target: ShareTarget::Tree(2),
        password_hash,
        expires_at: None,
        created_at: 0,
        created_by: 1000,
        allow_write: false,
        allow_photo_mode: false,
    }
}

async fn page(state: &Arc<ApiState>, token: &str) -> (axum::http::response::Parts, String) {
    let request = axum::http::Request::get(format!("/share/{token}"))
        .header(axum::http::header::HOST, "files.test")
        .header("x-forwarded-proto", "https")
        .body(Body::empty())
        .unwrap();
    let response = crate::api::build_router(state.clone()).oneshot(request).await.unwrap();
    let (parts, body) = response.into_parts();
    let body = axum::body::to_bytes(body, 1 << 20).await.unwrap();
    (parts, String::from_utf8(body.to_vec()).unwrap())
}

/// The /share page is made by the backend from the built app's index.html
/// (the dev server answers /share itself, since its page needs inline
/// scripts that the app's policy forbids; AR-28,
/// architecture-review-share-page-2026-10-17.md): the Open Graph tags that
/// a link preview reads, a title and a language of the share's own, the
/// app's policy as a header, and for a password share none of the share's
/// name until the cookie proves the password.
#[tokio::test]
async fn the_share_page_carries_the_open_graph_tags_and_the_apps_policy() {
    let site = std::env::temp_dir().join(format!("rag-share-page-site-{}", std::process::id()));
    std::fs::create_dir_all(&site).unwrap();
    std::fs::write(
        site.join("index.html"),
        "<!doctype html><html><head><title>app</title></head><body><div id=\"root\"></div></body></html>",
    )
    .unwrap();
    crate::common::env::set_for_test("FS_FRONTEND_SITE_DIR", Some(site.to_str().unwrap()));

    let state = test_state();
    let name = "q\"><script>alert(1)</script>.txt";
    state
        .metadata
        .save_inode(Arc::new(make_inode(2, ROOT_INODE, name, FileKind::File, 1000)))
        .unwrap();
    state.metadata.link_child(ROOT_INODE, name, 2).unwrap();
    let open = "0123456789abcdef0123456789abcd21";
    let locked = "0123456789abcdef0123456789abcd22";
    state.system.create_share(share(open, None)).unwrap();
    state.system.create_share(share(locked, Some(crate::common::util::hash_password("pw")))).unwrap();

    let (parts, html) = page(&state, open).await;
    assert_eq!(parts.status, StatusCode::OK);
    assert_eq!(parts.headers[axum::http::header::CONTENT_TYPE], "text/html; charset=utf-8");
    assert_eq!(parts.headers[axum::http::header::CONTENT_SECURITY_POLICY], spa_content_security_policy());
    // The tags a link preview reads: the canonical URL is the request's
    // own origin and the token; the name is HTML-escaped, never markup.
    assert!(html.contains(&format!("<meta property=\"og:url\" content=\"https://files.test/share/{open}\" />")), "{html}");
    assert!(html.contains(&format!("<link rel=\"canonical\" href=\"https://files.test/share/{open}\" />")), "{html}");
    for tag in ["og:type", "og:site_name", "og:title", "og:description", "og:image", "og:image:alt", "og:locale"] {
        assert!(html.contains(&format!("<meta property=\"{tag}\" content=\"")), "{tag}: {html}");
    }
    for tag in ["twitter:card", "twitter:title", "twitter:description", "twitter:image", "description"] {
        assert!(html.contains(&format!("<meta name=\"{tag}\" content=\"")), "{tag}: {html}");
    }
    assert!(html.contains(&format!("content=\"https://files.test/api/v1/public/shares/{open}/files/uuid-2/preview\"")), "{html}");
    assert!(html.contains("q&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;.txt"), "{html}");
    assert!(!html.contains("<script>alert(1)"), "{html}");
    assert!(html.contains("<html lang=\""), "{html}");
    assert!(!html.contains("<title>app</title>"), "{html}");
    // The built page is kept whole.
    assert!(html.contains("<div id=\"root\"></div>"), "{html}");

    // A password share shows a link preview nothing of what it shares.
    let (parts, html) = page(&state, locked).await;
    assert_eq!(parts.status, StatusCode::OK);
    assert_eq!(parts.headers[axum::http::header::CONTENT_SECURITY_POLICY], spa_content_security_policy());
    assert!(!html.contains("<script") && !html.contains(".txt"), "{html}");
    assert!(html.contains("og:title"), "{html}");
    // Its image is the instance's own icon, not a preview of the file.
    assert!(html.contains("content=\"https://files.test/api/v1/public/branding/icon-512x512.png\""), "{html}");

    // A link that ran out, and one that never was, get the page that says so
    // (not a line of JSON), with the status kept and no name of what was shared.
    let ended = "0123456789abcdef0123456789abcd23";
    let mut row = share(ended, None);
    row.expires_at = Some(1);
    state.system.create_share(row).unwrap();
    for (token, status) in [(ended, StatusCode::GONE), ("0123456789abcdef0123456789abcd24", StatusCode::NOT_FOUND)] {
        let (parts, html) = page(&state, token).await;
        assert_eq!(parts.status, status);
        assert_eq!(parts.headers[axum::http::header::CONTENT_TYPE], "text/html; charset=utf-8");
        assert_eq!(parts.headers[axum::http::header::CONTENT_SECURITY_POLICY], spa_content_security_policy());
        assert!(html.contains("<div id=\"root\"></div>") && !html.contains(".txt"), "{html}");
        assert!(html.contains("content=\"https://files.test/api/v1/public/branding/icon-512x512.png\""), "{html}");
    }

    crate::common::env::set_for_test("FS_FRONTEND_SITE_DIR", None);
    let _ = std::fs::remove_dir_all(&site);
}
