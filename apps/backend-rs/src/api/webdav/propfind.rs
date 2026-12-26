//! PROPFIND: the entries one or zero levels down, and the multistatus of
//! their live and dead properties.

use super::*;

pub(super) async fn handle_propfind(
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

    let selector = match parse_propfind_request(Some(headers), &body) {
        Ok(selector) => selector,
        Err(err) => return err.response(),
    };
    let depth = match parse_depth_header(headers) {
        // No Depth header means infinity (RFC 4918 9.1), and so does the
        // explicit value: both walked the whole visible tree in one request
        // and built the answer as one string (PA-47). Refused the way the
        // RFC provides for; clients then ask one level at a time.
        Ok(None) | Ok(Some(DavDepth::Infinity)) => return propfind_finite_depth_response(),
        Ok(Some(depth)) => depth,
        Err(err) => return err.response(),
    };
    let prefer_applicable = matches!(depth, DavDepth::One | DavDepth::Infinity);
    let prefer_minimal = prefer_applicable && prefer_contains(headers, "return=minimal");
    let include_root = !prefer_applicable || !prefer_contains(headers, "depth-noroot");

    // A folder's listing is still a visibility check per child and a response
    // per entry: off the async threads.
    let xml = tokio::task::spawn_blocking(move || {
        let mut entries = Vec::new();
        let mut seen = HashSet::new();
        collect_propfind_entries(
            &state,
            uid,
            inode,
            segments,
            depth,
            include_root,
            &mut entries,
            &mut seen,
        );
        let mut xml = String::from("<?xml version=\"1.0\" encoding=\"utf-8\"?>\n");
        xml.push_str("<D:multistatus xmlns:D=\"DAV:\">\n");
        for (entry, entry_segments) in entries {
            append_propfind_response(&mut xml, &entry, &entry_segments, &selector, prefer_minimal);
        }
        xml.push_str("</D:multistatus>\n");
        xml
    })
    .await;
    let xml = match xml {
        Ok(xml) => xml,
        Err(e) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, format!("PROPFIND failed: {e}")).into_response()
        }
    };

    Response::builder()
        .status(StatusCode::from_u16(207).unwrap())
        .header(header::CONTENT_TYPE, "application/xml; charset=utf-8")
        .header("DAV", "1")
        .body(Body::from(xml))
        .unwrap()
}

/// 403 with the `propfind-finite-depth` precondition (RFC 4918 9.1).
fn propfind_finite_depth_response() -> Response {
    Response::builder()
        .status(StatusCode::FORBIDDEN)
        .header(header::CONTENT_TYPE, "application/xml; charset=utf-8")
        .body(Body::from(
            "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<D:error xmlns:D=\"DAV:\"><D:propfind-finite-depth/></D:error>\n",
        ))
        .unwrap()
}
fn collect_propfind_entries(
    state: &Arc<crate::api::ApiState>,
    uid: u32,
    inode: Arc<Inode>,
    segments: Vec<String>,
    depth: DavDepth,
    include_self: bool,
    entries: &mut Vec<(Arc<Inode>, Vec<String>)>,
    seen: &mut HashSet<u64>,
) {
    if !seen.insert(inode.id) {
        return;
    }

    if include_self {
        // A folder seen only through something below it is listed without
        // its properties, as the Web and FUSE show it (SR-53, SR-60): they
        // describe what the caller cannot read (SC-43).
        let shown = if crate::services::access::seen_only_through_descendants(state, &inode, uid) {
            let mut bare = (*inode).clone();
            bare.xattrs.clear();
            Arc::new(bare)
        } else {
            inode.clone()
        };
        entries.push((shown, segments.clone()));
    }
    if depth == DavDepth::Zero || inode.kind != FileKind::Directory {
        return;
    }

    let next_depth = depth.child_depth();
    // An external mount: what its source changed first (段 S13d).
    rag_core::blocking::in_place(|| state.files.reconcile_before_listing(&inode));
    for child in state
        .metadata
        .get_children_metadata(inode.id)
        .unwrap_or_default()
    {
        if !check_visible(state, &child, uid) {
            continue;
        }
        let mut child_segments = segments.clone();
        child_segments.push(child.name.clone());
        collect_propfind_entries(
            state,
            uid,
            child,
            child_segments,
            next_depth,
            true,
            entries,
            seen,
        );
    }
}

pub(super) fn append_propfind_response(
    out: &mut String,
    inode: &Arc<Inode>,
    segments: &[String],
    selector: &PropfindMode,
    prefer_minimal: bool,
) {
    let all_props = available_properties_for_inode(inode.as_ref());
    let available_map: HashMap<DavQName, PropertyValue> = all_props.into_iter().collect();

    out.push_str("  <D:response>\n");
    out.push_str(&format!(
        "    <D:href>{}</D:href>\n",
        xml_escape(&href_for_segments(
            segments,
            inode.kind == FileKind::Directory
        ))
    ));

    match selector {
        PropfindMode::AllProp { include } => {
            let mut props = Vec::new();
            let mut seen = HashSet::new();
            for (name, value) in &available_map {
                if seen.insert(name.clone()) {
                    props.push((name.clone(), Some(value.clone())));
                }
            }
            for include_name in include {
                if seen.contains(include_name) {
                    continue;
                }
                if let Some(value) = available_map.get(include_name) {
                    seen.insert(include_name.clone());
                    props.push((include_name.clone(), Some(value.clone())));
                }
            }
            props.sort_by(|a, b| {
                a.0.namespace
                    .cmp(&b.0.namespace)
                    .then(a.0.local_name.cmp(&b.0.local_name))
            });
            append_propstat(out, StatusCode::OK, &props, false);
        }
        PropfindMode::PropName => {
            let mut props = available_map
                .keys()
                .cloned()
                .map(|name| (name, None))
                .collect::<Vec<_>>();
            props.sort_by(|a, b| {
                a.0.namespace
                    .cmp(&b.0.namespace)
                    .then(a.0.local_name.cmp(&b.0.local_name))
            });
            append_propstat(out, StatusCode::OK, &props, true);
        }
        PropfindMode::Prop { properties } => {
            let mut found = Vec::new();
            let mut missing = Vec::new();
            for name in properties {
                if let Some(value) = available_map.get(name) {
                    found.push((name.clone(), Some(value.clone())));
                } else {
                    missing.push((name.clone(), None));
                }
            }

            if !found.is_empty() {
                append_propstat(out, StatusCode::OK, &found, false);
            }
            if !missing.is_empty() && !prefer_minimal {
                append_propstat(out, StatusCode::NOT_FOUND, &missing, true);
            }
            if prefer_minimal && found.is_empty() {
                append_propstat(out, StatusCode::OK, &[], true);
            }
        }
    }

    out.push_str("  </D:response>\n");
}

fn append_propstat(
    out: &mut String,
    status: StatusCode,
    properties: &[(DavQName, Option<PropertyValue>)],
    propname_only: bool,
) {
    out.push_str("    <D:propstat>\n");
    out.push_str("      <D:prop>\n");
    for (name, value) in properties {
        if propname_only {
            append_property_element(out, name, None, true);
        } else {
            append_property_element(out, name, value.as_ref(), false);
        }
    }
    out.push_str("      </D:prop>\n");
    out.push_str(&format!(
        "      <D:status>{}</D:status>\n",
        dav_status_line(status)
    ));
    out.push_str("    </D:propstat>\n");
}

pub(super) fn append_property_element(
    out: &mut String,
    qname: &DavQName,
    value: Option<&PropertyValue>,
    name_only: bool,
) {
    let (prefix, local_name) = qname_to_xml_name(qname);
    out.push_str("        <");
    if let Some(prefix) = &prefix {
        out.push_str(prefix);
        out.push(':');
    }
    out.push_str(&local_name);

    if let Some(namespace) = qname.namespace.as_deref() {
        let prefix = prefix.clone().unwrap_or_else(|| "ns".to_string());
        out.push(' ');
        out.push_str("xmlns:");
        out.push_str(&prefix);
        out.push_str("=\"");
        out.push_str(&xml_escape(namespace));
        out.push('"');
    }

    match (name_only, value) {
        (true, _) | (_, None) | (_, Some(PropertyValue::Empty)) => {
            out.push_str("/>\n");
        }
        (_, Some(PropertyValue::Text(text))) => {
            out.push('>');
            out.push_str(&xml_escape(text));
            out.push_str("</");
            if let Some(prefix) = &prefix {
                out.push_str(prefix);
                out.push(':');
            }
            out.push_str(&local_name);
            out.push_str(">\n");
        }
        (_, Some(PropertyValue::RawXml(xml))) => {
            if xml.is_empty() {
                out.push_str("/>\n");
            } else {
                out.push('>');
                out.push_str(xml);
                out.push_str("</");
                if let Some(prefix) = &prefix {
                    out.push_str(prefix);
                    out.push(':');
                }
                out.push_str(&local_name);
                out.push_str(">\n");
            }
        }
    }
}

pub(super) fn available_properties_for_inode(inode: &Inode) -> HashMap<DavQName, PropertyValue> {
    let mut props = HashMap::new();
    for (name, value) in live_properties_for_inode(inode) {
        props.insert(name, value);
    }
    for (name, value) in dead_properties_for_inode(inode) {
        props.insert(name, value);
    }
    props
}

fn live_properties_for_inode(inode: &Inode) -> Vec<(DavQName, PropertyValue)> {
    let mut props = Vec::new();
    let display_name = if (inode.parent_id == 0 && inode.name == ".") || inode.name.is_empty() {
        "/".to_string()
    } else {
        inode.name.clone()
    };
    props.push((
        DavQName::dav("displayname"),
        PropertyValue::Text(display_name),
    ));

    if inode.kind == FileKind::Directory {
        props.push((
            DavQName::dav("resourcetype"),
            PropertyValue::RawXml("<D:collection/>".to_string()),
        ));
    } else {
        props.push((DavQName::dav("resourcetype"), PropertyValue::Empty));
        props.push((
            DavQName::dav("getcontentlength"),
            PropertyValue::Text(inode.size.to_string()),
        ));
        props.push((
            DavQName::dav("getcontenttype"),
            PropertyValue::Text(crate::common::media_types::content_type_for_name(
                &inode.name,
            )),
        ));
        props.push((
            DavQName::dav("getlastmodified"),
            PropertyValue::Text(http_date(inode.mtime)),
        ));
        props.push((DavQName::dav("getetag"), PropertyValue::Text(etag(inode))));
    }

    props.push((
        DavQName::dav("creationdate"),
        PropertyValue::Text(iso_date(inode.crtime)),
    ));
    props.push((DavQName::dav("supportedlock"), PropertyValue::Empty));
    props.push((DavQName::dav("lockdiscovery"), PropertyValue::Empty));

    props
}

pub(super) fn dead_properties_for_inode(inode: &Inode) -> Vec<(DavQName, PropertyValue)> {
    let mut props = Vec::new();
    for (key, value) in &inode.xattrs {
        let Some(name) = parse_dead_prop_xattr_key(key) else {
            continue;
        };
        let xml = String::from_utf8(value.clone())
            .unwrap_or_else(|_| String::from_utf8_lossy(value).into_owned());
        // PROPPATCH stores re-serialised, self-contained XML, but these are
        // plain xattrs: anything else can write them (setfattr on the mount).
        // Only a well-formed fragment is emitted as markup; the rest is text,
        // so one bad value cannot break the whole multistatus document.
        let value = if is_well_formed_fragment(&xml) {
            PropertyValue::RawXml(xml)
        } else {
            PropertyValue::Text(xml)
        };
        props.push((name, value));
    }
    props
}

/// A stored value too deep to parse safely (SR-19: FUSE's setxattr lets
/// anyone with Write store one) is printed as text, like a malformed one.
pub(super) fn is_well_formed_fragment(xml: &str) -> bool {
    use crate::common::xml_depth::{nesting_within, MAX_XML_NESTING};
    let wrapped = format!("<fragment>{xml}</fragment>");
    nesting_within(&wrapped, MAX_XML_NESTING)
        && Document::parse(&wrapped).is_ok_and(|doc| !has_reserved_pi(&doc))
}
pub(super) fn href_for_segments(segments: &[String], is_dir: bool) -> String {
    if segments.is_empty() {
        return "/dav/".to_string();
    }
    let encoded = segments
        .iter()
        .map(|segment| crate::common::encoding::percent_encode_component(segment))
        .collect::<Vec<_>>()
        .join("/");
    if is_dir {
        format!("/dav/{}/", encoded)
    } else {
        format!("/dav/{}", encoded)
    }
}
pub(super) fn http_date(time: SystemTime) -> String {
    let dt: DateTime<Utc> = time.into();
    dt.format("%a, %d %b %Y %H:%M:%S GMT").to_string()
}

fn iso_date(time: SystemTime) -> String {
    let dt: DateTime<Utc> = time.into();
    dt.to_rfc3339()
}

pub(super) fn etag(inode: &Inode) -> String {
    let mtime_ms = inode
        .mtime
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    format!("\"{:x}-{:x}-{:x}\"", inode.id, inode.size, mtime_ms)
}
