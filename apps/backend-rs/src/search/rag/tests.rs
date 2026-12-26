use super::*;

/// SD-76: a search held to a set of files names them to Qdrant as a
/// `must`, beside the modality and the ACL hint, which stay as they were
/// when no set is given.
#[test]
fn the_prefilter_can_hold_the_search_to_a_set_of_files() {
    let state = crate::api::test_support::test_state();
    let uuids = vec!["a".to_string(), "b".to_string()];
    let held = search_prefilter(&state, 1000, Some(&["image"]), Some(&uuids)).expect("filter");
    let must = held["must"].as_array().expect("must");
    assert_eq!(must[0]["key"], "modality");
    assert_eq!(must[1], json!({ "key": "uuid", "match": { "any": ["a", "b"] } }));
    assert!(must[2]["should"].is_array(), "the ACL hint stays nested");
    // As before when no set is given.
    assert!(search_prefilter(&state, 1000, None, None).expect("acl")["should"].is_array());
    let narrowed = search_prefilter(&state, 1000, Some(&["image"]), None).expect("filter");
    assert_eq!(narrowed["must"].as_array().unwrap().len(), 2);
    // An empty set matches nothing, and is not dropped.
    let none = search_prefilter(&state, 1000, None, Some(&[])).expect("filter");
    assert_eq!(none["must"][0], json!({ "key": "uuid", "match": { "any": [] } }));
}

#[test]
fn near_duplicate_embeddings_are_detected_by_cosine() {
    let same_query = embedding_profile::text("bge-m3").same_query;
    let base = vec![0.6, 0.8, 0.0];
    assert!(is_near_duplicate_embedding(&base, &base, same_query));
    assert!(is_near_duplicate_embedding(&base, &[0.61, 0.79, 0.02], same_query));
    assert!(!is_near_duplicate_embedding(&base, &[0.0, 0.0, 1.0], same_query));
    assert!(!is_near_duplicate_embedding(&base, &[0.6, 0.8], same_query));
    assert!(!is_near_duplicate_embedding(&[], &[], same_query));
}

#[test]
fn boolean_candidate_limit_is_a_bounded_multiple_of_the_unit_budget() {
    assert_eq!(boolean_candidate_limit(80), 240);
    assert_eq!(boolean_candidate_limit(320), 600);
    assert_eq!(boolean_candidate_limit(1), 60);
    // 旧挙動: build_query_profile 経由では top_k*10 = 800 になっていた
    let profile = build_query_profile("会議 議事録", 80);
    assert_eq!(value_usize(profile.get("candidate_limit"), 0), 800);
}

/// PA-89: a photo search asks for twice its unit budget, not ten times,
/// and for the payload keys the scoring reads — which must be all of
/// them, or a photo ranks differently than it did with the full payload.
#[test]
fn a_photo_search_is_bounded_and_scores_the_same_on_its_payload_fields() {
    let profile = photo_query_profile("夜景", 500);
    assert_eq!(value_usize(profile.get("candidate_limit"), 0), 1000);
    assert_eq!(value_usize(build_query_profile("夜景", 500).get("candidate_limit"), 0), 5000);

    let full = json!({
        "uuid": "u1", "source_key": "u1:2:image_ocr", "unit_index": 2,
        "unit_type": "image_ocr", "search_role": "image_ocr", "modality": "image",
        "filename": "IMG_0001.jpg", "path": "/旅行/IMG_0001.jpg", "indexed_path": "/旅行/IMG_0001.jpg",
        "source_text": "駅前の看板", "display_text": "駅前の看板の文字", "summary": "看板",
        "search_text": "看板 駅前 夜景", "caption_text": "夜の駅前", "ocr_text": "東京駅",
        "transcription_provider": "whisper", "transcription_model": "large",
        "transcription_language": "ja",
        "caption_model": "qwen", "caption_device": "cuda", "ocr_provider": "yomitoku",
        "acl_principals": ["1000"], "owner_uid": 1000, "timestamp": 1.0,
    });
    let narrowed = Value::Object(
        full.as_object()
            .unwrap()
            .iter()
            .filter(|(key, _)| PHOTO_PAYLOAD_FIELDS.contains(&key.as_str()))
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect(),
    );
    assert!(narrowed.get("caption_model").is_none());
    for query in ["夜景", "東京駅", "看板の文字", "IMG_0001", "whisper ja"] {
        let variant = VariantTokens::new(query);
        let (a, b) = (LexicalPayload::from_payload(&full), LexicalPayload::from_payload(&narrowed));
        assert_eq!(a.score(&variant), b.score(&variant), "{query}");
        assert_eq!(a.match_reason(&variant), b.match_reason(&variant), "{query}");
    }
    assert_eq!(unit_search_weight(&full), unit_search_weight(&narrowed));
}

// The tokeniser's own cases moved to `common::text_tokens` with it.

#[test]
fn lexical_score_is_graded_for_japanese_queries() {
    let payload = json!({
        "filename": "2024-04 定例会議 議事録.txt",
        "source_text": "定例会議の議事録。開催場所は本社 3F 会議室。",
    });
    let score = lexical_score("会議の議事録の場所", &payload);
    assert!(score > 0.5 && score < 1.0, "score={score}");
    let unrelated = lexical_score("旅行の写真", &json!({"source_text": "決算報告書"}));
    assert_eq!(unrelated, 0.0);
}

/// Files and units of the same relevance (copies of one text) come in the same
/// order from every search, so the same ones are left when the list is cut.
#[test]
fn equal_ranks_keep_one_order() {
    let source = |uuid: &str, unit: usize| {
        json!({ "uuid": uuid, "source_key": format!("{uuid}:{unit}:text_chunk"), "unit_index": unit, "unit_type": "text_chunk", "relevance": 0.5, "score": 0.5 })
    };
    let uuids: Vec<String> = (0..20).map(|n| format!("u-{n:02}")).collect();
    let of = |files: &[Value]| files.iter().map(|file| file["uuid"].as_str().unwrap().to_string()).collect::<Vec<_>>();

    // The files of one search, found in the other order.
    let sources: Vec<Value> = uuids.iter().rev().flat_map(|uuid| [source(uuid, 1), source(uuid, 0)]).collect();
    let files = group_sources_by_file(&sources);
    assert_eq!(of(&files), uuids);

    // The files of several queries, cut at 5, and each one's own units.
    let queries = vec!["one".to_string(), "two".to_string()];
    let results: Vec<RagSearchResult> =
        (0..2).map(|_| RagSearchResult { contexts: Vec::new(), sources: sources.clone(), files: files.clone(), stats: json!({}) }).collect();
    let same: HashSet<String> = uuids.iter().cloned().collect();
    // One rank for all: the reciprocal ranks would tell them apart.
    let mut scores = boolean_file_scores(&queries, &results, &same);
    for score in scores.values_mut() {
        score["reciprocal_rank"] = json!(1.0);
    }
    let (ranked, order) = boolean_ranked_files(scores, 5);
    assert_eq!(of(&ranked), uuids[..5]);
    let by_file = boolean_sources_by_file(boolean_source_map(&queries, &results, &order));
    for uuid in &uuids[..5] {
        assert_eq!(by_file[uuid][0]["source_key"], format!("{uuid}:0:text_chunk"));
    }
}
