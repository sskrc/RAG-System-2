use super::*;

/// SR-76: a hit whose file was overwritten after it was indexed (or
/// whose run of the new bytes failed, or that has no run recorded) is
/// not answered with; the same hit is while the index is current.
#[test]
fn a_hit_from_overwritten_bytes_is_left_out() {
    let state = crate::api::test_support::test_state();
    let mut inode = crate::api::test_support::make_inode(
        10,
        crate::common::metadata::ROOT_INODE,
        "plan.txt",
        crate::common::inode::FileKind::File,
        1000,
    );
    inode.file_uuid = "u-plan".to_string();
    inode.size = 5;
    state.metadata.save_inode(Arc::new(inode.clone())).unwrap();
    state
        .metadata
        .link_child(crate::common::metadata::ROOT_INODE, "plan.txt", 10)
        .unwrap();
    let hit = json!({
        "id": crate::common::qdrant::rag_point_id("u-plan", 0, "text_chunk"),
        "score": 0.9,
        "payload": {
            "uuid": "u-plan",
            "filename": "plan.txt",
            "unit_index": 0,
            "unit_type": "text_chunk",
            "source_text": "merger with acme next quarter",
        },
    });
    let search = || {
        score_dense_hits(
            &state,
            1000,
            vec![hit.clone()],
            &["merger".to_string()],
            1.0,
            1.0,
            "general",
            &new_projection_cache(),
            0.0,
        )
    };

    assert!(search().is_empty(), "nothing recorded");
    state.system.record_rag_index_state("u-plan", "ok", inode.content_version, None, &[])
        .unwrap();
    let found = search();
    assert_eq!(found.len(), 1);
    assert!(found[0]["source_text"].as_str().unwrap().contains("acme"));

    let written = crate::common::metadata::InodeUpdate::content_written(Some(7), std::time::SystemTime::now());
    state.metadata.update_inode(10, &written).unwrap();
    let inode = state.metadata.get_inode(10).unwrap().unwrap();
    assert!(search().is_empty(), "overwritten");
    state.system.record_rag_index_state("u-plan", "failed", inode.content_version, None, &[])
        .unwrap();
    assert!(search().is_empty(), "the new bytes' run failed");
}

/// SE-16: a point whose payload names another file than the one its id
/// was made for (a unit's metadata that overwrote `uuid`) is dropped, so
/// the text of a file its writer may not write is not shown as the
/// reader's file. The same payload under its own id is found.
#[test]
fn a_hit_whose_payload_uuid_is_not_the_one_its_id_was_made_for_is_dropped() {
    let state = crate::api::test_support::test_state();
    let mut target = crate::api::test_support::make_inode(
        10,
        crate::common::metadata::ROOT_INODE,
        "plan.txt",
        crate::common::inode::FileKind::File,
        1000,
    );
    target.file_uuid = "u-target".to_string();
    target.size = 5;
    state.metadata.save_inode(Arc::new(target.clone())).unwrap();
    state
        .metadata
        .link_child(crate::common::metadata::ROOT_INODE, "plan.txt", 10)
        .unwrap();
    state.system.record_rag_index_state("u-target", "ok", target.content_version, None, &[])
        .unwrap();
    let hit = |id: String| {
        json!({
            "id": id,
            "score": 0.9,
            "payload": {
                "uuid": "u-target",
                "unit_index": 0,
                "unit_type": "video_frame_caption",
                "source_text": "dummy injected text",
            },
        })
    };
    let search = |hit: Value| {
        score_dense_hits(
            &state,
            1000,
            vec![hit],
            &["dummy".to_string()],
            1.0,
            1.0,
            "general",
            &new_projection_cache(),
            0.0,
        )
    };
    let carrier = crate::common::qdrant::rag_point_id("u-carrier", 0, "video_frame_caption");
    assert!(search(hit(carrier)).is_empty(), "made for the carrier");
    let own = crate::common::qdrant::rag_point_id("u-target", 0, "video_frame_caption");
    assert_eq!(search(hit(own)).len(), 1);
    let mut no_id = hit(String::new());
    no_id.as_object_mut().unwrap().remove("id");
    assert!(search(no_id).is_empty(), "a hit without an id proves nothing");
}

#[test]
fn dense_floor_drops_only_hits_the_vector_alone_found() {
    assert!(below_dense_floor(0.45, 0.50, 0.0, "vector"));
    assert!(!below_dense_floor(0.50, 0.50, 0.0, "vector"), "at the floor stays");
    assert!(!below_dense_floor(0.30, 0.50, 0.0, "filename"), "named by its file");
    assert!(!below_dense_floor(0.30, 0.50, 0.2, "vector"), "shares words");
    assert!(!below_dense_floor(0.01, 0.0, 0.0, "vector"), "a floor of 0 is off");
}

/// A unit at cosine 0.40 is answered only when the query shares words with
/// it; the same unit for a query with nothing in common is dropped.
#[test]
fn a_low_cosine_unit_is_kept_only_when_a_query_word_is_in_it() {
    let state = crate::api::test_support::test_state();
    let mut inode = crate::api::test_support::make_inode(
        10,
        crate::common::metadata::ROOT_INODE,
        "plan.txt",
        crate::common::inode::FileKind::File,
        1000,
    );
    inode.file_uuid = "u-plan".to_string();
    inode.size = 5;
    state.metadata.save_inode(Arc::new(inode.clone())).unwrap();
    state
        .metadata
        .link_child(crate::common::metadata::ROOT_INODE, "plan.txt", 10)
        .unwrap();
    state.system.record_rag_index_state("u-plan", "ok", inode.content_version, None, &[])
        .unwrap();
    let hit = json!({
        "id": crate::common::qdrant::rag_point_id("u-plan", 0, "text_chunk"),
        "score": 0.40,
        "payload": {
            "uuid": "u-plan",
            "unit_index": 0,
            "unit_type": "text_chunk",
            "source_text": "merger with acme next quarter",
        },
    });
    let search = |variant: &str, floor: f64| {
        score_dense_hits(
            &state,
            1000,
            vec![hit.clone()],
            &[variant.to_string()],
            1.0,
            1.0,
            "general",
            &new_projection_cache(),
            floor,
        )
    };
    assert_eq!(search("merger", 0.50).len(), 1, "the word is in the unit");
    assert!(search("weather forecast", 0.50).is_empty(), "nothing in common");
    assert_eq!(search("weather forecast", 0.0).len(), 1, "a floor of 0 is off");
}

/// A stand-in for Qdrant: the points it holds answer a query (with a
/// score) and a read by id (with none); what was asked is kept.
async fn fake_qdrant(points: Vec<Value>) -> (String, Arc<Mutex<Vec<(String, Value)>>>) {
    let asked: Arc<Mutex<Vec<(String, Value)>>> = Arc::default();
    let log = asked.clone();
    let app = axum::Router::new().fallback(move |uri: axum::http::Uri, body: axum::body::Bytes| {
        let (points, log) = (points.clone(), log.clone());
        async move {
            let body: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
            log.lock().unwrap().push((uri.path().to_string(), body));
            let answer = if uri.path().ends_with("/points/scroll") {
                let mut by_id: Vec<Value> = points.clone();
                for point in &mut by_id {
                    point.as_object_mut().unwrap().remove("score");
                }
                json!({"result": {"points": by_id, "next_page_offset": null}})
            } else {
                json!({"result": {"points": points}})
            };
            axum::Json(answer)
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, asked)
}

/// `/plan.txt` (uid 1000), whose one unit both a fake Qdrant and the lexical
/// index hold: the state, the app that asks them, what Qdrant was asked, and
/// the unit's point id.
async fn searchable_plan() -> (Arc<crate::api::ApiState>, AppContext, Arc<Mutex<Vec<(String, Value)>>>, String) {
    let state = crate::api::test_support::test_state();
    let mut inode = crate::api::test_support::make_inode(10, crate::common::metadata::ROOT_INODE, "plan.txt", crate::common::inode::FileKind::File, 1000);
    inode.file_uuid = "u-plan".to_string();
    inode.size = 5;
    state.metadata.save_inode(Arc::new(inode.clone())).unwrap();
    state.metadata.link_child(crate::common::metadata::ROOT_INODE, "plan.txt", 10).unwrap();
    state.system.record_rag_index_state("u-plan", "ok", inode.content_version, None, &[]).unwrap();
    state
        .system
        .replace_rag_lexical(
            "u-plan",
            &[crate::stores::system_store::RagLexicalUnit { unit_index: 0, unit_type: "text_chunk".to_string(), modality: "text".to_string(), text: "merger with acme next quarter".to_string() }],
            true,
        )
        .unwrap();
    let id = crate::common::qdrant::rag_point_id("u-plan", 0, "text_chunk");
    let point = json!({"id": id, "score": 0.9, "payload": {"uuid": "u-plan", "filename": "plan.txt", "unit_index": 0, "unit_type": "text_chunk", "source_text": "merger with acme next quarter", "owner_uid": 1000, "line_start": 12, "line_end": 30}});
    let (qdrant_url, asked) = fake_qdrant(vec![point]).await;
    let mut app: AppContext = (**state).clone();
    app.qdrant = crate::common::qdrant::Qdrant::new(
        reqwest::Client::new(),
        crate::common::qdrant::QdrantConfig { url: qdrant_url, api_key: None, rag_collection: "rag_test".to_string(), photo_collection: "photo_test".to_string() },
    );
    (state, app, asked, id)
}

/// Gives `app` a fake router, up and with an embedding.
async fn with_router(app: &AppContext) -> crate::services::fake_router::FakeRouter {
    use crate::services::fake_router::{FakeRouter, TOKEN};
    let fake = FakeRouter::start().await;
    app.settings
        .save(&crate::common::settings::SettingsLayer { ai_router_url: Some(fake.url.clone()), ai_router_token: Some(TOKEN.to_string()), ..Default::default() })
        .unwrap();
    let capabilities = serde_json::from_value(fake.script.lock().capabilities.clone()).unwrap();
    app.liveness.set_router(crate::services::ai_router::RouterState::answered(&fake.url, capabilities));
    fake
}

/// C2b: the units whose words match are candidates whether or not the
/// vectors can be had. With the router away the search answers with the
/// words, says its vectors are missing, and reads the unit (and who may see
/// it) from Qdrant by its id; with the router, a unit both found is one
/// candidate; a photo search leaves the words to its own retriever.
#[tokio::test]
async fn the_search_answers_with_the_words_when_the_vectors_cannot_be_had() {
    let (state, app, asked, id) = searchable_plan().await;
    let search = |app: &AppContext, profile: Option<Value>| {
        let (app, profile) = (app.clone(), profile);
        async move { search_units(&app, 1000, "merger acme", 10, profile, &new_projection_cache(), None, None).await.unwrap() }
    };

    // No router: no vectors. The words answer.
    let result = search(&app, None).await;
    assert_eq!(result.stats["degraded"], json!(["dense"]));
    assert_eq!(result.stats["lexical_candidate_count"], 1);
    assert_eq!(result.sources.len(), 1, "{:?}", result.stats);
    assert!(result.sources[0]["source_text"].as_str().unwrap().contains("acme"));
    // Where in the file the unit is reaches the source, from the point read back
    // by its id (chat-answer-sources-2026-11-24.md).
    assert_eq!((result.sources[0]["line_start"].as_u64(), result.sources[0]["line_end"].as_u64(), result.sources[0]["page_start"].is_null()), (Some(12), Some(30), true));
    assert!(result.stats["variant_errors"][0]["error"].as_str().unwrap().contains("embedding failed"));
    {
        let asked = asked.lock().unwrap();
        let (path, body) = asked.last().unwrap();
        assert!(path.ends_with("/collections/rag_test/points/scroll"), "{path}");
        let must = body["filter"]["must"].as_array().unwrap();
        assert_eq!(must[0]["has_id"], json!([id]), "the unit is read by its id");
        assert!(must.len() >= 2 || state.is_admin_uid(1000), "and the caller's visibility goes along: {body}");
    }

    // A photo search has its own words.
    let photo = search(&app, Some({
        let mut profile = photo_query_profile("merger acme", 10);
        profile["payload_fields"] = json!(["uuid", "filename", "unit_index", "unit_type", "source_text"]);
        profile
    }))
    .await;
    assert_eq!(photo.stats["lexical_candidate_count"], 0);

    // The router answers: the vectors find the unit, and the words find the same one.
    let _fake = with_router(&app).await;
    let result = search(&app, None).await;
    assert_eq!(result.stats["degraded"], json!([]));
    assert_eq!(result.stats["lexical_candidate_count"], 0, "found by the vector already: one candidate");
    assert_eq!(result.sources.len(), 1);
    assert_eq!(result.sources[0]["line_start"].as_u64(), Some(12), "found by the vector, it says where it is too");
}

/// The queries of one call are searched side by side, a few at a time, and
/// still answered in their order; each is embedded once.
#[tokio::test]
async fn the_queries_of_a_call_are_searched_together_and_kept_in_order() {
    let (_state, app, _asked, _id) = searchable_plan().await;
    let fake = with_router(&app).await;
    fake.script.lock().embed_delay_ms = 300;
    let queries: Vec<String> = ["merger", "acme", "quarter", "next", "weather"].map(str::to_string).to_vec();
    let started = std::time::Instant::now();
    let result = search_units_boolean(&app, 1000, &queries, "any", 10, &new_projection_cache(), None).await.unwrap();
    let took = started.elapsed();

    assert_eq!(fake.asked("embeddings").len(), queries.len());
    // One after the other they are 1.5 seconds of embedding; three at a time, 0.6.
    assert!(took < std::time::Duration::from_millis(1500), "one after the other: {took:?}");
    assert!(took >= std::time::Duration::from_millis(600), "more than three at once: {took:?}");
    assert_eq!(result.stats["queries"], json!(queries));
    assert_eq!(result.files.len(), 1);
    let matched: Vec<&str> = result.files[0]["matched_queries"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
    let in_order: Vec<&str> = queries.iter().map(String::as_str).filter(|query| matched.contains(query)).collect();
    assert_eq!(matched, in_order);
    assert!(matched.len() >= 4, "{matched:?}");
}
