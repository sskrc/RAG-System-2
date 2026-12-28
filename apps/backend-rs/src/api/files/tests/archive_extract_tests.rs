use super::*;
use std::io::Write;
use zip::write::SimpleFileOptions;

fn zip_with(entries: &[(&str, &[u8])]) -> std::path::PathBuf {
    let path = std::env::temp_dir().join(format!("rag-extract-{}.zip", uuid::Uuid::new_v4()));
    let mut writer = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
    for (name, data) in entries {
        writer.start_file(*name, SimpleFileOptions::default()).unwrap();
        writer.write_all(data).unwrap();
    }
    writer.finish().unwrap();
    path
}

struct Extracted {
    head: Result<(), String>,
    body: Vec<u8>,
    broken: Option<String>,
}

/// Run the extraction the way the handler does - on its own thread, the
/// reader on this one.
fn extract(path: &std::path::Path, entry: &str, limit: u64) -> Extracted {
    let (head_tx, head_rx) = tokio::sync::oneshot::channel();
    let (outlet, mut chunk_rx) =
        crate::common::heavy_read::outlet(ARCHIVE_STREAM_CHUNKS_IN_FLIGHT, std::time::Duration::from_secs(30));
    let (path, entry) = (path.to_path_buf(), entry.to_string());
    let worker = std::thread::spawn(move || {
        let mut sink = ArchiveEntrySink { head: Some(head_tx), chunks: outlet, limit };
        let result = extract_archive_entry(&path, "a.zip", &entry, &mut sink);
        sink.finish(result);
    });
    let head = head_rx.blocking_recv().unwrap();
    let (mut body, mut broken) = (Vec::new(), None);
    while let Some(chunk) = futures::executor::block_on(futures::StreamExt::next(&mut chunk_rx)) {
        match chunk {
            Ok(bytes) => body.extend_from_slice(&bytes),
            Err(error) => broken = Some(error.to_string()),
        }
    }
    worker.join().unwrap();
    Extracted { head, body, broken }
}

/// security-review-2026-10-07.md SC-2: an entry goes out in chunks, and
/// the refusals that can be known first are statuses.
#[test]
fn an_entry_streams_out_and_what_does_not_fit_is_refused_first() {
    let big: Vec<u8> = (0..300 * 1024).map(|i| (i % 251) as u8).collect();
    let path = zip_with(&[("big.bin", &big), ("small.txt", b"hello")]);

    let whole = extract(&path, "big.bin", 1024 * 1024);
    assert_eq!(whole.head, Ok(()));
    assert!(whole.broken.is_none());
    assert_eq!(whole.body, big);

    let refused = extract(&path, "big.bin", 100 * 1024);
    assert_eq!(refused.head, Err(ARCHIVE_ENTRY_TOO_LARGE.to_string()));
    assert!(refused.body.is_empty());

    let missing = extract(&path, "nope.txt", 1024);
    assert!(missing.head.unwrap_err().starts_with("FILE_NOT_FOUND:"));

    let empty = zip_with(&[("empty.txt", b"")]);
    let nothing = extract(&empty, "empty.txt", 1024);
    assert_eq!(nothing.head, Ok(()));
    assert!(nothing.body.is_empty() && nothing.broken.is_none());
    let _ = std::fs::remove_file(path);
    let _ = std::fs::remove_file(empty);
}

/// An entry larger than it says is cut at the limit, and the stream is
/// broken rather than ended, so the client does not take a short file
/// for the whole one.
#[test]
fn an_entry_larger_than_declared_breaks_the_stream_at_the_limit() {
    let (head_tx, head_rx) = tokio::sync::oneshot::channel();
    let (outlet, mut chunk_rx) = crate::common::heavy_read::outlet(64, std::time::Duration::from_secs(30));
    let limit = 100 * 1024;
    let mut sink = ArchiveEntrySink { head: Some(head_tx), chunks: outlet, limit };
    let data = vec![7u8; 300 * 1024];
    let result = sink.send(std::io::Cursor::new(data), Some(10));
    assert_eq!(result, Err(ARCHIVE_ENTRY_TOO_LARGE.to_string()));
    sink.finish(result);
    assert_eq!(head_rx.blocking_recv().unwrap(), Ok(()));
    let (mut sent, mut broken) = (0usize, false);
    while let Some(chunk) = futures::executor::block_on(futures::StreamExt::next(&mut chunk_rx)) {
        match chunk {
            Ok(bytes) => sent += bytes.len(),
            Err(_) => broken = true,
        }
    }
    assert!(broken);
    assert!(sent as u64 <= limit, "{sent}");
}

/// A client that goes away stops the reading.
#[test]
fn a_client_that_goes_away_stops_the_reader() {
    let (head_tx, head_rx) = tokio::sync::oneshot::channel();
    let (outlet, chunk_rx) = crate::common::heavy_read::outlet(1, std::time::Duration::from_secs(30));
    drop(chunk_rx);
    let mut sink = ArchiveEntrySink { head: Some(head_tx), chunks: outlet, limit: u64::MAX };
    let endless = std::io::repeat(1);
    assert_eq!(sink.send(endless, None), Ok(()));
    assert_eq!(head_rx.blocking_recv().unwrap(), Ok(()));
}

/// SD-6: a client that holds the connection and reads nothing frees the
/// thread (and so the heavy-read slot) after the stall limit, and the
/// body is broken rather than ended.
#[test]
fn a_client_that_reads_nothing_does_not_hold_the_reader_for_ever() {
    let (head_tx, head_rx) = tokio::sync::oneshot::channel();
    let (outlet, mut chunk_rx) = crate::common::heavy_read::outlet(1, std::time::Duration::from_millis(100));
    let mut sink = ArchiveEntrySink { head: Some(head_tx), chunks: outlet, limit: u64::MAX };
    let started = std::time::Instant::now();
    assert_eq!(sink.send(std::io::repeat(1), None), Ok(()));
    assert!(started.elapsed() < std::time::Duration::from_secs(10));
    assert_eq!(head_rx.blocking_recv().unwrap(), Ok(()));
    drop(sink);
    let mut broken = false;
    while let Some(chunk) = futures::executor::block_on(futures::StreamExt::next(&mut chunk_rx)) {
        broken |= chunk.is_err();
    }
    assert!(broken);
}

/// The listing's answer says itself whether it was cut short
/// (feature-gaps-2026-12-28.md 69).
#[tokio::test]
async fn a_listing_says_in_its_body_whether_it_was_cut_short() {
    let (state, pool) = crate::api::test_support::test_state_with_pool();
    let few = zip_with(&[("a.txt", b"a")]);
    let many = std::env::temp_dir().join(format!("rag-extract-{}.zip", uuid::Uuid::new_v4()));
    let mut writer = zip::ZipWriter::new(std::fs::File::create(&many).unwrap());
    for index in 0..10_001 {
        writer.start_file(format!("{index}"), SimpleFileOptions::default()).unwrap();
    }
    writer.finish().unwrap();
    for (name, path, entries, truncated) in [("few.zip", few, 1, false), ("many.zip", many, 10_000, true)] {
        let source = pool.join("upload");
        std::fs::copy(&path, &source).unwrap();
        let _ = std::fs::remove_file(&path);
        let inode = state
            .files.sources().native()
            .import_file(crate::common::metadata::ROOT_INODE, name, &source, 1000, 1000, 0o644, Acl::default())
            .unwrap();
        let access = crate::api::file_access::FileAccess::for_owner(&state, 1000, &inode.file_uuid).unwrap();
        let response = list_archive_contents(access, State(state.clone())).await.into_response();
        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["entries"].as_array().unwrap().len(), entries, "{name}");
        assert_eq!(body["truncated"], truncated, "{name}");
    }
    let _ = std::fs::remove_dir_all(&pool);
}
