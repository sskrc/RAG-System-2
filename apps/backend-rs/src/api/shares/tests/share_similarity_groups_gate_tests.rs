use super::*;
use crate::api::test_support::test_state;
use crate::common::heavy_read::{enter, with_requester, Requester};

// One share per test: the heavy-read gate is process-wide and keyed by
// share, and the tests run in parallel, so a test that fills a share's
// slots must not be filling the share another test reads.
const TOKEN: &str = "0123456789abcdef0123456789abcd0b";
const BUSY_TOKEN: &str = "0123456789abcdef0123456789abcd0c";

fn seed(token: &str) -> Arc<ApiState> {
    let state = test_state();
    state.system.create_share(Share {
            token: token.to_string(),
            target: ShareTarget::Tree(crate::common::metadata::ROOT_INODE),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 10000,
            allow_write: false,
            allow_photo_mode: true,
        })
        .unwrap();
    state
}

async fn list(state: &Arc<ApiState>, token: &str) -> StatusCode {
    let visitor = match crate::api::photos::PhotoAccess::share_for_test(state, token, &axum::http::HeaderMap::new()) {
        Ok(visitor) => visitor,
        Err(error) => return error.status(),
    };
    match crate::api::photos::faces::list_similarity_groups(
        visitor,
        State(state.clone()),
        Query(crate::api::photos::SimilarityQuery { status: None, limit: Some(200), offset: None }),
    )
    .await
    {
        Ok(response) => response.into_response().status(),
        Err(error) => error.status(),
    }
}

/// One address per share too: the gate counts the address as well, and
/// a visitor of the other test holding a slot under the same one let the
/// busy test's list in once that slot was given back.
fn visitor(token: &str) -> Requester {
    let address = if token == BUSY_TOKEN { "192.0.2.70" } else { "192.0.2.69" };
    Requester::from_address(address).in_share(token)
}

#[tokio::test(start_paused = true)]
async fn the_list_answers_while_the_visitor_holds_no_slot() {
    let state = seed(TOKEN);
    let status = with_requester(visitor(TOKEN), list(&state, TOKEN)).await;
    assert_eq!(status, StatusCode::OK);
}

/// A visitor who already holds all the slots the gate gives one requester
/// is turned away, as for the face clusters; before, the list ran outside
/// the gate and answered anyway.
#[tokio::test(start_paused = true)]
async fn the_list_waits_in_the_gate_with_the_other_scans_of_a_share() {
    let state = seed(BUSY_TOKEN);
    let status = with_requester(visitor(BUSY_TOKEN), async {
        let mut held = Vec::new();
        while let Some(slot) = enter().await {
            held.push(slot);
            assert!(held.len() <= 8, "the gate gave one requester every slot");
        }
        assert!(!held.is_empty());
        list(&state, BUSY_TOKEN).await
    })
    .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
}

/// The photo handlers that page through the photos with `fill_page` run
/// it in `PhotoAccess::heavy`, which takes a share's visitor through the
/// gate (the next one added is checked too). The share's copies of the
/// handlers are gone (architecture-review-photo-access-2026-10-17.md), so
/// the owner's handlers are the ones a visitor reaches.
#[test]
fn every_photo_listing_that_pages_the_photos_runs_in_the_gate() {
    let mut checked = 0;
    for source in [
        include_str!("../../photos/assets.rs"),
        include_str!("../../photos/faces.rs"),
        include_str!("../../photos/people.rs"),
        include_str!("../../photos/places.rs"),
        include_str!("../../photos/search_unified.rs"),
    ] {
        let source = &source[..source.find("#[cfg(test)]\nmod ").unwrap_or(source.len())];
        let mut starts: Vec<usize> = source
            .match_indices("\npub async fn ")
            .chain(source.match_indices("\nasync fn "))
            .chain(source.match_indices("\nfn "))
            .map(|(at, _)| at)
            .collect();
        starts.sort_unstable();
        for (index, &start) in starts.iter().enumerate() {
            let end = starts.get(index + 1).copied().unwrap_or(source.len());
            let body = &source[start..end];
            if body.contains("fill_page(") {
                checked += 1;
                let name = body.trim_start().lines().next().unwrap_or_default();
                assert!(body.contains(".heavy("), "{name} pages the photos outside the gate");
            }
        }
    }
    assert!(checked >= 2, "found only {checked} listings that call fill_page");
}
