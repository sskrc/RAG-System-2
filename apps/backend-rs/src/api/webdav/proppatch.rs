//! PROPPATCH: dead properties set and removed, held to the limits of an
//! xattr.

use super::*;

pub(super) async fn handle_proppatch(
    uid: u32,
    headers: &HeaderMap,
    state: Arc<crate::api::ApiState>,
    segments: Vec<String>,
    body: Bytes,
) -> Response {
    let inode = match resolve_existing(&state, &segments, uid) {
        Ok(inode) => inode,
        Err(err) => return err.response(),
    };
    if inode.id == crate::common::metadata::ROOT_INODE {
        return (StatusCode::METHOD_NOT_ALLOWED, "Cannot modify WebDAV root").into_response();
    }
    // Dead properties are inode data (xattrs): changing them is the file's
    // owner's, or a writer's, not something being able to see the resource
    // -- or a directory only visible through its descendants -- allows.
    if !state.files.policy().may_change_xattrs(&inode, uid) {
        return (StatusCode::FORBIDDEN, "Write permission required").into_response();
    }

    let instructions = match parse_proppatch_request(Some(headers), &body) {
        Ok(instructions) => instructions,
        Err(err) => return err.response(),
    };
    if instructions.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            "PROPPATCH request must contain at least one property",
        )
            .into_response();
    }

    let mut staged = (*inode).clone();
    let mut statuses = Vec::new();
    let mut failed = None;

    for instruction in &instructions {
        if failed.is_some() {
            statuses.push(StatusCode::FAILED_DEPENDENCY);
            continue;
        }

        let result = apply_proppatch_instruction(&mut staged, instruction);
        match result {
            Ok(()) => statuses.push(StatusCode::OK),
            Err(status) => {
                failed = Some(status);
                statuses.push(status);
            }
        }
    }

    if failed.is_none() {
        // The dead properties that changed, not the whole row as read before
        // (PA-86), through FileOps (the news and the audit row).
        let update = crate::common::metadata::InodeUpdate::xattrs_between(&inode, &staged);
        let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::WebDav);
        if let Err(error) = state.files.set_xattrs(&ctx, staged.id, update.set_xattrs, update.remove_xattrs) {
            return refused(error);
        }

        if prefer_contains(headers, "return=minimal") {
            return empty_response(StatusCode::NO_CONTENT);
        }
    }

    let mut xml = String::from("<?xml version=\"1.0\" encoding=\"utf-8\"?>\n");
    xml.push_str("<D:multistatus xmlns:D=\"DAV:\">\n");
    xml.push_str("  <D:response>\n");
    xml.push_str(&format!(
        "    <D:href>{}</D:href>\n",
        xml_escape(&href_for_segments(
            &segments,
            inode.kind == FileKind::Directory
        ))
    ));

    for (instruction, status) in instructions.iter().zip(statuses.iter()) {
        let name = match instruction {
            ProppatchInstruction::Set { name, .. } => name,
            ProppatchInstruction::Remove { name } => name,
        };
        xml.push_str("    <D:propstat>\n");
        xml.push_str("      <D:prop>\n");
        append_property_element(&mut xml, name, None, true);
        xml.push_str("      </D:prop>\n");
        xml.push_str(&format!(
            "      <D:status>{}</D:status>\n",
            dav_status_line(*status)
        ));
        xml.push_str("    </D:propstat>\n");
    }

    xml.push_str("  </D:response>\n");
    xml.push_str("</D:multistatus>\n");

    Response::builder()
        .status(StatusCode::from_u16(207).unwrap())
        .header(header::CONTENT_TYPE, "application/xml; charset=utf-8")
        .header("DAV", "1")
        .body(Body::from(xml))
        .unwrap()
}
/// Dead properties are xattrs, held to the limits FUSE's setxattr applies
/// too ([`Inode::xattr_fits`]): every PROPFIND of the parent loads and prints
/// all of them (security-review-2026-10-06.md SR-20).
#[cfg(test)]
pub(super) const DEAD_PROP_MAX_VALUE_BYTES: usize = crate::common::inode::XATTR_VALUE_MAX;

pub(super) fn apply_proppatch_instruction(
    inode: &mut Inode,
    instruction: &ProppatchInstruction,
) -> Result<(), StatusCode> {
    match instruction {
        ProppatchInstruction::Set { name, value_xml } => {
            if !dead_property_name_allowed(name) {
                return Err(StatusCode::CONFLICT);
            }
            let key = dead_prop_xattr_key(name);
            if inode.xattr_fits(&key, value_xml.len()).is_err() {
                return Err(StatusCode::INSUFFICIENT_STORAGE);
            }
            inode.xattrs.insert(key, value_xml.clone().into_bytes());
            Ok(())
        }
        ProppatchInstruction::Remove { name } => {
            if !dead_property_name_allowed(name) {
                return Err(StatusCode::CONFLICT);
            }
            inode.xattrs.remove(&dead_prop_xattr_key(name));
            Ok(())
        }
    }
}
