use super::*;
use std::io::Write;
use zip::write::SimpleFileOptions;

fn write_zip(entries: &[(&str, &[u8])]) -> std::path::PathBuf {
    let path = std::env::temp_dir().join(format!(
        "rag-rom-detect-{}-{}.zip",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let file = std::fs::File::create(&path).unwrap();
    let mut zip = zip::ZipWriter::new(file);
    for (name, bytes) in entries {
        zip.start_file(*name, SimpleFileOptions::default()).unwrap();
        zip.write_all(bytes).unwrap();
    }
    zip.finish().unwrap();
    path
}

#[test]
fn does_not_guess_mame_from_plain_zip_names() {
    let path = write_zip(&[("pacman.6e", &[1, 2, 3])]);
    let detection = detect_rom_from_zip_path(&path).unwrap();
    let _ = std::fs::remove_file(&path);

    assert!(!detection.is_mame_rom, "{}", detection.reason);
    assert_eq!(detection.system.as_deref(), None);
}

#[test]
fn detects_single_standard_rom_inside_zip() {
    let path = write_zip(&[("game.gba", &[1, 2, 3])]);
    let detection = detect_rom_from_zip_path(&path).unwrap();
    let _ = std::fs::remove_file(&path);

    assert!(!detection.is_mame_rom);
    assert_eq!(detection.system.as_deref(), Some("mgba"));
}

/// A ZIP with one ZipCrypto entry next to a plain one.
fn zip_with_encrypted_entry(encrypted_name: &str) -> Vec<u8> {
    use zip::unstable::write::FileOptionsExt;
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    zip.start_file("readme.txt", SimpleFileOptions::default())
        .unwrap();
    zip.write_all(b"plain").unwrap();
    let locked = SimpleFileOptions::default()
        .with_deprecated_encryption(b"secret")
        .unwrap();
    zip.start_file(encrypted_name, locked).unwrap();
    zip.write_all(b"locked content").unwrap();
    zip.finish().unwrap().into_inner()
}

#[test]
fn an_encrypted_entry_is_listed_and_marked() {
    let bytes = zip_with_encrypted_entry("secret.txt");
    let mut listing = crate::common::archive::ArchiveListing::default();
    crate::common::archive::list_zip_entries(std::io::Cursor::new(bytes), &mut listing).unwrap();
    let entries = listing.entries;
    let summary: Vec<(&str, u64, bool)> = entries
        .iter()
        .map(|e| (e.name.as_str(), e.size, e.encrypted))
        .collect();
    assert_eq!(
        summary,
        vec![("readme.txt", 5, false), ("secret.txt", 14, true)]
    );
    // Only the encrypted entry carries the flag on the wire.
    let json = serde_json::to_value(&entries).unwrap();
    assert!(json[0].get("encrypted").is_none());
    assert_eq!(json[1]["encrypted"], true);
}

#[test]
fn extracting_an_encrypted_entry_reports_the_password() {
    // The extract handler maps exactly this error to 422.
    let bytes = zip_with_encrypted_entry("secret.txt");
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
    match archive.by_name("secret.txt") {
        Err(zip::result::ZipError::UnsupportedArchive(reason)) => {
            assert_eq!(reason, zip::result::ZipError::PASSWORD_REQUIRED)
        }
        Err(other) => panic!("unexpected error: {other}"),
        Ok(_) => panic!("an encrypted entry opened without a password"),
    };
}

/// SD-8: the endpoint goes through the heavy-read gate and still answers.
#[tokio::test]
async fn the_endpoint_reads_the_zip_inside_a_heavy_read_slot() {
    let (state, pool) = crate::api::test_support::test_state_with_pool();
    let source = pool.join("upload");
    let zipped = write_zip(&[("game.gba", b"rom")]);
    std::fs::copy(&zipped, &source).unwrap();
    let _ = std::fs::remove_file(&zipped);
    let inode = state
        .files.sources().native()
        .import_file(
            crate::common::metadata::ROOT_INODE,
            "game.zip",
            &source,
            1000,
            1000,
            0o644,
            crate::common::inode::Acl::default())
        .unwrap();
    let access = crate::api::file_access::FileAccess::for_owner(&state, 1000, &inode.file_uuid).unwrap();
    let response = detect_rom_type(access, State(state))
        .await
        .into_response();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), 1 << 20).await.unwrap();
    let detection: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(detection["system"], "mgba");
    let _ = std::fs::remove_dir_all(&pool);
}

#[test]
fn an_encrypted_rom_is_not_offered_to_the_emulator() {
    let path = std::env::temp_dir().join(format!(
        "rag-rom-detect-locked-{}-{}.zip",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    std::fs::write(&path, zip_with_encrypted_entry("game.gba")).unwrap();
    let detection = detect_rom_from_zip_path(&path);
    let _ = std::fs::remove_file(&path);

    let detection = detection.unwrap();
    assert_eq!(detection.system.as_deref(), None, "{}", detection.reason);
}
