use super::*;
use crate::api::test_support::{make_inode, test_state_with_pool};
use crate::common::metadata::ROOT_INODE;

fn as_user(uid: u32) -> crate::api::util::AuthUid {
    crate::api::util::AuthUid(uid)
}

/// PA-149: rotations of one file that arrive together each count. They
/// used to read the same old orientation, so all but one were lost.
#[tokio::test]
async fn rotations_sent_together_all_count() {
    let (state, pool) = test_state_with_pool();
    let mut photo = make_inode(2, ROOT_INODE, "photo.jpg", FileKind::File, 1000);
    photo.file_uuid = "rotate-me".to_string();
    state.metadata.save_inode(Arc::new(photo.clone())).unwrap();
    state.metadata.link_child(ROOT_INODE, &photo.name, photo.id).unwrap();
    let target = state.storage.allocate_write_paths("rotate-me").remove(0);
    std::fs::create_dir_all(target.parent().unwrap()).unwrap();
    let jpeg = pool.join("source.jpg");
    let made = std::process::Command::new("ffmpeg")
        .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=32x16", "-frames:v", "1"])
        .arg(&jpeg)
        .status()
        .unwrap();
    assert!(made.success());
    std::fs::copy(&jpeg, &target).unwrap();

    let rotate = || {
        let state = state.clone();
        async move {
            rotate_image_file(
                as_user(1000),
                Path("rotate-me".to_string()),
                State(state),
                Json(RotateFileRequest { delta_degrees: 90 }),
            )
            .await
            .into_response()
            .status()
        }
    };
    let dated = state.metadata.get_inode(2).unwrap().unwrap().mtime;
    let statuses = tokio::join!(rotate(), rotate(), rotate());
    assert_eq!(statuses, (StatusCode::OK, StatusCode::OK, StatusCode::OK));
    // Three quarter turns: 270 degrees, EXIF orientation 8.
    assert_eq!(crate::common::exif_orientation::read_orientation_numeric(&target), 8);
    // Three writes of the content, and the date as it was.
    let rotated = state.metadata.get_inode(2).unwrap().unwrap();
    assert_eq!((rotated.content_version, rotated.mtime), (3, dated));
    let _ = std::fs::remove_dir_all(&pool);
}
