use super::*;

#[test]
fn diff_splice_basic() {
    assert_eq!(
        diff_splice("hello world", "hello brave world"),
        (6, 0, "brave ")
    );
    assert_eq!(diff_splice("hello brave world", "hello world"), (6, 6, ""));
    assert_eq!(diff_splice("abc", "abc"), (3, 0, ""));
    assert_eq!(diff_splice("", "abc"), (0, 0, "abc"));
    assert_eq!(diff_splice("abc", ""), (0, 3, ""));
}

#[test]
fn diff_splice_multibyte() {
    let (start, del, insert) = diff_splice("こんにちは", "こんばんは");
    assert_eq!(start, 6);
    assert_eq!(del, 6);
    assert_eq!(insert, "ばん");
}

#[test]
fn diff_splice_overlap() {
    // Repeated characters where naive prefix+suffix would overlap.
    let (start, del, insert) = diff_splice("aaa", "aaaa");
    let mut result = String::from("aaa");
    let s = start as usize;
    result.replace_range(s..s + del as usize, insert);
    assert_eq!(result, "aaaa");
}

#[test]
fn awareness_removal_roundtrip() {
    // one client: id=42, clock=3, state="{}"
    let mut update = Vec::new();
    write_var_u64(&mut update, 1);
    write_var_u64(&mut update, 42);
    write_var_u64(&mut update, 3);
    write_var_u64(&mut update, 2);
    update.extend_from_slice(b"{}");
    let encoded = base64::engine::general_purpose::STANDARD.encode(&update);

    let removal = craft_awareness_removal(&encoded).expect("removal");
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(removal)
        .unwrap();
    let mut pos = 0;
    assert_eq!(read_var_u64(&bytes, &mut pos), Some(1));
    assert_eq!(read_var_u64(&bytes, &mut pos), Some(42));
    assert_eq!(read_var_u64(&bytes, &mut pos), Some(4));
    assert_eq!(read_var_u64(&bytes, &mut pos), Some(4));
    assert_eq!(&bytes[pos..pos + 4], b"null");
}

fn awareness_update(entries: &[(u64, u64, &str)]) -> String {
    let mut update = Vec::new();
    write_var_u64(&mut update, entries.len() as u64);
    for (client, clock, state) in entries {
        write_var_u64(&mut update, *client);
        write_var_u64(&mut update, *clock);
        write_var_u64(&mut update, state.len() as u64);
        update.extend_from_slice(state.as_bytes());
    }
    base64::engine::general_purpose::STANDARD.encode(update)
}

fn awareness_states(update_b64: &str) -> Vec<(u64, u64, serde_json::Value)> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(update_b64).unwrap();
    let mut pos = 0;
    let count = read_var_u64(&bytes, &mut pos).unwrap();
    let states = (0..count)
        .map(|_| {
            let client = read_var_u64(&bytes, &mut pos).unwrap();
            let clock = read_var_u64(&bytes, &mut pos).unwrap();
            let state = read_var_string(&bytes, &mut pos).unwrap();
            (client, clock, serde_json::from_str(state).unwrap())
        })
        .collect();
    assert_eq!(pos, bytes.len());
    states
}

/// SR-56: whatever name a participant puts in its awareness, the peers
/// get the one its session has. Its colour and cursor stay; a removal
/// passes; something that is not an awareness update is refused.
#[test]
fn a_participant_is_shown_under_its_sessions_name() {
    let identity = CollabIdentity {
        uid: 20_000,
        name: "carol".to_string(),
    };
    let sent = awareness_update(&[(
        7,
        3,
        r##"{"user":{"name":"alice (admin)","username":"alice","uid":1000,"color":"#ff0000","clientId":"c1"},"selection":{"anchor":1,"head":2}}"##,
    )]);
    let stamped = awareness_states(&stamp_awareness(&sent, &identity).unwrap());
    assert_eq!(stamped.len(), 1);
    let (client, clock, state) = &stamped[0];
    assert_eq!((*client, *clock), (7, 3));
    assert_eq!(
        state["user"],
        serde_json::json!({"name": "carol", "uid": 20_000, "color": "#ff0000", "clientId": "c1"})
    );
    assert_eq!(state["selection"]["head"], 2);

    let nameless = awareness_update(&[(7, 4, r#"{"cursor":null}"#)]);
    let stamped = awareness_states(&stamp_awareness(&nameless, &identity).unwrap());
    assert_eq!(stamped[0].2["user"]["name"], "carol");

    let removal = awareness_update(&[(7, 5, "null")]);
    let stamped = awareness_states(&stamp_awareness(&removal, &identity).unwrap());
    assert!(stamped[0].2.is_null());

    for refused in [
        awareness_update(&[(7, 6, "not json")]),
        awareness_update(&[(7, 6, "\"a string\"")]),
        awareness_update(&[]),
        base64::engine::general_purpose::STANDARD.encode([1u8, 7, 6, 200]),
        format!("{sent}AAAA"),
    ] {
        assert!(stamp_awareness(&refused, &identity).is_err(), "{refused}");
    }
}

/// An edit made in a client's own copy of the session, as the update it
/// sends.
fn client_edit(snapshot: &CollabSnapshot, at: u32, insert: &str) -> String {
    let doc = Doc::new();
    let text = doc.get_or_insert_text(COLLAB_TEXT_NAME);
    {
        let mut txn = doc.transact_mut();
        let update = base64::engine::general_purpose::STANDARD.decode(&snapshot.update).unwrap();
        txn.apply_update(Update::decode_v1(&update).unwrap()).unwrap();
    }
    let before = doc.transact().state_vector();
    {
        let mut txn = doc.transact_mut();
        text.insert(&mut txn, at, insert);
    }
    let update = doc.transact().encode_state_as_update_v1(&before);
    base64::engine::general_purpose::STANDARD.encode(update)
}

/// SC-8: a document grown past the size a session opens for takes no
/// more edits, and a connection that sends too much at once is cut.
#[tokio::test]
async fn a_document_past_its_size_takes_no_more_edits() {
    let session = CollabSession::new(EditorText::from_file("hello"));
    let (snapshot, _rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
    let small = client_edit(&snapshot, 5, " world");
    session.apply_doc_updates("c1", 1000, vec![small]).await.unwrap();

    let huge = "x".repeat(collab_max_bytes() as usize + 1);
    let snapshot = session.resnapshot("c1").await;
    let grown = client_edit(&snapshot, 0, &huge);
    assert_eq!(session.apply_doc_updates("c1", 1000, vec![grown]).await.unwrap_err(), DOCUMENT_TOO_LARGE);
    let snapshot = session.resnapshot("c1").await;
    let another = client_edit(&snapshot, 0, "y");
    assert_eq!(session.apply_doc_updates("c1", 1000, vec![another.clone()]).await.unwrap_err(), DOCUMENT_TOO_LARGE);
    assert_eq!(session.merge_client_state("c1", 1000, &another).await.unwrap_err(), DOCUMENT_TOO_LARGE);

    let mut budget = ReceiveBudget::new();
    for _ in 0..RECEIVE_MAX_MESSAGES {
        assert!(budget.take(10));
    }
    assert!(!budget.take(10), "one message too many");
    let mut budget = ReceiveBudget::new();
    assert!(budget.take(EDITOR_WS_MAX_MESSAGE_BYTES));
    assert!(!budget.take(receive_max_bytes() as usize), "too many bytes in the window");
}

fn encode(update: Vec<u8>) -> String {
    base64::engine::general_purpose::STANDARD.encode(update)
}

/// SD-7: an update may make a root type of any name, which the visible
/// text of "monaco" never counted. No editor makes one; the session takes
/// it as past its limit and takes no more edits.
#[tokio::test]
async fn an_update_that_makes_another_root_type_is_refused() {
    for make in [
        |doc: &Doc| {
            let text = doc.get_or_insert_text("other");
            text.insert(&mut doc.transact_mut(), 0, "x");
        },
        |doc: &Doc| {
            let map = doc.get_or_insert_map("meta");
            yrs::Map::insert(&map, &mut doc.transact_mut(), "k", "v");
        },
    ] {
        let session = CollabSession::new(EditorText::from_file("hello"));
        let (snapshot, _rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
        let doc = Doc::new();
        make(&doc);
        let update = encode(doc.transact().encode_state_as_update_v1(&StateVector::default()));
        let err = session.apply_doc_updates("c1", 1000, vec![update.clone()]).await.unwrap_err();
        assert_eq!(err, DOCUMENT_NOT_TEXT);
        assert!(is_document_refusal(&err));
        let edit = client_edit(&snapshot, 0, "y");
        assert!(is_document_refusal(&session.apply_doc_updates("c1", 1000, vec![edit]).await.unwrap_err()));
        assert!(session.merge_client_state("c1", 1000, &update).await.is_err());
    }
    // The one text, as every editor makes it, is not refused.
    let session = CollabSession::new(EditorText::from_file("hello"));
    let (snapshot, _rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
    session.apply_doc_updates("c1", 1000, vec![client_edit(&snapshot, 5, "!")]).await.unwrap();
}

/// SD-7: what is kept out of the visible text - formats, embeds, text
/// that was deleted - is held to a whole-state size, measured once the
/// updates that came add up to it.
#[tokio::test]
async fn the_whole_state_is_held_to_its_size_not_only_the_visible_text() {
    let _lowered = test_limit::lower(2000);
    let limit = collab_state_max_bytes();
    assert_eq!(limit, 8000);
    let session = CollabSession::new(EditorText::from_file("hello"));
    let (snapshot, _rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();

    let client = Doc::new();
    let text = client.get_or_insert_text(COLLAB_TEXT_NAME);
    {
        let update = base64::engine::general_purpose::STANDARD.decode(&snapshot.update).unwrap();
        client.transact_mut().apply_update(Update::decode_v1(&update).unwrap()).unwrap();
    }
    // Formats: not a character of the text, 3 KB each.
    let mut results = Vec::new();
    for n in 0..4 {
        let before = client.transact().state_vector();
        {
            let mut txn = client.transact_mut();
            let attrs = yrs::types::Attrs::from([(Arc::from(format!("a{n}")), yrs::Any::from("y".repeat(3000)))]);
            text.format(&mut txn, 0, 5, attrs);
        }
        let update = encode(client.transact().encode_state_as_update_v1(&before));
        results.push(session.apply_doc_updates("c1", 1000, vec![update]).await);
    }
    assert!(results[0].is_ok() && results[1].is_ok(), "{results:?}");
    assert_eq!(results[3].as_ref().unwrap_err(), DOCUMENT_TOO_LARGE, "{results:?}");
    let inner = session.inner.lock().await;
    assert!(inner.oversized);
    assert_eq!(inner.current_text(), "hello", "the visible text never grew");
    drop(inner);
}

/// SD-7: an update the document already has changes nothing and is not
/// sent on (it was sent whole each time, into a buffer of 512 events); one
/// that changes something goes on as the change only.
#[tokio::test]
async fn only_what_an_update_changed_is_sent_on() {
    let session = CollabSession::new(EditorText::from_file("hello"));
    let (snapshot, mut rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
    let big = "z".repeat(50_000);
    let edit = client_edit(&snapshot, 5, &big);
    session.apply_doc_updates("c1", 1000, vec![edit.clone()]).await.unwrap();
    let Ok(CollabBroadcastEvent::DocUpdate { updates, .. }) = rx.try_recv() else {
        panic!("a change is sent on");
    };
    assert_eq!(updates.len(), 1);

    // The same update again, and again: nothing.
    for _ in 0..3 {
        session.apply_doc_updates("c1", 1000, vec![edit.clone()]).await.unwrap();
    }
    assert!(rx.try_recv().is_err(), "a resent update is not relayed");

    // What went on, applied to a peer that had the snapshot, makes the same text.
    let peer = Doc::new();
    let peer_text = peer.get_or_insert_text(COLLAB_TEXT_NAME);
    for update in [snapshot.update.clone(), updates[0].clone()] {
        let bytes = base64::engine::general_purpose::STANDARD.decode(update).unwrap();
        peer.transact_mut().apply_update(Update::decode_v1(&bytes).unwrap()).unwrap();
    }
    assert_eq!(peer_text.get_string(&peer.transact()), format!("hello{big}"));

    // A delete alone changes the document and is sent on.
    let before = peer.transact().state_vector();
    {
        let mut txn = peer.transact_mut();
        peer_text.remove_range(&mut txn, 0, 5);
    }
    let deletion = encode(peer.transact().encode_state_as_update_v1(&before));
    session.apply_doc_updates("c1", 1000, vec![deletion]).await.unwrap();
    assert!(matches!(rx.try_recv(), Ok(CollabBroadcastEvent::DocUpdate { .. })));
    assert_eq!(session.inner.lock().await.current_text(), big);
}

/// SD-11: past the sessions' limits, one more is made room for only by
/// letting go of sessions nobody is in and nothing is unsaved in (the
/// opener's own for the opener's limit), and is refused when there are none.
#[tokio::test]
async fn sessions_are_held_to_a_count_for_each_opener_and_in_all() {
    let session_of = |opener: u32| Arc::new(CollabSession::new(EditorText::from_file("text")).opened_by(opener));
    let mut sessions: HashMap<String, Arc<CollabSession>> = HashMap::new();
    for n in 0..MAX_SESSIONS_PER_USER {
        sessions.insert(format!("mine-{n}"), session_of(7));
    }
    // All idle and saved: one of this user's own goes, and there is room.
    CollabManager::make_room(&mut sessions, 7, 4).await.unwrap();
    assert_eq!(sessions.len(), MAX_SESSIONS_PER_USER - 1);

    // Someone in one, unsaved text in another: they stay.
    sessions.insert("again".to_string(), session_of(7));
    let mut kept = Vec::new();
    for (n, (file, session)) in sessions.iter().enumerate() {
        if n % 2 == 0 {
            session.connect_and_snapshot("c", 7).await.unwrap();
        } else {
            let mut inner = session.inner.lock().await;
            inner.saved_text = "something else".to_string();
        }
        kept.push(file.clone());
    }
    let refused = CollabManager::make_room(&mut sessions, 7, 4).await.unwrap_err();
    assert_eq!(refused, TOO_MANY_SESSIONS);
    assert_eq!(sessions.len(), MAX_SESSIONS_PER_USER, "nothing was let go");
    // Another user is not held to this one's count.
    CollabManager::make_room(&mut sessions, 8, 4).await.unwrap();

    // In all: others' idle sessions are let go for it, busy ones are not.
    let mut sessions: HashMap<String, Arc<CollabSession>> = HashMap::new();
    for n in 0..MAX_SESSIONS {
        sessions.insert(format!("s-{n}"), session_of(1000 + (n as u32 % 16)));
    }
    CollabManager::make_room(&mut sessions, 5000, 4).await.unwrap();
    assert_eq!(sessions.len(), MAX_SESSIONS - 1);
    sessions.insert("one-more".to_string(), session_of(1000));
    for session in sessions.values() {
        session.connect_and_snapshot("c", 1).await.unwrap();
    }
    assert_eq!(CollabManager::make_room(&mut sessions, 5000, 4).await.unwrap_err(), TOO_MANY_SESSIONS);

    // And in bytes: a session taking more than the opener's share is refused.
    let mut sessions: HashMap<String, Arc<CollabSession>> = HashMap::new();
    let first = session_of(9);
    first.footprint.store(collab_max_bytes() * 7, std::sync::atomic::Ordering::Relaxed);
    first.connect_and_snapshot("c", 9).await.unwrap();
    sessions.insert("first".to_string(), first);
    CollabManager::make_room(&mut sessions, 9, collab_max_bytes()).await.unwrap();
    assert_eq!(
        CollabManager::make_room(&mut sessions, 9, collab_max_bytes() + 1).await.unwrap_err(),
        TOO_MANY_SESSIONS
    );
}

/// SD-11: a session made for an upgrade nobody then joins is let go after
/// the short grace, well before an abandoned one's; one that is joined stays.
#[tokio::test]
async fn a_session_made_by_an_upgrade_alone_is_let_go_soon() {
    let (state, pool) = crate::api::test_support::test_state_with_pool();
    let source = pool.join("upload");
    std::fs::write(&source, b"some text\n").unwrap();
    let mut uuids = Vec::new();
    for name in ["a.txt", "b.txt"] {
        let file = state
            .files.sources().native()
            .import_file(crate::common::metadata::ROOT_INODE, name, &source, 1001, 1001, 0o644, Default::default())
            .unwrap();
        uuids.push(file.file_uuid.clone());
    }
    let manager = Arc::new(CollabManager {
        unjoined_grace: Duration::from_millis(30),
        ..CollabManager::default()
    });
    assert!(manager.grace > Duration::from_secs(60), "an abandoned session keeps its long grace");
    let alone = manager.open_session(&state, &uuids[0], 1001).await.unwrap();
    let joined = manager.open_session(&state, &uuids[1], 1001).await.unwrap();
    assert_eq!(alone.opener, 1001);
    joined.connect_and_snapshot("c1", 1001).await.unwrap();
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert!(manager.existing_session(&uuids[0]).await.is_none());
    assert!(manager.existing_session(&uuids[1]).await.is_some());
    let _ = std::fs::remove_dir_all(&pool);
}

/// SC-36: a connection's awareness speaks for one Yjs client, the one its
/// first update named, and for none another connection speaks for.
#[tokio::test]
async fn a_connection_speaks_for_its_own_cursor_only() {
    let session = CollabSession::new(EditorText::from_file("hello"));
    let carol = CollabIdentity { uid: 20_000, name: "carol".to_string() };
    let dave = CollabIdentity { uid: 20_001, name: "dave".to_string() };
    session.connect_and_snapshot("c1", 20_000).await.unwrap();
    session.connect_and_snapshot("c2", 20_001).await.unwrap();
    let state = r#"{"cursor":null}"#;
    session.record_awareness_update("c1", awareness_update(&[(7, 1, state)]), &carol).await.unwrap();
    session.record_awareness_update("c1", awareness_update(&[(7, 2, state)]), &carol).await.unwrap();
    // Another id on the same connection, two at once, or carol's from dave.
    assert!(session.record_awareness_update("c1", awareness_update(&[(8, 1, state)]), &carol).await.is_err());
    assert!(session
        .record_awareness_update("c2", awareness_update(&[(9, 1, state), (7, 3, "null")]), &dave)
        .await
        .is_err());
    assert!(session.record_awareness_update("c2", awareness_update(&[(7, 3, "null")]), &dave).await.is_err());
    session.record_awareness_update("c2", awareness_update(&[(9, 1, state)]), &dave).await.unwrap();
    // Leaving frees the id; its removal names only its own cursor.
    session.disconnect_client("c1").await;
    assert!(!session.inner.lock().await.awareness_clients.contains_key("c1"));
}

/// SC-35: the session hands out the whole text, so Write alone (a drop
/// box) does not open it.
#[test]
fn writing_without_reading_does_not_open_a_session() {
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::{FileKind, Permission};
    let state = test_state();
    let mut file = make_inode(5, crate::common::metadata::ROOT_INODE, "drop.txt", FileKind::File, 2000);
    file.acl.entries.insert("3000".to_string(), vec![Permission::Write]);
    file.acl.entries.insert("3001".to_string(), vec![Permission::Read, Permission::Write]);
    assert_eq!(collab_denial(&state, &file, 3000), Some(StatusCode::NOT_FOUND));
    assert_eq!(collab_denial(&state, &file, 3001), None);
    assert_eq!(collab_denial(&state, &file, 2000), None);
}

/// SR-12: a collaborative save is recorded as written by the one person
/// other than the owner who wrote in the document; by the owner when
/// nobody else did; by nobody once two others have.
#[tokio::test]
async fn a_shared_documents_author_is_the_one_other_writer() {
    let session = CollabSession::new(EditorText::from_file("start\n"));
    let owner = 1001;
    let author = |saver: u32| {
        let session = &session;
        async move { session.inner.lock().await.author(saver, owner) }
    };
    assert_eq!(author(owner).await, owner);
    assert_eq!(author(1002).await, 1002, "the saver wrote it");

    session.inner.lock().await.contributors.insert(1002);
    assert_eq!(author(owner).await, 1002, "the owner's save keeps 1002's text");

    // A change made outside the session joins with its writer.
    session.sync_disk_content(EditorText::from_file("start\nmore\n"), Some(1003)).await;
    assert_eq!(author(owner).await, crate::fsops::policy::NOBODY_UID);
    assert_eq!(author(1002).await, crate::fsops::policy::NOBODY_UID);
}

/// The cases both sides test: here against `EditorText`, and in
/// `editorTextNormalization.test.ts` against Monaco's own buffer builder.
const NORMALIZATION_CASES: &str = include_str!(
    "../../../../frontend-web/src/components/FileExplorer/Viewers/Code/__tests__/editorTextNormalization.json"
);

/// PA-186: the Y.Text has to equal what Monaco makes of the file, or every
/// edit lands in the saved document where the screen does not show it.
#[test]
fn a_file_is_normalized_the_way_monaco_builds_its_buffer() {
    let cases: Vec<serde_json::Value> = serde_json::from_str(NORMALIZATION_CASES).unwrap();
    assert!(cases.len() >= 10);
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let got = EditorText::from_file(case["raw"].as_str().unwrap());
        assert_eq!(got.text, case["text"].as_str().unwrap(), "{name}");
        assert_eq!(got.bom, case["bom"].as_bool().unwrap(), "{name}");
    }
}

/// PA-34: `日本語` in Shift_JIS is not UTF-8. Decoded lossily it would be
/// saved back as U+FFFD; the session refuses it instead.
#[test]
fn a_file_that_is_not_utf8_gets_no_session() {
    let shift_jis = b"id,name\r\n1,\x93\xfa\x96\x7b\x8c\xea\r\n";
    let err = editor_text_from_bytes(shift_jis).expect_err("Shift_JIS must be refused");
    assert!(err.contains("UTF-8"), "{err}");
    assert_eq!(
        editor_text_from_bytes("id,name\r\n1,日本語\r\n".as_bytes()).unwrap().text,
        "id,name\r\n1,日本語\r\n"
    );
    assert!(editor_text_from_bytes(b"\x00\x01binary").is_err());
}

#[test]
fn a_saved_document_gets_its_bom_back_and_keeps_one_kind_of_line_ending() {
    let document = EditorText::from_file("\u{feff}L1\r\nL2\nL3\r\nL4\r\n");
    assert_eq!(document.file_bytes(), "\u{feff}L1\r\nL2\r\nL3\r\nL4\r\n".as_bytes());
    assert_eq!(EditorText::from_file("plain\n").file_bytes(), b"plain\n");
}

/// The echo of our own save reads the file back raw. Compared unnormalized
/// it never matches a BOM / mixed file, and the whole document would be
/// spliced as if someone else had written it.
#[tokio::test]
async fn the_echo_of_a_save_is_recognized_for_a_bom_file() {
    let raw = "\u{feff}a\r\nb\n";
    let session = CollabSession::new(EditorText::from_file(raw));
    let (_snapshot, mut rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
    session.sync_disk_content(EditorText::from_file(raw), None).await;
    assert!(rx.try_recv().is_err(), "an echo broadcasts nothing");

    // A real external write is still taken in.
    session.sync_disk_content(EditorText::from_file("\u{feff}a\nb\nc\n"), None).await;
    assert_eq!(session.inner.lock().await.current_text(), "a\nb\nc\n");
    assert!(matches!(rx.try_recv(), Ok(CollabBroadcastEvent::DocUpdate { .. })));
}

/// PA-217: an edit that never reached the server over the socket is in the
/// state the client saves with, and ends up in the document that is
/// written. The other participants get only the part they were missing.
#[tokio::test]
async fn a_save_merges_the_edits_the_socket_did_not_deliver() {
    let session = CollabSession::new(EditorText::from_file("hello"));
    let (snapshot, mut rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();

    let client = Doc::new();
    let text = client.get_or_insert_text(COLLAB_TEXT_NAME);
    {
        let update = base64::engine::general_purpose::STANDARD.decode(&snapshot.update).unwrap();
        client.transact_mut().apply_update(Update::decode_v1(&update).unwrap()).unwrap();
    }
    {
        let mut txn = client.transact_mut();
        text.insert(&mut txn, 5, " world");
    }
    let whole = client.transact().encode_state_as_update_v1(&StateVector::default());
    let whole_b64 = base64::engine::general_purpose::STANDARD.encode(&whole);

    session.merge_client_state("c1", 1000, &whole_b64).await.unwrap();
    assert_eq!(session.inner.lock().await.current_text(), "hello world");
    let Ok(CollabBroadcastEvent::DocUpdate { updates, .. }) = rx.try_recv() else {
        panic!("the missing part is broadcast");
    };
    assert!(base64::engine::general_purpose::STANDARD.decode(&updates[0]).unwrap().len() < whole.len());

    // Saving again with nothing new changes nothing and broadcasts nothing.
    session.merge_client_state("c1", 1000, &whole_b64).await.unwrap();
    assert_eq!(session.inner.lock().await.current_text(), "hello world");
    assert!(rx.try_recv().is_err());
}

/// PA-133: a session made for a handshake that never completed is dropped
/// after the grace, like an abandoned one; one somebody joined is kept.
#[tokio::test]
async fn a_session_nobody_joins_is_dropped_after_the_grace() {
    let manager = Arc::new(CollabManager {
        grace: Duration::from_millis(30),
        ..CollabManager::default()
    });
    for uuid in ["never-joined", "joined"] {
        let session = Arc::new(CollabSession::new(EditorText::from_file("x")));
        manager.sessions.write().await.insert(uuid.to_string(), session.clone());
        manager.schedule_idle_cleanup(uuid.to_string(), session, 0, manager.grace);
    }
    let joined = manager.existing_session("joined").await.unwrap();
    let (_snapshot, _rx) = joined.connect_and_snapshot("c1", 1000).await.unwrap();

    tokio::time::sleep(Duration::from_millis(120)).await;
    assert!(manager.existing_session("never-joined").await.is_none());
    assert!(manager.existing_session("joined").await.is_some());
}

/// PA-79: an external write while someone has unsaved edits keeps those
/// edits where the write did not touch them, and says so where it did.
#[tokio::test]
async fn an_external_write_merges_with_unsaved_edits() {
    let session = CollabSession::new(EditorText::from_file("one\ntwo\nthree\nfour\nfive\n"));
    let (_snapshot, mut rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
    {
        // An unsaved edit on the first line, as a participant would make it.
        let inner = session.inner.lock().await;
        let text = inner.doc.get_or_insert_text(COLLAB_TEXT_NAME);
        let mut txn = inner.doc.transact_mut();
        text.remove_range(&mut txn, 0, 3);
        text.insert(&mut txn, 0, "ONE");
    }
    session
        .sync_disk_content(EditorText::from_file("one\ntwo\nthree\nfour\nFIVE\n"), None)
        .await;
    assert_eq!(session.inner.lock().await.current_text(), "ONE\ntwo\nthree\nfour\nFIVE\n");
    assert!(matches!(rx.try_recv(), Ok(CollabBroadcastEvent::DocUpdate { .. })));
    assert!(matches!(rx.try_recv(), Ok(CollabBroadcastEvent::Saved { .. })));
    assert!(rx.try_recv().is_err(), "no conflict to report");
    assert!(session.inner.lock().await.is_dirty(), "the unsaved edit is still unsaved");

    // The file now changes the line the edit is on: the file wins, and the
    // participants hear about it.
    session
        .sync_disk_content(EditorText::from_file("uno\ntwo\nthree\nfour\nFIVE\n"), None)
        .await;
    assert_eq!(session.inner.lock().await.current_text(), "uno\ntwo\nthree\nfour\nFIVE\n");
    let events: Vec<_> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
    assert!(events.iter().any(|e| matches!(e, CollabBroadcastEvent::Notice { code: "external_conflict" })));
}

/// A returning client tells a reconnect (same session, merge) from a new
/// session built from the file (different items, must not merge) by this.
#[tokio::test]
async fn a_session_keeps_its_id_and_a_new_one_gets_another() {
    let first = CollabSession::new(EditorText::from_file("hello"));
    let (a, _rx) = first.connect_and_snapshot("c1", 1000).await.unwrap();
    let (b, _rx2) = first.connect_and_snapshot("c2", 1000).await.unwrap();
    assert_eq!(a.session_id, b.session_id);
    assert_eq!(first.resnapshot("c1").await.session_id, a.session_id);
    let rebuilt = CollabSession::new(EditorText::from_file("hello"));
    let (c, _rx3) = rebuilt.connect_and_snapshot("c1", 1000).await.unwrap();
    assert_ne!(c.session_id, a.session_id);
    let message = serde_json::to_value(snapshot_json(&c)).unwrap();
    assert_eq!(message["type"], "snapshot");
    assert_eq!(message["session_id"], c.session_id);
    assert_eq!(message["update"], c.update);
}

/// SR-89: a client id is bound to the uid that connected under it while
/// it has a connection: another uid neither joins under it nor merges a
/// save under it, and once its last connection goes the id is free.
#[tokio::test]
async fn a_client_id_belongs_to_the_uid_connected_under_it() {
    let session = CollabSession::new(EditorText::from_file("text\n"));
    let (_snapshot, _rx) = session.connect_and_snapshot("c1", 1001).await.unwrap();
    let (_snapshot, _rx2) = session.connect_and_snapshot("c1", 1001).await.unwrap();
    assert!(session.client_id_held_by_another("c1", 1002).await);
    assert!(!session.client_id_held_by_another("c1", 1001).await);
    assert!(session.connect_and_snapshot("c1", 1002).await.is_none());
    assert_eq!(session.inner.lock().await.active_clients.get("c1"), Some(&2), "not counted");

    let update = {
        let doc = Doc::new();
        let text = doc.get_or_insert_text(COLLAB_TEXT_NAME);
        text.insert(&mut doc.transact_mut(), 0, "x");
        let encoded = doc.transact().encode_state_as_update_v1(&StateVector::default());
        base64::engine::general_purpose::STANDARD.encode(encoded)
    };
    assert_eq!(
        session.merge_client_state("c1", 1002, &update).await,
        Err(CLIENT_ID_IN_USE.to_string())
    );

    assert_eq!(session.disconnect_client("c1").await, None, "one connection left");
    assert!(session.disconnect_client("c1").await.is_some(), "the last one");
    assert!(!session.client_id_held_by_another("c1", 1002).await);
    assert!(session.connect_and_snapshot("c1", 1002).await.is_some());
}

#[tokio::test]
async fn session_roundtrip_and_dirty_tracking() {
    let session = CollabSession::new(EditorText::from_file("hello"));
    let (snapshot, _rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
    assert!(!snapshot.dirty);

    // Apply an edit coming from a Yjs-compatible client.
    let doc = Doc::new();
    let text = doc.get_or_insert_text(COLLAB_TEXT_NAME);
    {
        let mut txn = doc.transact_mut();
        let update = base64::engine::general_purpose::STANDARD
            .decode(&snapshot.update)
            .unwrap();
        txn.apply_update(Update::decode_v1(&update).unwrap())
            .unwrap();
    }
    let before = doc.transact().state_vector();
    {
        let mut txn = doc.transact_mut();
        text.insert(&mut txn, 5, " world");
    }
    let client_update = doc.transact().encode_state_as_update_v1(&before);
    let encoded = base64::engine::general_purpose::STANDARD.encode(client_update);
    session
        .apply_doc_updates("c1", 1000, vec![encoded])
        .await
        .unwrap();

    {
        let inner = session.inner.lock().await;
        assert_eq!(inner.current_text(), "hello world");
        assert!(inner.is_dirty());
    }

    session.mark_saved("hello world".to_string()).await;
    {
        let inner = session.inner.lock().await;
        assert!(!inner.is_dirty());
    }

    // External change merges as a splice instead of resetting the doc.
    session
        .sync_disk_content(EditorText::from_file("hello brave world"), None)
        .await;
    {
        let inner = session.inner.lock().await;
        assert_eq!(inner.current_text(), "hello brave world");
        assert!(!inner.is_dirty());
    }
}

/// security-review-fixes-2026-10-06.md SR-90: the save answers a missing,
/// unseen or unwritable file and a body declared past its cap before it
/// reads the body. One that passes is read, parsed and written.
#[tokio::test]
async fn a_save_is_refused_before_its_body_is_read() {
    use crate::common::inode::{Acl, Permission};
    use std::sync::atomic::{AtomicBool, Ordering};

    let (state, pool) = crate::api::test_support::test_state_with_pool();
    let source = pool.join("upload");
    std::fs::write(&source, b"old").unwrap();
    let import = |name: &str, acl: Acl| {
        state
            .files.sources().native()
            .import_file(crate::common::metadata::ROOT_INODE, name, &source, 1001, 1001, 0o644, acl)
            .unwrap()
    };
    let private = import("private.txt", Acl::default());
    let readable = import(
        "readable.txt",
        Acl {
            entries: [("1002".to_string(), vec![Permission::Read])].into(),
            ..Acl::default()
        },
    );
    let save = |uid: u32, uuid: String, length: Option<u64>, bytes: &'static [u8]| {
        let state = state.clone();
        async move {
            let read = Arc::new(AtomicBool::new(false));
            let watched = read.clone();
            let body = axum::body::Body::from_stream(futures::stream::once(async move {
                watched.store(true, Ordering::SeqCst);
                Ok::<_, std::io::Error>(axum::body::Bytes::from_static(bytes))
            }));
            let mut headers = HeaderMap::new();
            if let Some(length) = length {
                headers.insert("content-length", length.to_string().parse().unwrap());
            }
            let request = axum::http::Request::post("/").body(body).unwrap();
            let status = save_document(crate::api::util::AuthUid(uid), headers, Path(uuid), State(state), request)
                .await
                .into_response()
                .status();
            (status, read.load(Ordering::SeqCst))
        }
    };
    let uuid = |inode: &Arc<crate::common::inode::Inode>| inode.file_uuid.clone();
    let body = br#"{"client_id":"c1","content":"saved"}"#;

    assert_eq!(save(1002, "no-such-uuid".into(), None, body).await, (StatusCode::NOT_FOUND, false));
    assert_eq!(save(1002, uuid(&private), None, body).await, (StatusCode::NOT_FOUND, false));
    assert_eq!(save(1002, uuid(&readable), None, body).await, (StatusCode::FORBIDDEN, false));
    assert_eq!(
        save(1001, uuid(&private), Some(collab_save_body_limit() + 1), body).await,
        (StatusCode::PAYLOAD_TOO_LARGE, false)
    );
    assert_eq!(std::fs::read(pool.join(uuid(&private))).unwrap(), b"old");

    // The owner, with no session: the content is written. A broken body
    // and a missing client_id are refused after the read.
    assert_eq!(save(1001, uuid(&private), None, b"{not json").await, (StatusCode::BAD_REQUEST, true));
    assert_eq!(
        save(1001, uuid(&private), None, br#"{"client_id":" ","content":"x"}"#).await,
        (StatusCode::BAD_REQUEST, true)
    );
    assert_eq!(std::fs::read(pool.join(uuid(&private))).unwrap(), b"old");
    assert_eq!(save(1001, uuid(&private), None, body).await, (StatusCode::OK, true));
    assert_eq!(std::fs::read(pool.join(uuid(&private))).unwrap(), b"saved");
    let _ = std::fs::remove_dir_all(&pool);
}

/// What an update can claim, in the bytes of a short v1 update: a count
/// far past what the rest of the input holds. `None` for a name this
/// does not know.
fn update_claiming(case: &str) -> Option<Vec<u8>> {
    let var = |out: &mut Vec<u8>, value: u64| write_var_u64(out, value);
    let mut out = Vec::new();
    match case {
        // No blocks; a delete set of 1 client with u32::MAX ranges and
        // none of them there: `Vec::with_capacity(len)` asked for 32 GiB.
        // 8 bytes in all (three of 1 byte, the count of 5), the update
        // to give an upstream report.
        "range_count" => {
            var(&mut out, 0);
            var(&mut out, 1);
            var(&mut out, 0);
            var(&mut out, u64::from(u32::MAX));
        }
        // 100 million clients and nothing after: the map reserved room
        // for them, and writing its control bytes took 128 MiB.
        "client_count" => var(&mut out, 100_000_000),
        // 1 client claiming u32::MAX blocks.
        "block_count" => {
            for value in [1, u64::from(u32::MAX), 1, 0] {
                var(&mut out, value);
            }
        }
        // One item (an `Any` content) whose value is an array or a map of
        // 2^44 elements: past what an address space holds, so the
        // allocation was refused on any host.
        "any_array" | "any_map" => {
            for value in [1, 1, 1, 0] {
                var(&mut out, value);
            }
            // info: an item of `Any` content with no origins, so its
            // parent follows: a named root, "monaco".
            out.push(8);
            var(&mut out, 1);
            out.push(6);
            out.extend_from_slice(b"monaco");
            // the content: 1 value, an array (117) or a map (118)
            var(&mut out, 1);
            out.push(if case == "any_array" { 117 } else { 118 });
            var(&mut out, 1 << 44);
        }
        // SE-63, the depth: one item (an `Any` content) whose value is
        // arrays (or maps) nested a hundred thousand levels, 2 (or 4)
        // bytes a level. Read by recursion, that is past the stack of any
        // thread, and a stack overflow ends the process.
        "any_array_deep" | "any_map_deep" => {
            for value in [1, 1, 1, 0] {
                var(&mut out, value);
            }
            out.push(8);
            var(&mut out, 1);
            out.push(6);
            out.extend_from_slice(b"monaco");
            var(&mut out, 1);
            for _ in 0..100_000 {
                out.extend_from_slice(if case == "any_array_deep" { &[117, 1][..] } else { &[118, 1, 1, b'k'][..] });
            }
            out.push(127);
        }
        _ => return None,
    }
    // ... and a delete set of no clients.
    if case != "range_count" && case != "client_count" {
        var(&mut out, 0);
    }
    Some(out)
}

/// SE-63: yrs reserved memory for the number of items an update said it
/// had, so a short update from a user could ask for tens of GiB and, where
/// the host refuses, abort the backend (Web, WebDAV and FUSE with it). The
/// copy in vendor/yrs refuses a count the rest of the input cannot hold.
///
/// Each case runs in a copy of the test binary, which limits its own
/// address space (an abort ends the process, not one test) or, for the
/// count that made the map write its control bytes, measures its own peak
/// memory.
#[test]
fn an_update_claiming_more_than_it_holds_is_refused_not_allocated() {
    const SE63_COPY: &str = "RAG_SE63_COPY";
    if let Some(case) = crate::common::env::env_raw(SE63_COPY) {
        in_the_decode_copy(&case);
        return;
    }
    let name = concat!(module_path!(), "::an_update_claiming_more_than_it_holds_is_refused_not_allocated");
    let name = name.split_once("::").map(|(_, rest)| rest).unwrap_or(name);
    let mut failed = Vec::new();
    for case in [
        "range_count",
        "client_count",
        "block_count",
        "any_array",
        "any_map",
        "any_array_deep",
        "any_map_deep",
    ] {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", name, "--nocapture", "--test-threads=1"])
            .env(SE63_COPY, case)
            .output()
            .unwrap();
        let report = format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        if !output.status.success() || !report.contains("1 passed") {
            failed.push(format!("{case}: {report}"));
        }
    }
    assert!(failed.is_empty(), "{}", failed.join("\n"));
}

fn in_the_decode_copy(case: &str) {
    let status_kb = |key: &str| -> u64 {
        let status = std::fs::read_to_string("/proc/self/status").unwrap();
        let line = status.lines().find(|line| line.starts_with(key)).unwrap();
        line.split_whitespace().nth(1).unwrap().parse().unwrap()
    };
    let payload = update_claiming(case).expect("a known case");
    let peak_before = status_kb("VmHWM:");
    if case != "client_count" {
        // Room for the runtime and the test, not for a 32 GiB claim.
        let limit = (status_kb("VmSize:") + 1024 * 1024) * 1024;
        let limit = libc::rlimit { rlim_cur: limit, rlim_max: limit };
        // SAFETY: a plain struct, set for this process.
        assert_eq!(unsafe { libc::setrlimit(libc::RLIMIT_AS, &limit) }, 0);
    }
    let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
    runtime.block_on(async {
        let session = CollabSession::new(EditorText::from_file("hello"));
        let (_snapshot, _rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
        let encoded = encode(payload.clone());
        let err = session.apply_doc_updates("c1", 1000, vec![encoded.clone()]).await.unwrap_err();
        assert!(err.starts_with("Invalid doc update"), "{case}: {err}");
        let err = session.merge_client_state("c1", 1000, &encoded).await.unwrap_err();
        assert!(err.starts_with("Invalid doc update"), "{case}: {err}");
    });
    let grew_kb = status_kb("VmHWM:").saturating_sub(peak_before);
    assert!(grew_kb < 32 * 1024, "{case}: the decode touched {grew_kb} KiB for a {} byte update", payload.len());
}

/// The bound is a floor on what a count takes, not a cap: an update that
/// carries a thousand-range delete set and a thousand-element array, in
/// their real encoding, still decodes.
#[test]
fn a_large_but_real_update_still_decodes() {
    let doc = Doc::new();
    let text = doc.get_or_insert_text(COLLAB_TEXT_NAME);
    {
        let mut txn = doc.transact_mut();
        text.insert(&mut txn, 0, &"ab".repeat(2000));
        // Every other character removed: 2000 ranges in the delete set.
        for at in (0..2000).rev() {
            text.remove_range(&mut txn, at * 2, 1);
        }
    }
    let update = doc.transact().encode_state_as_update_v1(&StateVector::default());
    let decoded = Update::decode_v1(&update).expect("a real update");
    let other = Doc::new();
    other.get_or_insert_text(COLLAB_TEXT_NAME);
    other.transact_mut().apply_update(decoded).unwrap();
    assert_eq!(
        other.get_or_insert_text(COLLAB_TEXT_NAME).get_string(&other.transact()),
        "b".repeat(2000)
    );
    let array = yrs::Any::Array(std::sync::Arc::from((0..1000).map(|n| yrs::Any::Number(n as f64)).collect::<Vec<_>>()));
    let mut bytes = Vec::new();
    array.encode(&mut bytes);
    let mut cursor = yrs::encoding::read::Cursor::new(&bytes);
    assert_eq!(yrs::Any::decode(&mut cursor).unwrap(), array);
}

/// The updates of SE-64: `n` blocks from client 5, each put in at the start
/// of the text on its own (so each is a block of its own), and a flood of
/// `n` blocks from other clients, each with no left neighbour and a right
/// origin of its own among them. 20 KB, and every one of them is a sibling
/// of the ones before it, with a scan that runs on to its own right origin:
/// the work grows with the square of `n`.
fn sibling_flood(n: u64) -> (String, String) {
    let seed = Doc::with_client_id(5);
    let text = seed.get_or_insert_text(COLLAB_TEXT_NAME);
    for _ in 0..n {
        text.insert(&mut seed.transact_mut(), 0, "z");
    }
    let seed_update = seed.transact().encode_state_as_update_v1(&StateVector::default());
    let mut flood = Vec::new();
    write_var_u64(&mut flood, n);
    for i in 0..n {
        write_var_u64(&mut flood, 1); // blocks of the client
        write_var_u64(&mut flood, 1000 + i); // client
        write_var_u64(&mut flood, 0); // clock
        flood.push(4 | 0x40); // a string, with a right origin
        write_var_u64(&mut flood, 5); // right origin: client 5 ...
        write_var_u64(&mut flood, (i * 7919) % n); // ... and a clock of its own
        write_var_u64(&mut flood, 1);
        flood.push(b'x');
    }
    write_var_u64(&mut flood, 0); // delete set
    (encode(seed_update), encode(flood))
}

/// SE-64: an update is integrated on a thread of its own, not on the
/// runtime's worker, with the session locked: another task of the same
/// runtime goes on while it is made. (On a runtime of one thread, as here,
/// nothing else ran until the update was done.)
#[tokio::test]
async fn an_update_is_integrated_off_the_runtime() {
    let doc = Doc::with_client_id(7);
    let text = doc.get_or_insert_text(COLLAB_TEXT_NAME);
    for _ in 0..60_000 {
        text.insert(&mut doc.transact_mut(), 0, "a");
    }
    let update = encode(doc.transact().encode_state_as_update_v1(&StateVector::default()));
    let session = CollabSession::new(EditorText::from_file(""));

    let ticks = Arc::new(std::sync::atomic::AtomicU64::new(0));
    let ticker = {
        let ticks = ticks.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(1)).await;
                ticks.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            }
        })
    };
    tokio::task::yield_now().await;
    let started = std::time::Instant::now();
    session.apply_doc_updates("c1", 1000, vec![update]).await.unwrap();
    let took = started.elapsed();
    ticker.abort();

    let ticks = ticks.load(std::sync::atomic::Ordering::Relaxed);
    assert!(took >= Duration::from_millis(30), "the update took {took:?}: too little to tell");
    assert!(
        u128::from(ticks) * 10 >= took.as_millis(),
        "{ticks} ticks of 1 ms while an update took {took:?}: the runtime was held"
    );
    assert_eq!(session.inner.lock().await.current_text(), "a".repeat(60_000));
}

/// SE-64: the siblings a scan steps over are limited. 2,000 of them took
/// two seconds here, 8,000 half a minute; now the session is closed to
/// edits when the limit is spent, whichever way the update came.
#[tokio::test]
async fn an_update_that_takes_too_much_work_closes_the_document() {
    let (seed, flood) = sibling_flood(2000);
    for save in [false, true] {
        let session = CollabSession::new(EditorText::from_file(""));
        session.apply_doc_updates("c1", 1000, vec![seed.clone()]).await.unwrap();
        let started = std::time::Instant::now();
        let result = if save {
            session.merge_client_state("c1", 1000, &flood).await
        } else {
            session.apply_doc_updates("c1", 1000, vec![flood.clone()]).await
        };
        let took = started.elapsed();
        assert_eq!(result, Err(DOCUMENT_TOO_COMPLEX.to_string()), "save={save}, took {took:?}");
        assert!(is_document_refusal(DOCUMENT_TOO_COMPLEX));
        assert!(took < Duration::from_secs(15), "save={save}: took {took:?}");
        assert!(session.inner.lock().await.oversized);
        let (snapshot, _rx) = session.connect_and_snapshot("c2", 1001).await.unwrap();
        let more = client_edit(&snapshot, 0, "y");
        assert_eq!(session.apply_doc_updates("c2", 1001, vec![more]).await, Err(DOCUMENT_TOO_LARGE.to_string()));
    }
}

fn write_str(out: &mut Vec<u8>, text: &str) {
    write_var_u64(out, text.len() as u64);
    out.extend_from_slice(text.as_bytes());
}

/// An update of `n` blocks, each from a client of its own, each put in the
/// text itself with no neighbour to name: `content` writes what follows
/// the parent (the key, if there is one, and the content), and `info` is
/// the block's first byte. Nothing in it is large, and nothing in it
/// names another block, so there is nothing for it to wait for.
fn blocks_of_clients_of_their_own(n: u64, info: u8, mut content: impl FnMut(&mut Vec<u8>, u64)) -> Vec<u8> {
    let mut update = Vec::new();
    write_var_u64(&mut update, n);
    for i in 0..n {
        write_var_u64(&mut update, 1); // blocks of the client
        write_var_u64(&mut update, 1000 + i); // client
        write_var_u64(&mut update, 0); // clock
        update.push(info);
        write_var_u64(&mut update, 1); // the parent is a root, named:
        write_str(&mut update, COLLAB_TEXT_NAME);
        content(&mut update, i);
    }
    write_var_u64(&mut update, 0); // delete set
    update
}

/// SE-64 (the round after the first): the entries of one key of the text
/// root. Each insert under a key walked the whole chain of the key back
/// to its first entry, so the work grew with the square of the entries,
/// and nothing of it was counted: 14 bytes an entry.
fn key_flood(n: u64) -> Vec<u8> {
    blocks_of_clients_of_their_own(n, 4 | 0x20, |update, _| {
        write_str(update, "k"); // the key
        write_str(update, "x"); // a string
    })
}

/// And the moves: each walks its whole range, which is as long as the
/// text. The first of the two updates is the text (3,000 blocks of
/// client 5), the second the moves of all of it.
fn move_flood(n: u64, blocks: u64) -> (Vec<u8>, Vec<u8>) {
    let seed = Doc::with_client_id(5);
    let text = seed.get_or_insert_text(COLLAB_TEXT_NAME);
    for _ in 0..blocks {
        text.insert(&mut seed.transact_mut(), 0, "z");
    }
    let seed_update = seed.transact().encode_state_as_update_v1(&StateVector::default());
    let moves = blocks_of_clients_of_their_own(n, 11, |update, _| {
        write_var_u64(update, 0); // flags: a range, priority 0
        write_var_u64(update, 5); // start: client 5 ...
        write_var_u64(update, 0); // ... clock 0
        write_var_u64(update, 5); // end: the last of them
        write_var_u64(update, blocks - 1);
    });
    (seed_update, moves)
}

/// SE-64: the update is refused before its blocks are integrated when a
/// block is not what a text editor makes (a key's entry, a move, a list
/// of values, a shared type of its own), whichever way it came; and the
/// document is closed to edits, as for a root of another name.
#[tokio::test]
async fn an_update_of_blocks_no_text_editor_makes_is_refused() {
    let (seed, moves) = move_flood(2000, 3000);
    let cases: Vec<(&str, String)> = vec![
        ("a key's entries", encode(key_flood(20_000))),
        ("moves", encode(moves)),
        (
            "a list of values",
            encode(blocks_of_clients_of_their_own(5, 8, |update, _| {
                write_var_u64(update, 1); // one value
                update.push(126); // null
            })),
        ),
    ];
    for (case, update) in cases {
        for save in [false, true] {
            let session = CollabSession::new(EditorText::from_file(""));
            session.apply_doc_updates("c1", 1000, vec![encode(seed.clone())]).await.unwrap();
            let started = std::time::Instant::now();
            let result = if save {
                session.merge_client_state("c1", 1000, &update).await
            } else {
                session.apply_doc_updates("c1", 1000, vec![update.clone()]).await
            };
            assert_eq!(result, Err(DOCUMENT_NOT_TEXT.to_string()), "{case}, save={save}");
            assert!(started.elapsed() < Duration::from_secs(5), "{case}, save={save}: {:?}", started.elapsed());
            assert!(session.inner.lock().await.oversized, "{case}, save={save}");
        }
    }
}

/// An update of one text's edits still goes through the check: what a
/// client makes by typing, deleting and pasting, from its whole state.
#[tokio::test]
async fn an_update_of_text_edits_is_not_refused_as_not_text() {
    let session = CollabSession::new(EditorText::from_file("hello world"));
    let (snapshot, _rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
    let doc = Doc::with_client_id(31);
    let text = doc.get_or_insert_text(COLLAB_TEXT_NAME);
    {
        let mut txn = doc.transact_mut();
        let update = base64::engine::general_purpose::STANDARD.decode(&snapshot.update).unwrap();
        txn.apply_update(Update::decode_v1(&update).unwrap()).unwrap();
    }
    {
        let mut txn = doc.transact_mut();
        text.insert(&mut txn, 5, ", dear");
        text.remove_range(&mut txn, 0, 2);
        text.insert_embed(&mut txn, 3, yrs::Any::Number(1.0));
        text.insert_with_attributes(&mut txn, 0, "bold", yrs::types::Attrs::from([("b".into(), true.into())]));
    }
    let whole = encode(doc.transact().encode_state_as_update_v1(&StateVector::default()));
    session.merge_client_state("c1", 1000, &whole).await.unwrap();
    assert!(!session.inner.lock().await.oversized);
}

/// SE-64, for a caller that does not refuse them first: what yrs counts
/// as work covers the walks of a key's entries and of a move's range as
/// well as the scan of siblings, and is spent long before the update is
/// integrated.
#[test]
fn the_work_limit_covers_a_keys_entries_and_a_moves_range() {
    let (seed, moves) = move_flood(1000, 3000);
    for (case, seed, update) in [("key", Vec::new(), key_flood(20_000)), ("move", seed, moves)] {
        let doc = Doc::new();
        doc.get_or_insert_text(COLLAB_TEXT_NAME);
        if !seed.is_empty() {
            doc.transact_mut().apply_update(Update::decode_v1(&seed).unwrap()).unwrap();
        }
        let limit = WorkLimit { max_blocks: 1_000_000, max_scan_steps: 100_000 };
        let started = std::time::Instant::now();
        let ((), cut_short) = yrs::work_limit::with(limit, || {
            let update = Update::decode_v1(&update).unwrap();
            let _ = doc.transact_mut().apply_update(update);
        });
        assert!(cut_short, "{case}: the limit was not spent");
        assert!(started.elapsed() < Duration::from_secs(10), "{case}: {:?}", started.elapsed());
    }
}

/// 46c: the work of splitting blocks (a delete set of one-character
/// ranges in a long block moves the list over for every split) and of
/// clearing the conflicting items is counted with the steps, and spent
/// long before the update is done.
#[test]
fn the_work_limit_covers_the_splits_of_a_delete_set() {
    let seed = Doc::with_client_id(5);
    seed.get_or_insert_text(COLLAB_TEXT_NAME)
        .insert(&mut seed.transact_mut(), 0, &"a".repeat(100_000));
    let ranges: u64 = 40_000;
    let mut update = Vec::new();
    write_var_u64(&mut update, 0); // no blocks
    write_var_u64(&mut update, 1); // a client in the delete set
    write_var_u64(&mut update, 5);
    write_var_u64(&mut update, ranges);
    for i in 0..ranges {
        write_var_u64(&mut update, i * 2); // clock
        write_var_u64(&mut update, 1); // length
    }
    let doc = Doc::new();
    doc.get_or_insert_text(COLLAB_TEXT_NAME);
    let whole = seed.transact().encode_state_as_update_v1(&StateVector::default());
    doc.transact_mut().apply_update(Update::decode_v1(&whole).unwrap()).unwrap();
    let limit = WorkLimit { max_blocks: 1_000_000, max_scan_steps: 20_000 };
    let started = std::time::Instant::now();
    let ((), cut_short) = yrs::work_limit::with(limit, || {
        let update = Update::decode_v1(&update).unwrap();
        let _ = doc.transact_mut().apply_update(update);
    });
    assert!(cut_short, "the limit was not spent");
    assert!(started.elapsed() < Duration::from_secs(5), "{:?}", started.elapsed());
}

/// 46c: a string that is not UTF-8 is an error of the decoder, in v1 and
/// in v2, not a `&str` of invalid bytes; and a range of the delete set
/// whose end is past `u32::MAX` is an error, not a wrapped range (a panic
/// in debug).
#[test]
fn the_decoder_checks_utf8_and_the_end_of_a_range() {
    let mut bad = Vec::new();
    write_var_u64(&mut bad, 2);
    bad.extend_from_slice(&[0xff, 0xfe]);
    assert!(yrs::encoding::read::Read::read_string(&mut yrs::encoding::read::Cursor::new(&bad)).is_err());
    let mut good = Vec::new();
    write_var_u64(&mut good, 2);
    good.extend_from_slice("é".as_bytes());
    assert_eq!(yrs::encoding::read::Read::read_string(&mut yrs::encoding::read::Cursor::new(&good)).unwrap(), "é");

    let mut update = Vec::new();
    write_var_u64(&mut update, 0); // no blocks
    write_var_u64(&mut update, 1); // a client in the delete set
    write_var_u64(&mut update, 5);
    write_var_u64(&mut update, 1); // a range
    write_var_u64(&mut update, u64::from(u32::MAX)); // clock
    write_var_u64(&mut update, 5); // length
    assert!(Update::decode_v1(&update).is_err());
}

/// 46c: a session whose document an update spoiled is taken out of the
/// table, so that the next to open the file gets a session made from the
/// file; one that was already replaced is left.
#[tokio::test]
async fn a_spoiled_session_is_not_kept() {
    let manager = CollabManager::new();
    let spoiled = Arc::new(CollabSession::new(EditorText::from_file("a")));
    let other = Arc::new(CollabSession::new(EditorText::from_file("a")));
    manager.sessions.write().await.insert("f".to_string(), spoiled.clone());
    manager.evict("f", &other).await;
    assert!(manager.existing_session("f").await.is_some(), "another session was taken out");
    manager.evict("f", &spoiled).await;
    assert!(manager.existing_session("f").await.is_none());
    assert!(is_document_spoiled(DOCUMENT_TOO_COMPLEX) && is_document_spoiled(DOCUMENT_NOT_TEXT));
    assert!(!is_document_spoiled(DOCUMENT_TOO_LARGE));
}

/// SE-63: a value nested in arrays and maps is read by recursion, and
/// every level is 2 bytes ([117, 1]): an update of 200 KB was a hundred
/// thousand levels, which is past the stack of any thread (and a stack
/// overflow ends the process, the web server, WebDAV and the file system
/// with it). Past 128 levels the value is refused. (The levels that end
/// the process are tried in copies of the binary, not here.)
#[tokio::test]
async fn a_value_nested_without_end_is_refused_not_recursed() {
    let nested = |depth: usize, array: bool| {
        let mut value = Vec::new();
        for _ in 0..depth {
            if array {
                value.extend_from_slice(&[117, 1]);
            } else {
                value.extend_from_slice(&[118, 1, 1, b'k']);
            }
        }
        value.push(127); // undefined
        value
    };
    for array in [true, false] {
        let decode = |depth: usize| yrs::Any::decode(&mut yrs::encoding::read::Cursor::new(&nested(depth, array)));
        assert!(decode(128).is_ok(), "128 levels is what an editor never reaches, and it is read");
        assert!(decode(129).is_err());
        assert!(decode(2000).is_err());
    }
    // In an update (the hundred thousand levels, which a stack does not
    // survive, are the cases `any_array_deep` and `any_map_deep` of
    // `an_update_claiming_more_than_it_holds_is_refused_not_allocated`,
    // each in a copy of the test binary).
    let bomb = encode(blocks_of_clients_of_their_own(1, 8, |update, _| {
        write_var_u64(update, 1); // one value
        update.extend_from_slice(&nested(129, true));
    }));
    let session = CollabSession::new(EditorText::from_file("hello"));
    let err = session.apply_doc_updates("c1", 1000, vec![bomb.clone()]).await.unwrap_err();
    assert!(err.starts_with("Invalid doc update"), "{err}");
    let err = session.merge_client_state("c1", 1000, &bomb).await.unwrap_err();
    assert!(err.starts_with("Invalid doc update"), "{err}");
}

/// How many blocks `update` holds, as the least limit that decodes it.
fn blocks_in(update: &[u8]) -> u64 {
    let decodes = |max_blocks: u64| {
        let limit = WorkLimit { max_blocks, max_scan_steps: u64::MAX };
        yrs::work_limit::with(limit, || Update::decode_v1(update).is_ok()).0
    };
    let (mut low, mut high) = (0, 100_000_000);
    while low < high {
        let middle = (low + high) / 2;
        if decodes(middle) {
            high = middle;
        } else {
            low = middle + 1;
        }
    }
    low
}

/// SE-64: what the limit on blocks leaves to a long session, measured.
/// A client's whole state (what a save sends) has a block for each
/// separate place it edited: a replace-all (a delete and an insert at each
/// occurrence) in a 1 MB text is 3 blocks an occurrence. The limit holds
/// some 66,000 of those in one session: more than a person edits by hand,
/// and a replace-all of more occurrences than that is saved by the
/// editor's own request (`handleSave` falls back to it when the
/// collaborative save is refused).
#[test]
fn a_long_sessions_whole_state_is_far_under_the_block_limit() {
    let doc = Doc::with_client_id(77);
    let text = doc.get_or_insert_text(COLLAB_TEXT_NAME);
    text.insert(&mut doc.transact_mut(), 0, &"word ".repeat(200_000));
    let edits = 2_000u32;
    for i in (0..edits).rev() {
        let mut txn = doc.transact_mut();
        text.remove_range(&mut txn, i * 50, 4);
        text.insert(&mut txn, i * 50, "WORD");
    }
    let whole = doc.transact().encode_state_as_update_v1(&StateVector::default());
    let rss_kb = || -> u64 {
        let status = std::fs::read_to_string("/proc/self/status").unwrap();
        let line = status.lines().find(|line| line.starts_with("VmRSS:")).unwrap();
        line.split_whitespace().nth(1).unwrap().parse().unwrap()
    };
    let before = rss_kb();
    let held = Update::decode_v1(&whole).unwrap();
    let held_kb = rss_kb().saturating_sub(before);
    let blocks = blocks_in(&whole);
    eprintln!(
        "MEASURED {blocks} blocks, {} bytes encoded, {held_kb} KiB held decoded, for {edits} replaced occurrences",
        whole.len()
    );
    drop(held);
    // 3 blocks an edit (the text before, the deleted run, the new text):
    // 20,000 occurrences made 60,000 blocks and 1.5 MB.
    assert!(
        (u64::from(edits) * 2..=u64::from(edits) * 4).contains(&blocks),
        "{blocks} blocks for {edits} replaced occurrences"
    );
}

/// SE-64: the blocks an update may hold are limited, before they are
/// made. 200,001 of them are 400 KB of garbage blocks.
#[tokio::test]
async fn an_update_with_too_many_blocks_is_refused_unread() {
    let count = MAX_UPDATE_BLOCKS + 1;
    let mut bytes = Vec::new();
    write_var_u64(&mut bytes, 1);
    write_var_u64(&mut bytes, count);
    write_var_u64(&mut bytes, 9); // client
    write_var_u64(&mut bytes, 0); // clock
    for _ in 0..count {
        bytes.extend_from_slice(&[0, 1]); // a gc block of length 1
    }
    write_var_u64(&mut bytes, 0);
    let encoded = encode(bytes);
    let session = CollabSession::new(EditorText::from_file("hello"));
    let (snapshot, _rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
    let err = session.apply_doc_updates("c1", 1000, vec![encoded.clone()]).await.unwrap_err();
    assert!(err.starts_with("Invalid doc update"), "{err}");
    let err = session.merge_client_state("c1", 1000, &encoded).await.unwrap_err();
    assert!(err.starts_with("Invalid doc update"), "{err}");
    // Refused, not closed: an edit goes on.
    session.apply_doc_updates("c1", 1000, vec![client_edit(&snapshot, 5, "!")]).await.unwrap();
    assert_eq!(session.inner.lock().await.current_text(), "hello!");
}

/// SE-64: an update that needs what the document does not have was kept
/// waiting, and each later update merged all that waited again. It is
/// refused, and nothing waits.
#[tokio::test]
async fn an_update_that_needs_missing_content_is_refused_and_not_kept() {
    let mut bytes = Vec::new();
    write_var_u64(&mut bytes, 1);
    write_var_u64(&mut bytes, 1);
    write_var_u64(&mut bytes, 77); // client
    write_var_u64(&mut bytes, 5); // clock
    bytes.push(4 | 0x80); // a string, with an origin
    write_var_u64(&mut bytes, 99); // origin: a client the document has not seen
    write_var_u64(&mut bytes, 3);
    write_var_u64(&mut bytes, 1);
    bytes.push(b'x');
    write_var_u64(&mut bytes, 0);
    let encoded = encode(bytes);
    let session = CollabSession::new(EditorText::from_file("hello"));
    let (snapshot, _rx) = session.connect_and_snapshot("c1", 1000).await.unwrap();
    for save in [false, true] {
        let result = if save {
            session.merge_client_state("c1", 1000, &encoded).await
        } else {
            session.apply_doc_updates("c1", 1000, vec![encoded.clone()]).await
        };
        assert_eq!(result, Err(UPDATE_NEEDS_MISSING_CONTENT.to_string()), "save={save}");
        let inner = session.inner.lock().await;
        assert!(!inner.doc.transact().has_missing_updates(), "save={save}: kept waiting");
        assert!(!inner.oversized);
    }
    session.apply_doc_updates("c1", 1000, vec![client_edit(&snapshot, 5, "!")]).await.unwrap();
    assert_eq!(session.inner.lock().await.current_text(), "hello!");
}

/// SE-64: the cleanup of an idle session waited for the session's lock
/// with the table of all sessions held for writing: while one session
/// was busy, every other file's lookup and join waited too.
#[tokio::test]
async fn a_busy_session_does_not_hold_up_the_table() {
    let manager = Arc::new(CollabManager {
        grace: Duration::from_millis(10),
        ..CollabManager::default()
    });
    let busy = Arc::new(CollabSession::new(EditorText::from_file("busy")));
    let other = Arc::new(CollabSession::new(EditorText::from_file("other")));
    {
        let mut sessions = manager.sessions.write().await;
        sessions.insert("busy".to_string(), busy.clone());
        sessions.insert("other".to_string(), other.clone());
    }
    let held = busy.inner.lock().await;
    manager.schedule_idle_cleanup("busy".to_string(), busy.clone(), 0, Duration::from_millis(10));
    tokio::time::sleep(Duration::from_millis(100)).await;

    let found = tokio::time::timeout(Duration::from_secs(2), manager.existing_session("other")).await;
    assert!(found.is_ok_and(|session| session.is_some()), "another file's lookup was held up");
    assert!(manager.existing_session("busy").await.is_some(), "busy is not idle");

    drop(held);
    tokio::time::timeout(Duration::from_secs(5), async {
        while manager.existing_session("busy").await.is_some() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the idle session goes once it is free");
    assert!(manager.existing_session("other").await.is_some());
}
