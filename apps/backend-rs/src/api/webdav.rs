use super::upload::StagedBody;
use super::util::{check_visible, check_writable, extract_uid};
use crate::common::inode::{Acl, FileKind, Inode};
use axum::{
    body::{Body, Bytes},
    extract::State,
    http::{header, HeaderMap, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Utc};
use roxmltree::{Document, Node};
use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::sync::Arc;
use std::time::SystemTime;
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;

const DAV_NS: &str = "DAV:";
const XML_NS: &str = "http://www.w3.org/XML/1998/namespace";
/// The namespace `xmlns` stands in: Namespaces in XML forbids binding any
/// prefix to it, so an element in it cannot be written.
const XMLNS_NS: &str = "http://www.w3.org/2000/xmlns/";
const DEAD_PROP_XATTR_PREFIX: &str = "user.webdav.prop.";
const DAV_ALLOW: &str = "OPTIONS, PROPFIND, PROPPATCH, GET, HEAD, PUT, MKCOL, DELETE, MOVE, COPY";

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct DavQName {
    namespace: Option<String>,
    local_name: String,
}

impl DavQName {
    fn new(namespace: Option<&str>, local_name: &str) -> Self {
        Self {
            namespace: namespace.map(|value| value.to_string()),
            local_name: local_name.to_string(),
        }
    }

    fn dav(local_name: &str) -> Self {
        Self::new(Some(DAV_NS), local_name)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DavDepth {
    Zero,
    One,
    Infinity,
}

impl DavDepth {
    fn child_depth(self) -> Self {
        match self {
            Self::Zero => Self::Zero,
            Self::One => Self::Zero,
            Self::Infinity => Self::Infinity,
        }
    }
}

#[derive(Debug, Clone)]
enum PropfindMode {
    AllProp { include: Vec<DavQName> },
    PropName,
    Prop { properties: Vec<DavQName> },
}

#[derive(Debug, Clone)]
enum ProppatchInstruction {
    Set { name: DavQName, value_xml: String },
    Remove { name: DavQName },
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum PropertyValue {
    Empty,
    Text(String),
    RawXml(String),
}

#[derive(Debug)]
struct DavError {
    status: StatusCode,
    message: String,
}

impl DavError {
    fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }

    fn internal(message: impl Into<String>) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, message)
    }

    fn response(self) -> Response {
        (self.status, self.message).into_response()
    }
}

fn dav_status_line(status: StatusCode) -> &'static str {
    match status.as_u16() {
        200 => "HTTP/1.1 200 OK",
        204 => "HTTP/1.1 204 No Content",
        207 => "HTTP/1.1 207 Multi-Status",
        400 => "HTTP/1.1 400 Bad Request",
        401 => "HTTP/1.1 401 Unauthorized",
        403 => "HTTP/1.1 403 Forbidden",
        404 => "HTTP/1.1 404 Not Found",
        409 => "HTTP/1.1 409 Conflict",
        412 => "HTTP/1.1 412 Precondition Failed",
        415 => "HTTP/1.1 415 Unsupported Media Type",
        422 => "HTTP/1.1 422 Unprocessable Entity",
        423 => "HTTP/1.1 423 Locked",
        424 => "HTTP/1.1 424 Failed Dependency",
        500 => "HTTP/1.1 500 Internal Server Error",
        501 => "HTTP/1.1 501 Not Implemented",
        _ => "HTTP/1.1 200 OK",
    }
}

/// A character XML 1.0 allows in a document (Char, production 2). The rest of
/// the control characters, U+FFFE and U+FFFF make a conforming parser refuse
/// the whole document (security-review-2026-10-12.md SE-75).
fn is_xml_char(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\r' | '\u{20}'..='\u{D7FF}' | '\u{E000}'..='\u{FFFD}' | '\u{10000}'..='\u{10FFFF}')
}

/// Text and attribute values for the multistatus. A character outside XML's
/// Char is written as U+FFFD: it cannot be written any way, and a name or a
/// stored value with one must not make the listing of its folder unreadable.
fn xml_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for c in value.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c if is_xml_char(c) => out.push(c),
            _ => out.push('\u{FFFD}'),
        }
    }
    out
}

/// Whether a parsed fragment holds a processing instruction whose target is
/// `xml` in any case: the one name XML reserves, and one a conforming parser
/// refuses anywhere but the first bytes of a document. roxmltree takes all
/// but `<?xml ` (SE-75), so a value with one was written into the multistatus
/// as markup.
fn has_reserved_pi(doc: &Document<'_>) -> bool {
    doc.descendants().any(|node| {
        node.pi()
            .is_some_and(|pi| pi.target.eq_ignore_ascii_case("xml"))
    })
}

fn xml_namespace_prefix(namespace: &str) -> String {
    if namespace == DAV_NS {
        return "D".to_string();
    }
    if namespace == XML_NS {
        return "xml".to_string();
    }

    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    namespace.hash(&mut hasher);
    format!("ns{:x}", hasher.finish())
}

fn qname_from_node(node: Node<'_, '_>) -> DavQName {
    let tag_name = node.tag_name();
    DavQName::new(tag_name.namespace(), tag_name.name())
}

fn qname_to_xml_name(qname: &DavQName) -> (Option<String>, String) {
    if let Some(namespace) = qname.namespace.as_deref() {
        (
            Some(xml_namespace_prefix(namespace)),
            qname.local_name.clone(),
        )
    } else {
        (None, qname.local_name.clone())
    }
}

fn serialize_xml_text(value: &str) -> String {
    xml_escape(value)
}

fn serialize_xml_node(node: Node<'_, '_>, out: &mut String) {
    match node.node_type() {
        roxmltree::NodeType::Root => {
            for child in node.children() {
                serialize_xml_node(child, out);
            }
        }
        roxmltree::NodeType::Text => {
            if let Some(text) = node.text() {
                out.push_str(&serialize_xml_text(text));
            }
        }
        roxmltree::NodeType::Comment => {
            out.push_str("<!--");
            if let Some(text) = node.text() {
                out.push_str(text);
            }
            out.push_str("-->");
        }
        roxmltree::NodeType::PI => {
            if let Some(pi) = node.pi() {
                out.push_str("<?");
                out.push_str(pi.target);
                if let Some(value) = pi.value {
                    if !value.is_empty() {
                        out.push(' ');
                        out.push_str(value);
                    }
                }
                out.push_str("?>");
            }
        }
        roxmltree::NodeType::Element => {
            let qname = qname_from_node(node);
            let (prefix, local_name) = qname_to_xml_name(&qname);
            out.push('<');
            if let Some(prefix) = &prefix {
                out.push_str(prefix);
                out.push(':');
            }
            out.push_str(&local_name);

            // One element may not declare the same prefix twice, or the
            // property -- and every PROPFIND listing it -- is malformed XML.
            let mut declared: HashSet<String> = HashSet::new();
            if let Some(namespace) = qname.namespace.as_deref() {
                let element_prefix = prefix.clone().unwrap_or_else(|| "ns".to_string());
                out.push(' ');
                out.push_str("xmlns:");
                out.push_str(&element_prefix);
                out.push_str("=\"");
                out.push_str(&xml_escape(namespace));
                out.push('"');
                declared.insert(element_prefix);
            }

            for attr in node.attributes() {
                let attr_name = attr.name();
                if attr_name.starts_with("xmlns") {
                    continue;
                }
                out.push(' ');
                if let Some(namespace) = attr.namespace() {
                    let attr_prefix = xml_namespace_prefix(namespace);
                    if namespace != XML_NS && declared.insert(attr_prefix.clone()) {
                        out.push_str("xmlns:");
                        out.push_str(&attr_prefix);
                        out.push_str("=\"");
                        out.push_str(&xml_escape(namespace));
                        out.push_str("\" ");
                    }
                    if namespace == XML_NS {
                        out.push_str("xml:");
                        out.push_str(attr_name);
                    } else {
                        out.push_str(&attr_prefix);
                        out.push(':');
                        out.push_str(attr_name);
                    }
                } else {
                    out.push_str(attr_name);
                }
                out.push_str("=\"");
                out.push_str(&xml_escape(attr.value()));
                out.push('"');
            }

            let mut had_child = false;
            for child in node.children() {
                if !had_child {
                    // Close the start tag before the first child.
                    out.push('>');
                }
                had_child = true;
                serialize_xml_node(child, out);
            }

            if had_child {
                out.push_str("</");
                if let Some(prefix) = &prefix {
                    out.push_str(prefix);
                    out.push(':');
                }
                out.push_str(&local_name);
                out.push('>');
            } else {
                out.push_str("/>");
            }
        }
    }
}

fn serialize_xml_fragment(node: Node<'_, '_>) -> String {
    let mut out = String::new();
    for child in node.children() {
        serialize_xml_node(child, &mut out);
    }
    out
}

fn request_charset(headers: Option<&HeaderMap>) -> Option<String> {
    let content_type = headers?
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())?;
    for part in content_type.split(';').skip(1) {
        let part = part.trim();
        let Some(value) = part.strip_prefix("charset=") else {
            continue;
        };
        return Some(value.trim_matches('"').to_ascii_lowercase());
    }
    None
}

fn decode_utf16_body(body: &[u8], big_endian: bool) -> Result<String, DavError> {
    if !body.len().is_multiple_of(2) {
        return Err(DavError::new(
            StatusCode::BAD_REQUEST,
            "Request body is not valid UTF-16 XML",
        ));
    }

    let units = body
        .as_chunks::<2>().0.iter()
        .map(|chunk| {
            if big_endian {
                u16::from_be_bytes([chunk[0], chunk[1]])
            } else {
                u16::from_le_bytes([chunk[0], chunk[1]])
            }
        })
        .collect::<Vec<_>>();
    String::from_utf16(&units).map_err(|_| {
        DavError::new(
            StatusCode::BAD_REQUEST,
            "Request body is not valid UTF-16 XML",
        )
    })
}

fn body_to_xml_string(
    headers: Option<&HeaderMap>,
    body: &Bytes,
) -> Result<Option<String>, DavError> {
    if body.is_empty() {
        return Ok(None);
    }
    let xml = if body.starts_with(&[0xEF, 0xBB, 0xBF]) {
        std::str::from_utf8(&body[3..])
            .map_err(|_| DavError::new(StatusCode::BAD_REQUEST, "Request body must be valid XML"))?
            .to_string()
    } else if body.starts_with(&[0xFE, 0xFF]) {
        decode_utf16_body(&body[2..], true)?
    } else if body.starts_with(&[0xFF, 0xFE]) {
        decode_utf16_body(&body[2..], false)?
    } else {
        match request_charset(headers).as_deref() {
            Some("utf-16le") => decode_utf16_body(body, false)?,
            Some("utf-16be") => decode_utf16_body(body, true)?,
            Some("utf-16") => {
                return Err(DavError::new(
                    StatusCode::BAD_REQUEST,
                    "UTF-16 XML bodies must include a BOM or explicit endianness",
                ))
            }
            Some(other) if other != "utf-8" => {
                return Err(DavError::new(
                    StatusCode::BAD_REQUEST,
                    format!("Unsupported XML charset: {}", other),
                ))
            }
            _ => std::str::from_utf8(body)
                .map_err(|_| {
                    DavError::new(StatusCode::BAD_REQUEST, "Request body must be UTF-8 XML")
                })?
                .to_string(),
        }
    };
    if xml.trim().is_empty() {
        return Ok(None);
    }
    Ok(Some(xml.to_string()))
}

fn parse_depth_header(headers: &HeaderMap) -> Result<Option<DavDepth>, DavError> {
    let Some(raw) = headers.get("depth").and_then(|v| v.to_str().ok()) else {
        return Ok(None);
    };
    let depth = match raw.trim() {
        "0" => DavDepth::Zero,
        "1" => DavDepth::One,
        value if value.eq_ignore_ascii_case("infinity") => DavDepth::Infinity,
        _ => {
            return Err(DavError::new(
                StatusCode::BAD_REQUEST,
                "Invalid Depth header value",
            ))
        }
    };
    Ok(Some(depth))
}

fn prefer_contains(headers: &HeaderMap, token: &str) -> bool {
    headers
        .get("prefer")
        .and_then(|v| v.to_str().ok())
        .map(|value| {
            value
                .split(',')
                .map(|part| part.trim())
                .any(|part| part.eq_ignore_ascii_case(token))
        })
        .unwrap_or(false)
}

/// A request body's XML, refused with 400 when it nests deeper than
/// [`crate::common::xml_depth::MAX_XML_NESTING`]: the parser recurses once
/// per level, and a deep enough body overflowed the stack and aborted the
/// process (security-review-2026-10-06.md SR-19).
fn parse_body_xml(xml: &str) -> Result<Document<'_>, DavError> {
    use crate::common::xml_depth::{nesting_within, MAX_XML_NESTING};
    if !nesting_within(xml, MAX_XML_NESTING) {
        return Err(DavError::new(
            StatusCode::BAD_REQUEST,
            format!("XML nests deeper than {MAX_XML_NESTING} levels"),
        ));
    }
    Document::parse(xml)
        .map_err(|e| DavError::new(StatusCode::BAD_REQUEST, format!("Invalid XML: {}", e)))
}

fn parse_propfind_request(
    headers: Option<&HeaderMap>,
    body: &Bytes,
) -> Result<PropfindMode, DavError> {
    let Some(xml) = body_to_xml_string(headers, body)? else {
        return Ok(PropfindMode::AllProp { include: vec![] });
    };

    let doc = parse_body_xml(&xml)?;

    let root = doc.root_element();
    if root.tag_name().name() != "propfind" || root.tag_name().namespace() != Some(DAV_NS) {
        return Err(DavError::new(
            StatusCode::BAD_REQUEST,
            "PROPFIND body must contain DAV:propfind",
        ));
    }

    let mut mode: Option<PropfindMode> = None;
    for child in root.children().filter(|node| node.is_element()) {
        if child.tag_name().namespace() != Some(DAV_NS) {
            return Err(DavError::new(
                StatusCode::BAD_REQUEST,
                "PROPFIND body must use DAV elements",
            ));
        }
        if mode.is_some() {
            return Err(DavError::new(
                StatusCode::BAD_REQUEST,
                "PROPFIND body must contain exactly one selector",
            ));
        }
        mode = Some(match child.tag_name().name() {
            "allprop" => PropfindMode::AllProp {
                include: child
                    .children()
                    .filter(|node| node.is_element() && node.tag_name().name() == "include")
                    .flat_map(|include| {
                        include
                            .children()
                            .filter(|node| node.is_element())
                            .map(qname_from_node)
                            .collect::<Vec<_>>()
                    })
                    .collect(),
            },
            "propname" => PropfindMode::PropName,
            "prop" => PropfindMode::Prop {
                properties: child
                    .children()
                    .filter(|node| node.is_element())
                    .map(qname_from_node)
                    .collect(),
            },
            _ => {
                return Err(DavError::new(
                    StatusCode::BAD_REQUEST,
                    "Unsupported PROPFIND selector",
                ))
            }
        });
    }

    Ok(mode.unwrap_or(PropfindMode::AllProp { include: vec![] }))
}

fn parse_proppatch_request(
    headers: Option<&HeaderMap>,
    body: &Bytes,
) -> Result<Vec<ProppatchInstruction>, DavError> {
    let Some(xml) = body_to_xml_string(headers, body)? else {
        return Err(DavError::new(
            StatusCode::BAD_REQUEST,
            "PROPPATCH requires an XML body",
        ));
    };

    let doc = parse_body_xml(&xml)?;
    if has_reserved_pi(&doc) {
        return Err(DavError::new(
            StatusCode::BAD_REQUEST,
            "A property value cannot hold an xml processing instruction",
        ));
    }

    let root = doc.root_element();
    if root.tag_name().name() != "propertyupdate" || root.tag_name().namespace() != Some(DAV_NS) {
        return Err(DavError::new(
            StatusCode::BAD_REQUEST,
            "PROPPATCH body must contain DAV:propertyupdate",
        ));
    }

    let mut instructions = Vec::new();
    for step in root.children().filter(|node| node.is_element()) {
        if step.tag_name().namespace() != Some(DAV_NS) {
            return Err(DavError::new(
                StatusCode::BAD_REQUEST,
                "PROPPATCH body must use DAV elements",
            ));
        }
        let action = match step.tag_name().name() {
            "set" => true,
            "remove" => false,
            _ => {
                return Err(DavError::new(
                    StatusCode::BAD_REQUEST,
                    "PROPPATCH only supports DAV:set and DAV:remove",
                ))
            }
        };

        let prop = step
            .children()
            .find(|node| {
                node.is_element()
                    && node.tag_name().name() == "prop"
                    && node.tag_name().namespace() == Some(DAV_NS)
            })
            .ok_or_else(|| {
                DavError::new(
                    StatusCode::BAD_REQUEST,
                    "PROPPATCH instructions must include DAV:prop",
                )
            })?;

        for property in prop.children().filter(|node| node.is_element()) {
            let qname = qname_from_node(property);
            if action {
                instructions.push(ProppatchInstruction::Set {
                    name: qname,
                    value_xml: serialize_xml_fragment(property),
                });
            } else {
                instructions.push(ProppatchInstruction::Remove { name: qname });
            }
        }
    }

    Ok(instructions)
}

fn dead_prop_xattr_key(name: &DavQName) -> String {
    let namespace = name.namespace.as_deref().unwrap_or("");
    format!(
        "{}{}|{}",
        DEAD_PROP_XATTR_PREFIX,
        percent_encode(namespace),
        percent_encode(&name.local_name)
    )
}

/// Whether `c` may start an XML name (XML 1.0, 5th ed., `NameStartChar`),
/// the colon aside.
fn is_name_start_char(c: char) -> bool {
    matches!(c,
        'A'..='Z' | '_' | 'a'..='z'
        | '\u{C0}'..='\u{D6}' | '\u{D8}'..='\u{F6}' | '\u{F8}'..='\u{2FF}'
        | '\u{370}'..='\u{37D}' | '\u{37F}'..='\u{1FFF}' | '\u{200C}'..='\u{200D}'
        | '\u{2070}'..='\u{218F}' | '\u{2C00}'..='\u{2FEF}' | '\u{3001}'..='\u{D7FF}'
        | '\u{F900}'..='\u{FDCF}' | '\u{FDF0}'..='\u{FFFD}' | '\u{10000}'..='\u{EFFFF}')
}

/// Whether `name` is an XML name without a colon (an NCName): what may stand
/// as a property's element name in a multistatus.
fn is_ncname(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(is_name_start_char)
        && chars.all(|c| {
            is_name_start_char(c)
                || matches!(c, '-' | '.' | '0'..='9' | '\u{B7}' | '\u{300}'..='\u{36F}' | '\u{203F}'..='\u{2040}')
        })
}

/// Whether a property of this name may be stored as a dead property: one a
/// user sets, by PROPPATCH or through an xattr (FUSE, SMB). `DAV:` is the
/// server's own (`getetag`, `resourcetype`, ... are live; only `displayname`
/// may be set), and a dead property overrides a live one of its name in a
/// PROPFIND. The `xml` and `xmlns` namespaces are reserved: an element in
/// `xmlns` cannot be written without breaking the document for a client that
/// checks namespaces (security-review-2026-10-10.md SD-57). One table for
/// both doors, so they cannot drift.
fn dead_property_name_allowed(name: &DavQName) -> bool {
    match name.namespace.as_deref() {
        Some(DAV_NS) => name.local_name == "displayname",
        Some(XML_NS) | Some(XMLNS_NS) => false,
        _ => true,
    }
}

/// The property an xattr holds, when its name is one: the local part has to
/// be an NCName. It is written into the multistatus as an element name, and
/// FUSE and SMB let a user set `user.webdav.prop.<ns>|<anything>`; written
/// as it came, markup went into other users' PROPFIND answers
/// (security-review-2026-10-07.md SC-42). Anything else is not listed, and
/// neither is a name PROPPATCH would refuse (SD-57), which one set before
/// then is not shown either.
fn parse_dead_prop_xattr_key(key: &str) -> Option<DavQName> {
    let raw = key.strip_prefix(DEAD_PROP_XATTR_PREFIX)?;
    let (namespace, local_name) = raw.split_once('|')?;
    let namespace = percent_decode(namespace).ok()?;
    let local_name = percent_decode(local_name).ok()?;
    // The namespace is written into an `xmlns` attribute; one with a
    // character XML cannot hold is not listed (SE-75).
    if !is_ncname(&local_name) || !namespace.chars().all(is_xml_char) {
        return None;
    }
    let namespace = if namespace.is_empty() {
        None
    } else {
        Some(namespace)
    };
    let name = DavQName {
        namespace,
        local_name,
    };
    dead_property_name_allowed(&name).then_some(name)
}

/// Whether an xattr may be set under `name` from outside WebDAV (FUSE, SMB):
/// a name under the dead-property prefix has to be one PROPFIND can list
/// (SC-42) and one PROPPATCH would store (SD-57).
pub(crate) fn xattr_name_allowed(name: &str) -> bool {
    !name.starts_with(DEAD_PROP_XATTR_PREFIX) || parse_dead_prop_xattr_key(name).is_some()
}

fn percent_encode(input: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::new();
    for &byte in input.as_bytes() {
        let keep = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~');
        if keep {
            out.push(byte as char);
        } else {
            out.push('%');
            out.push(HEX[(byte >> 4) as usize] as char);
            out.push(HEX[(byte & 0x0f) as usize] as char);
        }
    }
    out
}

/// Bodies other than PUT's are XML (PROPFIND, PROPPATCH, LOCK): read whole,
/// up to this much.
pub(crate) const XML_BODY_LIMIT: usize = 1024 * 1024;

pub async fn handle(
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    body: Body,
) -> Response {
    let segments = match dav_segments_from_uri(uri.path()) {
        Ok(segments) => segments,
        Err(err) => return err.response(),
    };

    // PUT streams its body to disk; the rest are small XML documents. The
    // router lifts its body limit for WebDAV, so this is where the limit
    // is: holding a PUT whole in memory capped files at 1 GiB and cost
    // more than twice their size (PA-46).
    if method.as_str() == "PUT" {
        return handle_put(&headers, state, segments, body).await;
    }
    let body = match axum::body::to_bytes(body, XML_BODY_LIMIT).await {
        Ok(body) => body,
        Err(_) => {
            return (StatusCode::PAYLOAD_TOO_LARGE, "Request body is too large").into_response()
        }
    };

    match method.as_str() {
        "OPTIONS" => options_response(),
        "PROPFIND" => handle_propfind(&headers, state, segments, body).await,
        "GET" => handle_get(&headers, state, segments, false).await,
        "HEAD" => handle_get(&headers, state, segments, true).await,
        "MKCOL" => handle_mkcol(&headers, state, segments, body).await,
        "PROPPATCH" => handle_proppatch(&headers, state, segments, body).await,
        "DELETE" => handle_delete(&headers, state, segments).await,
        "MOVE" => handle_copy_move(&headers, state, segments, true).await,
        "COPY" => handle_copy_move(&headers, state, segments, false).await,
        _ => method_not_allowed_response(),
    }
}

pub(crate) fn options_response() -> Response {
    Response::builder()
        .status(StatusCode::NO_CONTENT)
        .header(header::ALLOW, DAV_ALLOW)
        .header("DAV", "1")
        .header("MS-Author-Via", "DAV")
        .header(header::CONTENT_LENGTH, "0")
        .body(Body::empty())
        .unwrap()
}

fn method_not_allowed_response() -> Response {
    Response::builder()
        .status(StatusCode::METHOD_NOT_ALLOWED)
        .header(header::ALLOW, DAV_ALLOW)
        .body(Body::empty())
        .unwrap()
}

fn empty_response(status: StatusCode) -> Response {
    Response::builder()
        .status(status)
        .header(header::CONTENT_LENGTH, "0")
        .body(Body::empty())
        .unwrap()
}

fn dav_segments_from_uri(path: &str) -> Result<Vec<String>, DavError> {
    let Some(rest) = path.strip_prefix("/dav") else {
        return Err(DavError::new(
            StatusCode::NOT_FOUND,
            "WebDAV path not found",
        ));
    };
    normalize_dav_path(rest)
}

fn normalize_dav_path(path: &str) -> Result<Vec<String>, DavError> {
    let trimmed = path.trim_start_matches('/');
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }

    let mut segments = Vec::new();
    for raw_segment in trimmed.split('/') {
        if raw_segment.is_empty() {
            continue;
        }
        let segment = percent_decode(raw_segment)?;
        if segment == "." || segment == ".." || segment.contains('/') || segment.contains('\0') {
            return Err(DavError::new(
                StatusCode::BAD_REQUEST,
                "Invalid WebDAV path segment",
            ));
        }
        segments.push(segment);
    }
    Ok(segments)
}

fn percent_decode(input: &str) -> Result<String, DavError> {
    fn hex_value(byte: u8) -> Option<u8> {
        match byte {
            b'0'..=b'9' => Some(byte - b'0'),
            b'a'..=b'f' => Some(byte - b'a' + 10),
            b'A'..=b'F' => Some(byte - b'A' + 10),
            _ => None,
        }
    }

    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err(DavError::new(
                    StatusCode::BAD_REQUEST,
                    "Invalid percent encoding",
                ));
            }
            let hi = hex_value(bytes[i + 1]).ok_or_else(|| {
                DavError::new(StatusCode::BAD_REQUEST, "Invalid percent encoding")
            })?;
            let lo = hex_value(bytes[i + 2]).ok_or_else(|| {
                DavError::new(StatusCode::BAD_REQUEST, "Invalid percent encoding")
            })?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }

    String::from_utf8(out)
        .map_err(|_| DavError::new(StatusCode::BAD_REQUEST, "Path is not valid UTF-8"))
}

fn resolve_existing(
    state: &Arc<super::ApiState>,
    segments: &[String],
    uid: u32,
) -> Result<Arc<Inode>, DavError> {
    let mut current = state
        .metadata
        .get_inode(crate::common::metadata::ROOT_INODE)
        .map_err(|e| DavError::internal(e.to_string()))?
        .ok_or_else(|| DavError::new(StatusCode::NOT_FOUND, "Root directory not found"))?;

    if !check_visible(state, &current, uid) {
        return Err(DavError::new(StatusCode::NOT_FOUND, "Path not found"));
    }

    for segment in segments {
        if current.kind != FileKind::Directory {
            return Err(DavError::new(StatusCode::NOT_FOUND, "Path not found"));
        }
        let child_ino = state
            .metadata
            .lookup(current.id, segment)
            .map_err(|e| DavError::internal(e.to_string()))?
            .ok_or_else(|| DavError::new(StatusCode::NOT_FOUND, "Path not found"))?;
        current = state
            .metadata
            .get_inode(child_ino)
            .map_err(|e| DavError::internal(e.to_string()))?
            .ok_or_else(|| DavError::new(StatusCode::NOT_FOUND, "Path not found"))?;
        if !check_visible(state, &current, uid) {
            return Err(DavError::new(StatusCode::NOT_FOUND, "Path not found"));
        }
    }

    Ok(current)
}

/// The entry a request names, with the directory the name is in: an inode
/// with hard links has a name in each of several directories, and
/// `parent_id` / `name` hold only the first. A DELETE or MOVE of another
/// name checked and removed that first name instead (another user's,
/// perhaps), not the one asked for (security-review-2026-10-06.md SR-59).
/// `segments` is not empty (the root has no parent).
fn resolve_with_parent(
    state: &Arc<super::ApiState>,
    segments: &[String],
    uid: u32,
) -> Result<(Arc<Inode>, Arc<Inode>), DavError> {
    let Some((name, parent_segments)) = segments.split_last() else {
        return Err(DavError::new(StatusCode::METHOD_NOT_ALLOWED, "Cannot modify WebDAV root"));
    };
    let parent = resolve_existing(state, parent_segments, uid)?;
    if parent.kind != FileKind::Directory {
        return Err(DavError::new(StatusCode::NOT_FOUND, "Path not found"));
    }
    let not_found = || DavError::new(StatusCode::NOT_FOUND, "Path not found");
    let ino = state
        .metadata
        .lookup(parent.id, name)
        .map_err(|e| DavError::internal(e.to_string()))?
        .ok_or_else(not_found)?;
    let target = state
        .metadata
        .get_inode(ino)
        .map_err(|e| DavError::internal(e.to_string()))?
        .ok_or_else(not_found)?;
    if !check_visible(state, &target, uid) {
        return Err(not_found());
    }
    Ok((parent, target))
}

fn resolve_parent(
    state: &Arc<super::ApiState>,
    segments: &[String],
    uid: u32,
) -> Result<(Arc<Inode>, String), DavError> {
    let Some(name) = segments.last().cloned() else {
        return Err(DavError::new(
            StatusCode::METHOD_NOT_ALLOWED,
            "Cannot modify WebDAV root",
        ));
    };
    // Only the names WebDAV creates come through here (PUT of a new file,
    // MKCOL, the COPY / MOVE destination), and they follow the rule every
    // other entrance does (names.rs). `normalize_dav_path` alone let in
    // backslashes, control characters and names FUSE cannot list (PA-48).
    crate::common::names::validate_component_name(&name)
        .map_err(|message| DavError::new(StatusCode::BAD_REQUEST, message))?;
    let parent = resolve_existing(state, &segments[..segments.len() - 1], uid)?;
    if parent.kind != FileKind::Directory {
        return Err(DavError::new(
            StatusCode::CONFLICT,
            "Parent is not a directory",
        ));
    }
    Ok((parent, name))
}

async fn handle_propfind(
    headers: &HeaderMap,
    state: Arc<super::ApiState>,
    segments: Vec<String>,
    body: Bytes,
) -> Response {
    let uid = extract_uid(headers);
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

async fn handle_proppatch(
    headers: &HeaderMap,
    state: Arc<super::ApiState>,
    segments: Vec<String>,
    body: Bytes,
) -> Response {
    let uid = extract_uid(headers);
    let inode = match resolve_existing(&state, &segments, uid) {
        Ok(inode) => inode,
        Err(err) => return err.response(),
    };
    if inode.id == crate::common::metadata::ROOT_INODE {
        return (StatusCode::METHOD_NOT_ALLOWED, "Cannot modify WebDAV root").into_response();
    }
    // Dead properties are inode data (xattrs): changing them is a write, not
    // something being able to see the resource -- or a directory only visible
    // through its descendants -- allows.
    if !check_writable(&state, &inode, uid) {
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
        let (ino, parent_ino) = (staged.id, staged.parent_id);
        // The dead properties that changed, not the whole row as read before
        // (PA-86).
        let mut update = crate::common::metadata::InodeUpdate::xattrs_between(&inode, &staged);
        update.ctime = Some(SystemTime::now());
        if let Err(e) = state.metadata.update_inode(ino, &update) {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to save PROPPATCH changes: {}", e),
            )
                .into_response();
        }
        // Dead properties changed: announce like any other inode write.
        let _ = state
            .event_tx
            .send(crate::common::event::FsEvent::AttributesChanged { ino, parent_ino });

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

fn collect_propfind_entries(
    state: &Arc<super::ApiState>,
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
        let shown = if super::util::seen_only_through_descendants(state, &inode, uid) {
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

fn append_propfind_response(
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

fn append_property_element(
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

fn available_properties_for_inode(inode: &Inode) -> HashMap<DavQName, PropertyValue> {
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

fn dead_properties_for_inode(inode: &Inode) -> Vec<(DavQName, PropertyValue)> {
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
fn is_well_formed_fragment(xml: &str) -> bool {
    use crate::common::xml_depth::{nesting_within, MAX_XML_NESTING};
    let wrapped = format!("<fragment>{xml}</fragment>");
    nesting_within(&wrapped, MAX_XML_NESTING)
        && Document::parse(&wrapped).is_ok_and(|doc| !has_reserved_pi(&doc))
}

/// Dead properties are xattrs, held to the limits FUSE's setxattr applies
/// too ([`Inode::xattr_fits`]): every PROPFIND of the parent loads and prints
/// all of them (security-review-2026-10-06.md SR-20).
#[cfg(test)]
const DEAD_PROP_MAX_VALUE_BYTES: usize = crate::common::inode::XATTR_VALUE_MAX;

fn apply_proppatch_instruction(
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

async fn handle_get(
    headers: &HeaderMap,
    state: Arc<super::ApiState>,
    segments: Vec<String>,
    head_only: bool,
) -> Response {
    let uid = extract_uid(headers);
    let inode = match resolve_existing(&state, &segments, uid) {
        Ok(inode) => inode,
        Err(err) => return err.response(),
    };

    if inode.kind != FileKind::File {
        if head_only && inode.kind == FileKind::Directory {
            return common_file_builder(&inode, StatusCode::OK, "httpd/unix-directory")
                .header(header::CONTENT_LENGTH, "0")
                .body(Body::empty())
                .unwrap();
        }
        return (
            StatusCode::METHOD_NOT_ALLOWED,
            "GET is only available for files",
        )
            .into_response();
    }

    let Some(source) = source_file(&state, &inode) else {
        return (StatusCode::NOT_FOUND, "File content not found").into_response();
    };
    let read_path = source.path().to_path_buf();
    let file_size = match tokio::fs::metadata(&read_path).await {
        Ok(meta) => meta.len(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    // Scripts as text, as on every route of the app's origin (PA-193).
    let content_type = crate::api::files::served_content_type(
        &crate::common::media_types::content_type_for_name(&inode.name),
    );

    let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
    match crate::common::http::parse_byte_range(range, file_size) {
        crate::common::http::ByteRange::Partial { start, end } => {
            let content_length = end - start + 1;
            if head_only {
                return common_file_builder(&inode, StatusCode::PARTIAL_CONTENT, &content_type)
                    .header(
                        header::CONTENT_RANGE,
                        format!("bytes {}-{}/{}", start, end, file_size),
                    )
                    .header(header::CONTENT_LENGTH, content_length.to_string())
                    .body(Body::empty())
                    .unwrap();
            }

            let mut file = match File::open(&read_path).await {
                Ok(file) => file,
                Err(e) => {
                    return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response()
                }
            };
            if let Err(e) = file.seek(std::io::SeekFrom::Start(start)).await {
                return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response();
            }
            let stream = ReaderStream::new(file.take(content_length));
            common_file_builder(&inode, StatusCode::PARTIAL_CONTENT, &content_type)
                .header(
                    header::CONTENT_RANGE,
                    format!("bytes {}-{}/{}", start, end, file_size),
                )
                .header(header::CONTENT_LENGTH, content_length.to_string())
                .body(Body::from_stream(stream))
                .unwrap()
        }
        crate::common::http::ByteRange::Full => {
            if head_only {
                return common_file_builder(&inode, StatusCode::OK, &content_type)
                    .header(header::CONTENT_LENGTH, file_size.to_string())
                    .body(Body::empty())
                    .unwrap();
            }

            match File::open(&read_path).await {
                Ok(file) => common_file_builder(&inode, StatusCode::OK, &content_type)
                    .header(header::CONTENT_LENGTH, file_size.to_string())
                    .body(Body::from_stream(ReaderStream::new(file)))
                    .unwrap(),
                Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
            }
        }
        crate::common::http::ByteRange::NotSatisfiable => Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{}", file_size))
            .body(Body::empty())
            .unwrap(),
    }
}

async fn handle_put(
    headers: &HeaderMap,
    state: Arc<super::ApiState>,
    segments: Vec<String>,
    body: Body,
) -> Response {
    if headers.contains_key(header::CONTENT_RANGE) {
        return (
            StatusCode::NOT_IMPLEMENTED,
            "Partial PUT with Content-Range is not supported",
        )
            .into_response();
    }

    let uid = extract_uid(headers);
    match resolve_existing(&state, &segments, uid) {
        Ok(existing) => {
            if existing.kind != FileKind::File {
                return (StatusCode::CONFLICT, "PUT target is not a file").into_response();
            }
            if !check_writable(&state, &existing, uid) {
                return (StatusCode::FORBIDDEN, "Write access denied").into_response();
            }
            // Checked before the body is read, like every refusal above.
            let staged = match StagedBody::receive(body, None).await {
                Ok(staged) => staged,
                Err(response) => return response,
            };
            // Copied into the blob's mirrors in place (the uuid stays, so
            // shares and links keep working), off the async threads.
            let metadata = state.metadata.clone();
            let ino = existing.id;
            let payload = staged.payload.clone();
            let replaced = tokio::task::spawn_blocking(move || {
                metadata
                    .replace_file_contents_from_file(ino, &payload)
                    .map_err(|e| e.to_string())
            })
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
            staged.discard().await;
            let updated = match replaced {
                Ok(updated) => updated,
                Err(e) => {
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("Failed to replace file contents: {}", e),
                    )
                        .into_response()
                }
            };
            super::util::note_content_writer(&state, updated.id, uid);
            let _ = state
                .event_tx
                .send(crate::common::event::FsEvent::FileModified {
                    ino: updated.id,
                    parent_ino: updated.parent_id,
                });
            empty_response(StatusCode::NO_CONTENT)
        }
        Err(err) if err.status != StatusCode::NOT_FOUND => err.response(),
        Err(_) => create_put_file(headers, state, segments, body).await,
    }
}

async fn create_put_file(
    headers: &HeaderMap,
    state: Arc<super::ApiState>,
    segments: Vec<String>,
    body: Body,
) -> Response {
    let uid = extract_uid(headers);
    let user_default_gid = super::upload::resolve_user_default_gid(uid);
    let (parent, filename) = match resolve_parent(&state, &segments, uid) {
        Ok(result) => result,
        Err(err) if err.status == StatusCode::NOT_FOUND => {
            return (StatusCode::CONFLICT, "Parent path does not exist").into_response()
        }
        Err(err) => return err.response(),
    };

    if !check_writable(&state, &parent, uid) {
        return (StatusCode::FORBIDDEN, "Write access denied").into_response();
    }
    if matches!(state.metadata.lookup(parent.id, &filename), Ok(Some(_))) {
        return (StatusCode::CONFLICT, "Target already exists").into_response();
    }

    let staged = match StagedBody::receive(body, None).await {
        Ok(staged) => staged,
        Err(response) => return response,
    };
    let payload_path = staged.payload.clone();

    let is_binary = !crate::common::util::is_text_content(&staged.head);
    let acl = super::upload::inherited_acl(&parent);
    let (owner_uid, owner_gid) = super::upload::resolve_owner(&parent, uid, user_default_gid);
    let rich_metadata =
        crate::common::metadata_extractor::extract_inode_rich_metadata_metered(&payload_path, &filename).await;

    let new_inode = match super::upload::import_uploaded_file(
        &state,
        parent.id,
        &filename,
        &payload_path,
        owner_uid,
        owner_gid,
        0o644,
        acl,
        rich_metadata,
        uid,
    )
    .await
    {
        Ok(inode) => inode,
        Err(e) => {
            staged.discard().await;
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to import WebDAV file: {}", e),
            )
                .into_response();
        }
    };

    staged.discard().await;
    super::upload::finalize_uploaded_file(
        &state,
        uid,
        owner_gid,
        &super::upload::StoredUpload { inode: new_inode, replaced: false },
        parent.id,
        &filename,
        "WebDAV PUT",
        "WebDAV PUT".to_string(),
        is_binary,
    )
    .await;

    empty_response(StatusCode::CREATED)
}

async fn handle_mkcol(
    headers: &HeaderMap,
    state: Arc<super::ApiState>,
    segments: Vec<String>,
    body: Bytes,
) -> Response {
    if !body.is_empty() {
        return (
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "MKCOL request bodies are not supported",
        )
            .into_response();
    }

    let uid = extract_uid(headers);
    if resolve_existing(&state, &segments, uid).is_ok() {
        return (StatusCode::METHOD_NOT_ALLOWED, "Collection already exists").into_response();
    }

    let user_default_gid = super::upload::resolve_user_default_gid(uid);
    let (parent, dirname) = match resolve_parent(&state, &segments, uid) {
        Ok(result) => result,
        Err(err) if err.status == StatusCode::NOT_FOUND => {
            return (StatusCode::CONFLICT, "Parent path does not exist").into_response()
        }
        Err(err) => return err.response(),
    };

    if !check_writable(&state, &parent, uid) {
        return (StatusCode::FORBIDDEN, "Write access denied").into_response();
    }
    if matches!(state.metadata.lookup(parent.id, &dirname), Ok(Some(_))) {
        return (StatusCode::METHOD_NOT_ALLOWED, "Collection already exists").into_response();
    }
    if let Err(message) = super::util::ensure_new_folder_fits(&state, parent.id, &dirname) {
        return (StatusCode::BAD_REQUEST, message).into_response();
    }

    let acl = super::upload::inherited_acl(&parent);
    let (owner_uid, owner_gid) = super::upload::resolve_owner(&parent, uid, user_default_gid);
    let mode = if (parent.mode & 0o2000) != 0 {
        0o2755
    } else {
        0o755
    };
    let new_inode = match state
        .metadata
        .create_directory(parent.id, &dirname, owner_uid, owner_gid, mode, acl)
    {
        Ok(inode) => inode,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to create collection: {}", e),
            )
                .into_response()
        }
    };

    propagate_visibility(&state, parent.id, &new_inode);
    let _ = state
        .event_tx
        .send(crate::common::event::FsEvent::DirectoryCreated {
            ino: new_inode.id,
            parent_ino: parent.id,
            name: dirname.clone(),
        });
    let _ = state.metadata.log_audit(crate::common::audit::AuditEntry {
        id: None,
        timestamp: SystemTime::now(),
        uid,
        gid: owner_gid,
        action: "WebDAV MKCOL".to_string(),
        path: dirname,
        status: 0,
        detail: Some(format!("Created collection, ino={}", new_inode.id)),
    });

    empty_response(StatusCode::CREATED)
}

async fn handle_delete(
    headers: &HeaderMap,
    state: Arc<super::ApiState>,
    segments: Vec<String>,
) -> Response {
    let uid = extract_uid(headers);
    let Some(name) = segments.last().cloned() else {
        return (StatusCode::METHOD_NOT_ALLOWED, "Cannot delete WebDAV root").into_response();
    };
    // The name in the request, in the directory the request names (SR-59).
    let (parent, inode) = match resolve_with_parent(&state, &segments, uid) {
        Ok(found) => found,
        Err(err) => return err.response(),
    };

    if inode.kind == FileKind::Directory {
        match parse_depth_header(headers) {
            Ok(None) | Ok(Some(DavDepth::Infinity)) => {}
            Ok(Some(_)) => {
                return (
                    StatusCode::BAD_REQUEST,
                    "DELETE on a collection only supports Depth: infinity",
                )
                    .into_response()
            }
            Err(err) => return err.response(),
        }
    }

    // The parent's Write and sticky bit, and everything below a collection
    // (PA-8).
    if let Err((status, message)) = super::util::authorize_unlink(&state, &parent, &inode, uid, true) {
        return (status, message).into_response();
    }

    let named = Inode {
        parent_id: parent.id,
        name,
        ..(*inode).clone()
    };
    if let Err(e) = super::files::delete_and_announce(
        &state,
        &named,
        uid,
        "WebDAV DELETE",
        &crate::common::audit::Attribution::User,
    )
    .await
    {
        return (
            super::files::delete_failure_status(&e),
            format!("Failed to delete: {}", e),
        )
            .into_response();
    }

    empty_response(StatusCode::NO_CONTENT)
}

async fn handle_copy_move(
    headers: &HeaderMap,
    state: Arc<super::ApiState>,
    source_segments: Vec<String>,
    is_move: bool,
) -> Response {
    let uid = extract_uid(headers);
    let Some(source_name) = source_segments.last().cloned() else {
        return (
            StatusCode::METHOD_NOT_ALLOWED,
            "Cannot copy or move WebDAV root",
        )
            .into_response();
    };
    // The name in the request, in the directory the request names: a MOVE
    // takes that name out, not the inode's first one (SR-59).
    let (source_parent, source) = match resolve_with_parent(&state, &source_segments, uid) {
        Ok(found) => found,
        Err(err) => return err.response(),
    };

    let depth = match parse_depth_header(headers) {
        Ok(depth) => depth,
        Err(err) => return err.response(),
    };

    let dest_segments = match destination_segments(headers) {
        Ok(segments) => segments,
        Err(err) => return err.response(),
    };
    let (dest_parent, dest_name) = match resolve_parent(&state, &dest_segments, uid) {
        Ok(result) => result,
        Err(err) if err.status == StatusCode::NOT_FOUND => {
            return (StatusCode::CONFLICT, "Destination parent does not exist").into_response()
        }
        Err(err) => return err.response(),
    };

    if !check_writable(&state, &dest_parent, uid) {
        return (StatusCode::FORBIDDEN, "Destination is not writable").into_response();
    }

    if source.kind == FileKind::Directory
        && is_descendant_or_same(&state, source.id, dest_parent.id)
    {
        return (
            StatusCode::FORBIDDEN,
            "Cannot copy or move a collection into itself",
        )
            .into_response();
    }

    // Taking the name out of its directory is what FUSE's rename, the Web's
    // rename and move and the AI chat's move ask for: the directory's Write,
    // and in a sticky one (1777) being its owner, the item's owner or an
    // admin. Asking only for Write let anyone sharing such a folder move
    // another user's file out and then delete it
    // (security-review-2026-10-06.md SR-15).
    if is_move {
        if let Err((status, message)) =
            super::util::authorize_unlink(&state, &source_parent, &source, uid, false)
        {
            return (status, message).into_response();
        }
    }

    if source.kind == FileKind::Directory {
        match (is_move, depth) {
            (true, None) | (true, Some(DavDepth::Infinity)) => {}
            (true, Some(_)) => {
                return (
                    StatusCode::BAD_REQUEST,
                    "MOVE on a collection only supports Depth: infinity",
                )
                    .into_response()
            }
            (false, None) | (false, Some(DavDepth::Infinity)) => {}
            (false, Some(DavDepth::Zero)) => {}
            (false, Some(DavDepth::One)) => {
                return (
                    StatusCode::BAD_REQUEST,
                    "COPY on a collection only supports Depth: 0 or infinity",
                )
                    .into_response()
            }
        }
    }

    let overwrite = overwrite_enabled(headers);
    let existing_dest = state.metadata.lookup(dest_parent.id, &dest_name).ok().flatten();
    if let Some(existing_ino) = existing_dest {
        if existing_ino == source.id {
            if is_move {
                return empty_response(StatusCode::NO_CONTENT);
            }
            return (
                StatusCode::PRECONDITION_FAILED,
                "Destination is the same as source",
            )
                .into_response();
        }
        if !overwrite {
            return (
                StatusCode::PRECONDITION_FAILED,
                "Destination already exists",
            )
                .into_response();
        }
        // Replacing a collection that holds the source (MOVE a/Photos/Photos
        // onto a/Photos) would delete the source with it (PA-10).
        if is_descendant_or_same(&state, existing_ino, source.id) {
            return (
                StatusCode::CONFLICT,
                "The destination contains the source",
            )
                .into_response();
        }
        // Overwriting deletes the destination: the same checks as a DELETE (PA-8).
        match state.metadata.get_inode(existing_ino) {
            Ok(Some(existing)) => {
                if let Err((status, message)) =
                    super::util::authorize_unlink(&state, &dest_parent, &existing, uid, true)
                {
                    return (status, message).into_response();
                }
            }
            Ok(None) => {}
            Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
        }
    }

    // Across storage backends there is no move (RFC 4918's "another
    // repository"): answer before anything is replaced (PA-66).
    if is_move && !state.metadata.can_rename_between(source_parent.id, dest_parent.id) {
        return (
            StatusCode::BAD_GATEWAY,
            "Moving between storage backends is not supported",
        )
            .into_response();
    }

    // The old destination steps aside under a hidden name and goes only once
    // the move or copy has worked; on failure it comes back. It used to be
    // deleted first, so a failed move or copy lost both (PA-10).
    // The inode that was authorized to be replaced, not whatever holds the
    // name by the time it is set aside (SE-19): `set_aside` carries it to the
    // delete (or the put-back) that follows.
    let set_aside = match existing_dest {
        Some(existing_ino) => {
            let staging = format!(".dav-replaced-{}", uuid::Uuid::new_v4());
            match state.metadata.rename_entry_if(
                dest_parent.id,
                &dest_name,
                existing_ino,
                dest_parent.id,
                &staging,
                None,
            ) {
                Ok(crate::common::metadata::RenameOutcome::Renamed { .. }) => {}
                Ok(crate::common::metadata::RenameOutcome::NameChanged) => {
                    return (
                        StatusCode::CONFLICT,
                        "The destination changed while it was being replaced",
                    )
                        .into_response();
                }
                Ok(crate::common::metadata::RenameOutcome::PathTooLong) => {
                    return (StatusCode::BAD_REQUEST, crate::common::names::PathTooLong.to_string())
                        .into_response();
                }
                Ok(_) => {
                    return (
                        StatusCode::CONFLICT,
                        "The destination name was taken while it was being replaced",
                    )
                        .into_response();
                }
                Err(e) => {
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("Failed to overwrite destination: {}", e),
                    )
                        .into_response();
                }
            }
            Some((staging, existing_ino))
        }
        None => None,
    };

    let created_status = if existing_dest.is_some() {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::CREATED
    };

    let result = if is_move {
        move_inode_to_destination(&state, &source, (source_parent.id, &source_name), dest_parent.id, &dest_name, uid)
    } else {
        let copy_children = match depth {
            None | Some(DavDepth::Infinity) => true,
            Some(DavDepth::Zero) => false,
            Some(DavDepth::One) => false,
        };
        // Every file's bytes are copied: off the async threads (PA-201).
        // The copy's own top entry, noted as soon as it exists, so that a
        // copy that fails part way removes that and not whatever else holds
        // the name by then (SE-19).
        let created = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let copied = {
            let state = state.clone();
            let created = created.clone();
            let (source_ino, dest_parent_ino, dest_name) = (source.id, dest_parent.id, dest_name.clone());
            tokio::task::spawn_blocking(move || {
                copy_inode_to_destination(&state, source_ino, dest_parent_ino, &dest_name, uid, copy_children, &created)
            })
            .await
            .unwrap_or_else(|e| Err(DavError::internal(e.to_string())))
        };
        // A copy that failed part way is removed rather than left half done
        // (PA-111).
        let created = created.load(std::sync::atomic::Ordering::SeqCst);
        if copied.is_err() && created != 0 {
            let _ = super::files::delete_name(&state, dest_parent.id, dest_name.clone(), created, uid).await;
        }
        copied.map(|_| ())
    };

    match (result, set_aside) {
        (Ok(()), None) => empty_response(created_status),
        (Ok(()), Some((staging, replaced))) => {
            if let Err(e) = super::files::delete_name(&state, dest_parent.id, staging.clone(), replaced, uid).await {
                tracing::warn!(error = %e, staging, "WebDAV: the replaced destination could not be removed");
            }
            crate::vfs::def::propagate_visibility_and_notify(
                state.metadata.as_ref(),
                &state.event_tx,
                dest_parent.id,
            );
            empty_response(created_status)
        }
        (Err(err), None) => err.response(),
        (Err(err), Some((staging, replaced))) => {
            if !matches!(
                state.metadata.rename_entry_if(
                    dest_parent.id,
                    &staging,
                    replaced,
                    dest_parent.id,
                    &dest_name,
                    None,
                ),
                Ok(crate::common::metadata::RenameOutcome::Renamed { .. })
            ) {
                tracing::error!(staging, "WebDAV: the old destination could not be put back");
            }
            err.response()
        }
    }
}

fn destination_segments(headers: &HeaderMap) -> Result<Vec<String>, DavError> {
    let raw = headers
        .get("destination")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| DavError::new(StatusCode::BAD_REQUEST, "Missing Destination header"))?;
    let path = match url::Url::parse(raw) {
        Ok(url) => url.path().to_string(),
        Err(_) => raw.split('?').next().unwrap_or(raw).to_string(),
    };
    let Some(rest) = path.strip_prefix("/dav") else {
        return Err(DavError::new(
            StatusCode::BAD_REQUEST,
            "Destination must be under /dav",
        ));
    };
    normalize_dav_path(rest)
}

fn overwrite_enabled(headers: &HeaderMap) -> bool {
    headers
        .get("overwrite")
        .and_then(|v| v.to_str().ok())
        .map(|v| !v.eq_ignore_ascii_case("F"))
        .unwrap_or(true)
}
/// Every GET/HEAD answer for a resource. The content guard lives here so no
/// branch (Range, HEAD, full body) can hand a user's HTML or SVG to a browser
/// on the app origin without the sandbox.
fn common_file_builder(
    inode: &Inode,
    status: StatusCode,
    content_type: &str,
) -> axum::http::response::Builder {
    crate::api::files::guard_user_content(
        Response::builder()
            .status(status)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::ETAG, etag(inode))
            .header(header::LAST_MODIFIED, http_date(inode.mtime))
            .header(header::CONTENT_TYPE, content_type),
        content_type,
    )
}

fn href_for_segments(segments: &[String], is_dir: bool) -> String {
    if segments.is_empty() {
        return "/dav/".to_string();
    }
    let encoded = segments
        .iter()
        .map(|segment| percent_encode_segment(segment))
        .collect::<Vec<_>>()
        .join("/");
    if is_dir {
        format!("/dav/{}/", encoded)
    } else {
        format!("/dav/{}", encoded)
    }
}

fn percent_encode_segment(segment: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::new();
    for &byte in segment.as_bytes() {
        let keep = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~');
        if keep {
            out.push(byte as char);
        } else {
            out.push('%');
            out.push(HEX[(byte >> 4) as usize] as char);
            out.push(HEX[(byte & 0x0f) as usize] as char);
        }
    }
    out
}

fn http_date(time: SystemTime) -> String {
    let dt: DateTime<Utc> = time.into();
    dt.format("%a, %d %b %Y %H:%M:%S GMT").to_string()
}

fn iso_date(time: SystemTime) -> String {
    let dt: DateTime<Utc> = time.into();
    dt.to_rfc3339()
}

fn etag(inode: &Inode) -> String {
    let mtime_ms = inode
        .mtime
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    format!("\"{:x}-{:x}-{:x}\"", inode.id, inode.size, mtime_ms)
}

/// The file's bytes as its backend opened them (SR-91): hold it while its
/// path is read.
fn source_file(state: &Arc<super::ApiState>, inode: &Inode) -> Option<crate::storage::local_read::LocalRead> {
    crate::storage::local_read::local_read(
        &state.storage,
        state.metadata.as_ref(),
        inode.file_uuid.as_deref(),
        inode.id,
    )
}

/// Move `source`'s name `(old_parent_ino, old_name)` - the one the request
/// named, not necessarily the inode's first (SR-59) - to `dest_name` in
/// `dest_parent_ino`.
fn move_inode_to_destination(
    state: &Arc<super::ApiState>,
    source: &Arc<Inode>,
    (old_parent_ino, old_name): (u64, &str),
    dest_parent_ino: u64,
    dest_name: &str,
    uid: u32,
) -> Result<(), DavError> {
    let old_name = old_name.to_string();

    // The backend moves the entry (and, for local filesystems, the file), if
    // the name still points at the inode that was authorized (SE-19).
    match state
        .metadata
        .rename_entry_if(old_parent_ino, &old_name, source.id, dest_parent_ino, dest_name, None)
        .map_err(|e| DavError::internal(e.to_string()))?
    {
        crate::common::metadata::RenameOutcome::Renamed { .. } => {}
        crate::common::metadata::RenameOutcome::NameChanged => {
            return Err(DavError::new(
                StatusCode::CONFLICT,
                "The source changed while it was being moved",
            ));
        }
        crate::common::metadata::RenameOutcome::PathTooLong => {
            return Err(DavError::new(
                StatusCode::BAD_REQUEST,
                crate::common::names::PathTooLong.to_string(),
            ));
        }
        _ => {
            return Err(DavError::new(
                StatusCode::CONFLICT,
                "The destination name was taken while the source was being moved",
            ));
        }
    }
    if old_parent_ino != dest_parent_ino {
        crate::vfs::def::propagate_visibility_and_notify(state.metadata.as_ref(), &state.event_tx, old_parent_ino);
        crate::vfs::def::propagate_visibility_and_notify(state.metadata.as_ref(), &state.event_tx, dest_parent_ino);
    }

    let _ = state.event_tx.send(crate::common::event::FsEvent::Renamed {
        ino: source.id,
        old_parent_ino,
        new_parent_ino: dest_parent_ino,
        old_name: old_name.clone(),
        new_name: dest_name.to_string(),
    });
    let _ = state.metadata.log_audit(crate::common::audit::AuditEntry {
        id: None,
        timestamp: SystemTime::now(),
        uid,
        gid: super::upload::resolve_user_default_gid(uid),
        action: "WebDAV MOVE".to_string(),
        path: dest_name.to_string(),
        status: 0,
        detail: Some(format!("Moved from {}", old_name)),
    });

    Ok(())
}

/// `created` is told the inode this makes at `dest_parent_ino/dest_name`,
/// before it goes on to fill it: what a failed copy removes again.
///
/// A folder's tree is copied with a work list of the folders still to fill,
/// not a call per level: a tree can be as deep as the paths that were allowed
/// (SE-54).
fn copy_inode_to_destination(
    state: &Arc<super::ApiState>,
    source_ino: u64,
    dest_parent_ino: u64,
    dest_name: &str,
    uid: u32,
    copy_children: bool,
    created: &std::sync::atomic::AtomicU64,
) -> Result<Arc<Inode>, DavError> {
    let top = copy_entry_to_destination(state, source_ino, dest_parent_ino, dest_name, uid, copy_children, created)?;
    if !copy_children || top.kind != FileKind::Directory {
        return Ok(top);
    }

    // (the folder in the source, its copy)
    let mut work = vec![(source_ino, top.id)];
    while let Some((source_folder, copy_folder)) = work.pop() {
        let entries = state
            .metadata
            .readdir(source_folder)
            .map_err(|e| DavError::internal(e.to_string()))?;
        for entry in entries {
            // What the caller cannot see is not copied, instead of
            // failing the copy half way on it (PA-111).
            let visible = matches!(
                state.metadata.get_inode(entry.ino),
                Ok(Some(child)) if check_visible(state, &child, uid)
            );
            if !visible {
                continue;
            }
            // Below the top entry, which removing takes along.
            let copied = copy_entry_to_destination(
                state,
                entry.ino,
                copy_folder,
                &entry.name,
                uid,
                false,
                &std::sync::atomic::AtomicU64::new(0),
            )?;
            if copied.kind == FileKind::Directory {
                work.push((entry.ino, copied.id));
            }
        }
    }
    Ok(top)
}

/// One entry of [`copy_inode_to_destination`]: a file is copied whole, a
/// folder is made and not filled. The top entry of a copy with its children
/// has its whole tree measured against the path limit before anything is
/// made; every other folder is measured as it is made (SD-12, SE-54).
fn copy_entry_to_destination(
    state: &Arc<super::ApiState>,
    source_ino: u64,
    dest_parent_ino: u64,
    dest_name: &str,
    uid: u32,
    whole_tree: bool,
    created: &std::sync::atomic::AtomicU64,
) -> Result<Arc<Inode>, DavError> {
    let source = state
        .metadata
        .get_inode(source_ino)
        .map_err(|e| DavError::internal(e.to_string()))?
        .ok_or_else(|| DavError::new(StatusCode::NOT_FOUND, "Source not found"))?;
    if !check_visible(state, &source, uid) {
        return Err(DavError::new(StatusCode::NOT_FOUND, "Source not found"));
    }

    let dest_parent = state
        .metadata
        .get_inode(dest_parent_ino)
        .map_err(|e| DavError::internal(e.to_string()))?
        .ok_or_else(|| DavError::new(StatusCode::NOT_FOUND, "Destination parent not found"))?;
    if !check_writable(state, &dest_parent, uid) {
        return Err(DavError::new(
            StatusCode::FORBIDDEN,
            "Destination is not writable",
        ));
    }

    let (owner_uid, owner_gid, mode, acl) = inherited_child_metadata(&dest_parent, &source, uid);
    // Not the properties of a folder the caller sees only through what is
    // below it: a copy would hand them over (SC-43).
    let webdav_xattrs = if super::util::seen_only_through_descendants(state, &source, uid) {
        HashMap::new()
    } else {
        source
            .xattrs
            .iter()
            .filter(|(key, _)| key.starts_with(DEAD_PROP_XATTR_PREFIX))
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect::<HashMap<_, _>>()
    };
    if source.kind == FileKind::Directory {
        let fits = if whole_tree {
            super::util::ensure_copy_fits(state, uid, dest_parent_ino, dest_name, &source)
        } else {
            super::util::ensure_new_folder_fits(state, dest_parent_ino, dest_name)
        };
        fits.map_err(|message| DavError::new(StatusCode::BAD_REQUEST, message))?;
    }
    match source.kind {
        FileKind::File => {
            let source_file = source_file(state, &source)
                .ok_or_else(|| DavError::new(StatusCode::NOT_FOUND, "Source content not found"))?;
            let source_path = source_file.path();
            let copied = state
                .metadata
                .import_file(
                    dest_parent_ino,
                    dest_name,
                    source_path,
                    owner_uid,
                    owner_gid,
                    mode,
                    acl,
                    state.metadata.get_rich_metadata(source.id).ok().flatten(),
                )
                .map_err(|e| {
                    // A copy that would leave the disk under its floor is
                    // 507, as a PUT of that size is (security-review-2026-10-12.md SE-59).
                    if crate::common::disk_floor::is_storage_full(&*e) {
                        DavError::new(StatusCode::INSUFFICIENT_STORAGE, "Not enough free disk space to copy")
                    } else {
                        DavError::internal(e.to_string())
                    }
                })?;
            created.store(copied.id, std::sync::atomic::Ordering::SeqCst);
            let mut copied = (*copied).clone();
            copied.xattrs = webdav_xattrs;
            copied.ctime = SystemTime::now();
            let copied = Arc::new(copied);
            state
                .metadata
                .save_inode(copied.clone())
                .map_err(|e| DavError::internal(e.to_string()))?;
            // The copy's text is the source's, and so is its author (SR-12).
            let author = state
                .metadata
                .get_content_writer(source.id)
                .ok()
                .flatten()
                .unwrap_or(source.owner_uid);
            super::util::note_content_writer(state, copied.id, author);
            let _ = state
                .event_tx
                .send(crate::common::event::FsEvent::FileCreated {
                    ino: copied.id,
                    parent_ino: dest_parent_ino,
                    name: dest_name.to_string(),
                });
            Ok(copied)
        }
        FileKind::Directory => {
            let copied_dir = state
                .metadata
                .create_directory(dest_parent_ino, dest_name, owner_uid, owner_gid, mode, acl)
                .map_err(|e| DavError::internal(e.to_string()))?;
            created.store(copied_dir.id, std::sync::atomic::Ordering::SeqCst);
            let mut copied_dir = (*copied_dir).clone();
            copied_dir.xattrs = webdav_xattrs;
            copied_dir.ctime = SystemTime::now();
            let copied_dir = Arc::new(copied_dir);
            state
                .metadata
                .save_inode(copied_dir.clone())
                .map_err(|e| DavError::internal(e.to_string()))?;
            propagate_visibility(state, dest_parent_ino, &copied_dir);
            let _ = state
                .event_tx
                .send(crate::common::event::FsEvent::DirectoryCreated {
                    ino: copied_dir.id,
                    parent_ino: dest_parent_ino,
                    name: dest_name.to_string(),
                });

            Ok(copied_dir)
        }
        _ => Err(DavError::new(
            StatusCode::METHOD_NOT_ALLOWED,
            "This inode type cannot be copied",
        )),
    }
}

fn inherited_child_metadata(parent: &Inode, source: &Inode, uid: u32) -> (u32, u32, u32, Acl) {
    let user_default_gid = super::upload::resolve_user_default_gid(uid);
    let acl = super::upload::inherited_acl(parent);
    let (owner_uid, owner_gid) = super::upload::resolve_owner(parent, uid, user_default_gid);
    let mode = if source.kind == FileKind::Directory && (parent.mode & 0o2000) != 0 {
        source.mode | 0o2000
    } else {
        source.mode
    };
    (owner_uid, owner_gid, mode, acl)
}

fn is_descendant_or_same(state: &Arc<super::ApiState>, ancestor_ino: u64, child_ino: u64) -> bool {
    let mut cursor = child_ino;
    let mut seen = std::collections::HashSet::new();
    while cursor != 0 && seen.insert(cursor) {
        if cursor == ancestor_ino {
            return true;
        }
        let Ok(Some(inode)) = state.metadata.get_inode(cursor) else {
            return false;
        };
        cursor = inode.parent_id;
    }
    false
}

fn propagate_visibility(state: &Arc<super::ApiState>, parent_id: u64, inode: &Arc<Inode>) {
    let direct_users = crate::vfs::def::VirtualFS::get_direct_visible_users(inode);
    if direct_users.is_empty() {
        return;
    }

    crate::vfs::def::propagate_visibility_and_notify(state.metadata.as_ref(), &state.event_tx, parent_id);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn sample_inode() -> Inode {
        let now = SystemTime::UNIX_EPOCH;
        Inode {
            id: 42,
            parent_id: 1,
            name: "sample.txt".to_string(),
            kind: FileKind::File,
            owner_uid: 1000,
            owner_gid: 1000,
            mode: 0o644,
            acl: Acl::default(),
            file_uuid: None,
            size: 12,
            atime: now,
            mtime: now,
            ctime: now,
            crtime: now,
            nlink: 1,
            rdev: 0,
            xattrs: HashMap::new(),
            flags: 0,
            inline_pattern: None,
            symlink_target: None,
            storage_mode: Some(crate::common::inode::StorageMode::FileSystem),
        }
    }

    fn dav_request(destination: &str, overwrite: bool) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert("X-User-ID", "0".parse().unwrap());
        headers.insert("destination", format!("http://localhost/dav{destination}").parse().unwrap());
        headers.insert("overwrite", if overwrite { "T" } else { "F" }.parse().unwrap());
        headers
    }

    fn names(state: &Arc<super::super::ApiState>, parent: u64) -> Vec<String> {
        let mut names = state
            .metadata
            .readdir(parent)
            .unwrap()
            .into_iter()
            .map(|entry| entry.name)
            .collect::<Vec<_>>();
        names.sort();
        names
    }

    /// SE-19: the move was authorized for the inode `source`. A name that
    /// leads to another inode by the time of the move (a swap in between) is
    /// a 409, and the other inode stays where it is.
    #[tokio::test]
    async fn a_move_leaves_a_name_that_was_swapped_after_the_check() {
        use crate::common::metadata::ROOT_INODE;
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let upload = pool.join("upload");
        std::fs::write(&upload, b"x").unwrap();
        let put = |name: &str| {
            state
                .metadata
                .import_file(ROOT_INODE, name, &upload, 0, 0, 0o644, Acl::default(), None)
                .unwrap()
        };
        let source = put("x");
        // The move the request raced with: `x` steps aside, a stranger's file takes its name.
        state.metadata.rename_entry(ROOT_INODE, "x", ROOT_INODE, "y").unwrap();
        let stranger = put("x");

        let error = move_inode_to_destination(&state, &source, (ROOT_INODE, "x"), ROOT_INODE, "z", 0)
            .expect_err("the name is not what was authorized");

        assert_eq!(error.status, StatusCode::CONFLICT);
        assert_eq!(state.metadata.lookup(ROOT_INODE, "x").unwrap(), Some(stranger.id), "the stranger's file was not moved");
        assert_eq!(state.metadata.lookup(ROOT_INODE, "z").unwrap(), None);
        assert_eq!(state.metadata.lookup(ROOT_INODE, "y").unwrap(), Some(source.id));
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// PA-10: moving a/Photos/Photos onto a/Photos (it holds the source) is
    /// refused and leaves both trees; a copy that fails part way leaves the
    /// destination it would have replaced, and no staging entry.
    #[tokio::test]
    async fn an_overwrite_neither_eats_its_source_nor_loses_the_old_destination() {
        use crate::common::metadata::ROOT_INODE;
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let dir = |parent: u64, name: &str| {
            state
                .metadata
                .create_directory(parent, name, 0, 0, 0o755, Acl::default())
                .unwrap()
                .id
        };
        let outer = dir(ROOT_INODE, "Photos");
        let inner = dir(outer, "Photos");
        let source = pool.join("upload");
        std::fs::write(&source, b"photo").unwrap();
        state
            .metadata
            .import_file(inner, "a.jpg", &source, 0, 0, 0o644, Acl::default(), None)
            .unwrap();

        let response = handle_copy_move(
            &dav_request("/Photos", true),
            state.clone(),
            vec!["Photos".to_string(), "Photos".to_string()],
            true,
        )
        .await;
        assert_eq!(response.status(), StatusCode::CONFLICT);
        assert_eq!(names(&state, inner), vec!["a.jpg".to_string()]);

        // A file whose content is gone cannot be copied: the copy fails,
        // and the file it would have replaced is still there.
        std::fs::write(&source, b"keep me").unwrap();
        let kept = state
            .metadata
            .import_file(ROOT_INODE, "kept.txt", &source, 0, 0, 0o644, Acl::default(), None)
            .unwrap();
        let broken = state
            .metadata
            .import_file(ROOT_INODE, "broken.txt", &source, 0, 0, 0o644, Acl::default(), None)
            .unwrap();
        std::fs::remove_file(pool.join(broken.file_uuid.as_deref().unwrap())).unwrap();
        let response = handle_copy_move(
            &dav_request("/kept.txt", true),
            state.clone(),
            vec!["broken.txt".to_string()],
            false,
        )
        .await;
        assert!(response.status().is_client_error(), "{}", response.status());
        assert_eq!(state.metadata.lookup(ROOT_INODE, "kept.txt").unwrap(), Some(kept.id));
        assert_eq!(names(&state, ROOT_INODE), vec!["Photos", "broken.txt", "kept.txt"]);

        // A copy that works replaces it, and leaves no staging entry.
        let response = handle_copy_move(
            &dav_request("/copy.txt", true),
            state.clone(),
            vec!["kept.txt".to_string()],
            false,
        )
        .await;
        assert_eq!(response.status(), StatusCode::CREATED);
        let response = handle_copy_move(
            &dav_request("/kept.txt", true),
            state.clone(),
            vec!["copy.txt".to_string()],
            false,
        )
        .await;
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        assert_ne!(state.metadata.lookup(ROOT_INODE, "kept.txt").unwrap(), Some(kept.id));
        assert_eq!(names(&state, ROOT_INODE), vec!["Photos", "broken.txt", "copy.txt", "kept.txt"]);
        let _ = std::fs::remove_dir_all(&pool);
    }

    fn dav_request_as(uid: u32, destination: Option<&str>) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert("X-User-ID", uid.to_string().parse().unwrap());
        if let Some(destination) = destination {
            headers.insert("destination", format!("http://localhost/dav{destination}").parse().unwrap());
            headers.insert("overwrite", "F".parse().unwrap());
        }
        headers
    }

    fn acl_of(entries: &[(&str, &[crate::common::inode::Permission])]) -> Acl {
        Acl {
            entries: entries
                .iter()
                .map(|(principal, perms)| (principal.to_string(), perms.to_vec()))
                .collect(),
            ..Acl::default()
        }
    }

    /// SR-15: in a sticky folder everyone may write, a MOVE takes a name out
    /// only for the folder's owner, the item's owner or an admin, as FUSE's
    /// rename and the Web's move do. Write on the file (inherited from the
    /// folder) is not enough.
    #[tokio::test]
    async fn a_move_out_of_a_sticky_folder_needs_an_owner() {
        use crate::common::inode::Permission::{Execute, Read, Write};
        use crate::common::metadata::ROOT_INODE;
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let shared_acl = Acl {
            inherit: true,
            ..acl_of(&[("*", &[Read, Write, Execute])])
        };
        let shared = state
            .metadata
            .create_directory(ROOT_INODE, "shared", 1001, 1001, 0o1777, shared_acl.clone())
            .unwrap();
        state
            .metadata
            .create_directory(ROOT_INODE, "mine", 1002, 1002, 0o755, Acl::default())
            .unwrap();
        let source = pool.join("upload");
        std::fs::write(&source, b"theirs").unwrap();
        let theirs = state
            .metadata
            .import_file(shared.id, "a.txt", &source, 1003, 1003, 0o644, shared_acl, None)
            .unwrap();
        assert!(check_writable(&state, &theirs, 1002), "Write comes with the folder");

        let move_as = |uid: u32, to: &'static str| {
            let state = state.clone();
            async move {
                handle_copy_move(
                    &dav_request_as(uid, Some(to)),
                    state,
                    vec!["shared".to_string(), "a.txt".to_string()],
                    true,
                )
                .await
                .status()
            }
        };
        assert_eq!(move_as(1002, "/mine/a.txt").await, StatusCode::FORBIDDEN);
        assert_eq!(move_as(1002, "/shared/renamed.txt").await, StatusCode::FORBIDDEN);
        assert_eq!(state.metadata.lookup(shared.id, "a.txt").unwrap(), Some(theirs.id));
        // Its owner may.
        assert_eq!(move_as(1003, "/shared/renamed.txt").await, StatusCode::CREATED);
        assert_eq!(state.metadata.lookup(shared.id, "renamed.txt").unwrap(), Some(theirs.id));
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SR-59: a DELETE or MOVE of a hard link's other name works on that
    /// name, checked against its own directory. It used to check and remove
    /// the inode's first name, in someone else's folder.
    #[tokio::test]
    async fn a_hard_links_own_name_is_the_one_deleted_or_moved() {
        use crate::common::inode::Permission::{Read, Write};
        use crate::common::metadata::ROOT_INODE;
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let theirs = state
            .metadata
            .create_directory(ROOT_INODE, "a", 1001, 1001, 0o755, acl_of(&[("1002", &[Read, Write])]))
            .unwrap();
        let mine = state
            .metadata
            .create_directory(ROOT_INODE, "b", 1002, 1002, 0o755, Acl::default())
            .unwrap();
        let source = pool.join("upload");
        std::fs::write(&source, b"shared").unwrap();
        let file = state
            .metadata
            .import_file(theirs.id, "x.txt", &source, 1001, 1001, 0o644, acl_of(&[("1002", &[Read, Write])]), None)
            .unwrap();
        state.metadata.link_child(mine.id, "link.txt", file.id).unwrap();

        let response = handle_copy_move(
            &dav_request_as(1002, Some("/b/moved.txt")),
            state.clone(),
            vec!["b".to_string(), "link.txt".to_string()],
            true,
        )
        .await;
        assert_eq!(response.status(), StatusCode::CREATED);
        assert_eq!(names(&state, mine.id), vec!["moved.txt"]);
        assert_eq!(names(&state, theirs.id), vec!["x.txt"], "the first name stays");

        let response = handle_delete(
            &dav_request_as(1002, None),
            state.clone(),
            vec!["b".to_string(), "moved.txt".to_string()],
        )
        .await;
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        assert!(names(&state, mine.id).is_empty());
        assert_eq!(names(&state, theirs.id), vec!["x.txt"], "the first name stays");
        assert!(state.metadata.get_inode(file.id).unwrap().is_some());
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// PA-46: a PUT body arrives as a stream and is staged on disk; an
    /// overwrite keeps the file (its inode and uuid); other bodies are XML
    /// and capped.
    #[tokio::test]
    async fn a_put_streams_its_body_and_an_overwrite_keeps_the_file() {
        use crate::common::metadata::ROOT_INODE;
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let mut headers = HeaderMap::new();
        headers.insert("X-User-ID", "0".parse().unwrap());
        let put = |chunks: Vec<&'static [u8]>| {
            let state = state.clone();
            let headers = headers.clone();
            async move {
                let stream = tokio_stream::iter(
                    chunks.into_iter().map(|chunk| Ok::<_, std::io::Error>(Bytes::from_static(chunk))),
                );
                handle(
                    Method::PUT,
                    "/dav/note.txt".parse().unwrap(),
                    headers,
                    State(state),
                    Body::from_stream(stream),
                )
                .await
            }
        };
        let content = |state: &Arc<super::super::ApiState>| {
            let ino = state.metadata.lookup(ROOT_INODE, "note.txt").unwrap().unwrap();
            let inode = state.metadata.get_inode(ino).unwrap().unwrap();
            let bytes = std::fs::read(state.storage.get_read_path(inode.file_uuid.as_deref().unwrap()).unwrap()).unwrap();
            (inode.id, inode.file_uuid.clone(), inode.size, bytes)
        };

        assert_eq!(put(vec![b"first ", b"version"]).await.status(), StatusCode::CREATED);
        let (ino, uuid, size, bytes) = content(&state);
        assert_eq!((size, bytes.as_slice()), (13, b"first version".as_slice()));

        assert_eq!(put(vec![b"second"]).await.status(), StatusCode::NO_CONTENT);
        let after = content(&state);
        assert_eq!((after.0, after.1.clone()), (ino, uuid), "an overwrite keeps the file");
        assert_eq!((after.2, after.3.as_slice()), (6, b"second".as_slice()));

        let response = handle(
            Method::from_bytes(b"PROPFIND").unwrap(),
            "/dav/".parse().unwrap(),
            headers.clone(),
            State(state.clone()),
            Body::from(vec![b' '; XML_BODY_LIMIT + 1]),
        )
        .await;
        assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// PA-47: an infinite PROPFIND — asked for, or implied by a missing
    /// Depth header — is refused the RFC 4918 way; one level still works.
    #[tokio::test]
    async fn an_infinite_propfind_is_refused_and_one_level_answers() {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let propfind = |depth: Option<&str>| {
            let mut headers = HeaderMap::new();
            headers.insert("X-User-ID", "0".parse().unwrap());
            if let Some(depth) = depth {
                headers.insert("depth", depth.parse().unwrap());
            }
            let state = state.clone();
            async move {
                handle(
                    Method::from_bytes(b"PROPFIND").unwrap(),
                    "/dav/".parse().unwrap(),
                    headers,
                    State(state),
                    Body::empty(),
                )
                .await
            }
        };
        for depth in [None, Some("infinity")] {
            let response = propfind(depth).await;
            assert_eq!(response.status(), StatusCode::FORBIDDEN, "{depth:?}");
            let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
            assert!(String::from_utf8_lossy(&body).contains("propfind-finite-depth"));
        }
        assert_eq!(propfind(Some("1")).await.status().as_u16(), 207);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SR-19: a body nested deeper than the parser can recurse is a 400,
    /// counted before it is parsed. 300,000 levels fit in the 1 MiB body and
    /// overflowed the stack, aborting the process. A stored dead property
    /// that deep (FUSE's setxattr takes 64 KiB) is listed as text.
    #[tokio::test]
    async fn a_deeply_nested_body_is_refused_before_it_is_parsed() {
        use crate::common::xml_depth::MAX_XML_NESTING;
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let source = pool.join("upload");
        std::fs::write(&source, b"note").unwrap();
        state
            .metadata
            .import_file(crate::common::metadata::ROOT_INODE, "note.txt", &source, 0, 0, 0o644, Acl::default(), None)
            .unwrap();
        let send = |method: &'static [u8], body: String| {
            let mut headers = HeaderMap::new();
            headers.insert("X-User-ID", "0".parse().unwrap());
            headers.insert("depth", "0".parse().unwrap());
            let state = state.clone();
            async move {
                handle(
                    Method::from_bytes(method).unwrap(),
                    "/dav/note.txt".parse().unwrap(),
                    headers,
                    State(state),
                    Body::from(body),
                )
                .await
            }
        };

        let deep = "<a>".repeat(300_000);
        assert!(deep.len() <= XML_BODY_LIMIT);
        let propfind = format!(r#"<D:propfind xmlns:D="DAV:"><D:prop>{deep}"#);
        assert_eq!(send(b"PROPFIND", propfind).await.status(), StatusCode::BAD_REQUEST);
        let proppatch = format!(
            r#"<D:propertyupdate xmlns:D="DAV:"><D:set><D:prop><x:p xmlns:x="urn:x">{deep}"#
        );
        assert_eq!(send(b"PROPPATCH", proppatch).await.status(), StatusCode::BAD_REQUEST);

        // Within the limit, a nested value is stored and listed as markup.
        let value = format!("{}v{}", "<b>".repeat(MAX_XML_NESTING - 8), "</b>".repeat(MAX_XML_NESTING - 8));
        let proppatch = format!(
            r#"<D:propertyupdate xmlns:D="DAV:"><D:set><D:prop><x:p xmlns:x="urn:x">{value}</x:p></D:prop></D:set></D:propertyupdate>"#
        );
        assert_eq!(send(b"PROPPATCH", proppatch).await.status().as_u16(), 207);

        let stored_deep = "<a>".repeat(16_000);
        assert!(stored_deep.len() <= DEAD_PROP_MAX_VALUE_BYTES);
        assert!(!is_well_formed_fragment(&stored_deep));
        let mut inode = sample_inode();
        inode
            .xattrs
            .insert(format!("{DEAD_PROP_XATTR_PREFIX}urn%3Ax|deep"), stored_deep.clone().into_bytes());
        let props = dead_properties_for_inode(&inode);
        assert!(matches!(&props[0].1, PropertyValue::Text(text) if *text == stored_deep));
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SE-75: a PROPFIND answer has to stay well-formed XML whatever the
    /// names and values in it are. A name with U+FFFE (one made before it was
    /// refused), a stored value with a control character and a processing
    /// instruction called `xml` each made the whole listing unreadable to a
    /// conforming parser.
    #[tokio::test]
    async fn a_propfind_answer_is_well_formed_whatever_the_names_and_values() {
        use crate::common::metadata::ROOT_INODE;
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let source = pool.join("upload");
        std::fs::write(&source, b"note").unwrap();
        let import = |name: &str| {
            state
                .metadata
                .import_file(ROOT_INODE, name, &source, 0, 0, 0o644, Acl::default(), None)
                .unwrap()
        };
        let bad_name = import("b\u{FFFE}.txt");
        let _ = import("note.txt");
        let send = |method: &'static [u8], path: &'static str, depth: &'static str, body: String| {
            let mut headers = HeaderMap::new();
            headers.insert("X-User-ID", "0".parse().unwrap());
            headers.insert("depth", depth.parse().unwrap());
            let state = state.clone();
            async move {
                let response = handle(
                    Method::from_bytes(method).unwrap(),
                    path.parse().unwrap(),
                    headers,
                    State(state),
                    Body::from(body),
                )
                .await;
                let status = response.status();
                let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
                (status, String::from_utf8_lossy(&bytes).into_owned())
            }
        };
        let well_formed = |body: &str| {
            Document::parse(body).unwrap_or_else(|e| panic!("{e}\n{body}"));
        };

        // (1) A name outside XML's Char is listed with a replacement.
        let (status, body) = send(b"PROPFIND", "/dav/", "1", String::new()).await;
        assert_eq!(status.as_u16(), 207);
        well_formed(&body);
        assert!(body.contains("b\u{FFFD}.txt"), "{body}");
        let _ = bad_name;

        // (2) A processing instruction called xml, in any case, is refused
        // by PROPPATCH and listed as text when it is stored some other way.
        for pi in ["<?xml?>", "<?XML x?>", "<?Xml version=\"1.0\"?>"] {
            let patch = format!(
                r#"<D:propertyupdate xmlns:D="DAV:"><D:set><D:prop><Z:p xmlns:Z="urn:z">{pi}</Z:p></D:prop></D:set></D:propertyupdate>"#
            );
            let (status, _) = send(b"PROPPATCH", "/dav/note.txt", "0", patch).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{pi}");
            assert!(!is_well_formed_fragment(pi), "{pi}");
        }
        let mut inode = sample_inode();
        let name = DavQName::new(Some("urn:z"), "p");
        inode.xattrs.insert(dead_prop_xattr_key(&name), b"<?XML x?>".to_vec());
        assert_eq!(
            dead_properties_for_inode(&inode),
            vec![(name, PropertyValue::Text("<?XML x?>".to_string()))]
        );
        // Other instructions are still markup; a character XML cannot hold
        // is refused wherever it sits in a fragment.
        assert!(is_well_formed_fragment("<?target data?>"));
        for bad in ["<!--a\u{1}b-->", "<?t a\u{1}b?>", "<a b=\"\u{1}\"/>", "<a>\u{FFFE}</a>", "\u{0}"] {
            assert!(!is_well_formed_fragment(bad), "{bad:?}");
        }

        // (3) A stored value with a control character is text with the
        // character replaced; a namespace with one is not listed at all.
        let ns = state.metadata.lookup(ROOT_INODE, "note.txt").unwrap().unwrap();
        let mut note = (*state.metadata.get_inode(ns).unwrap().unwrap()).clone();
        note.xattrs.insert(format!("{DEAD_PROP_XATTR_PREFIX}urn%3Aa|y"), b"a\x01b\xef\xbf\xbe".to_vec());
        note.xattrs.insert(format!("{DEAD_PROP_XATTR_PREFIX}%01|x"), b"v".to_vec());
        assert!(!xattr_name_allowed(&format!("{DEAD_PROP_XATTR_PREFIX}%01|x")));
        assert!(!xattr_name_allowed(&format!("{DEAD_PROP_XATTR_PREFIX}a%EF%BF%BF|x")));
        assert!(xattr_name_allowed(&format!("{DEAD_PROP_XATTR_PREFIX}urn%3Aa|y")));
        let mut out = String::new();
        append_propfind_response(
            &mut out,
            &Arc::new(note),
            &["note.txt".to_string()],
            &PropfindMode::AllProp { include: vec![] },
            false,
        );
        well_formed(&format!(r#"<D:multistatus xmlns:D="DAV:">{out}</D:multistatus>"#));
        assert!(!out.contains('\u{1}') && !out.contains('\u{FFFE}'), "{out}");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SE-75: the escape for text and attribute values puts U+FFFD where a
    /// character is not one XML 1.0 allows, and keeps the rest.
    #[test]
    fn the_xml_escape_replaces_what_xml_does_not_allow() {
        assert_eq!(xml_escape("a\u{0}b\u{1}c\u{8}\u{B}\u{C}\u{E}\u{1F}\u{FFFE}\u{FFFF}"), "a\u{FFFD}b\u{FFFD}c\u{FFFD}\u{FFFD}\u{FFFD}\u{FFFD}\u{FFFD}\u{FFFD}\u{FFFD}");
        assert_eq!(xml_escape("t\tn\nr\r \u{D7FF}\u{E000}\u{FFFD}\u{10000}\u{10FFFF}\u{FDD0}"), "t\tn\nr\r \u{D7FF}\u{E000}\u{FFFD}\u{10000}\u{10FFFF}\u{FDD0}");
        assert_eq!(xml_escape("<&>\"'"), "&lt;&amp;&gt;&quot;&apos;");
    }

    /// SE-75: and a name with U+FFFE or U+FFFF cannot be made through WebDAV.
    #[tokio::test]
    async fn a_name_xml_cannot_hold_is_not_created_over_webdav() {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        for path in ["/dav/b%EF%BF%BE.txt", "/dav/b%EF%BF%BF.txt"] {
            let mut headers = HeaderMap::new();
            headers.insert("X-User-ID", "0".parse().unwrap());
            let response = handle(
                Method::PUT,
                path.parse().unwrap(),
                headers,
                State(state.clone()),
                Body::from("x"),
            )
            .await;
            assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{path}");
        }
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SC-42: a dead property's name is written as an element name. One set
    /// through FUSE or SMB that is not an NCName is not listed, and FUSE's
    /// setxattr refuses it; a name PROPPATCH stores still round-trips, and
    /// other xattrs are left alone.
    #[test]
    fn a_dead_property_name_that_is_not_an_xml_name_is_not_listed() {
        let mut inode = sample_inode();
        for bad in [
            "urn%3Ax|a%3E%3C%2FD%3Aprop%3E%3Cx",
            "urn%3Ax|a></D:prop><x",
            "urn%3Ax|1st",
            "urn%3Ax|a%3Ab",
            "urn%3Ax|",
            "no-separator",
        ] {
            let key = format!("{DEAD_PROP_XATTR_PREFIX}{bad}");
            assert!(!xattr_name_allowed(&key), "{bad}");
            inode.xattrs.insert(key, b"v".to_vec());
        }
        let colour = DavQName {
            namespace: Some("urn:x".to_string()),
            local_name: "\u{8272}-2.v".to_string(),
        };
        let key = dead_prop_xattr_key(&colour);
        assert!(xattr_name_allowed(&key));
        inode.xattrs.insert(key, b"red".to_vec());

        let props = dead_properties_for_inode(&inode);
        assert_eq!(props.len(), 1, "{props:?}");
        assert_eq!(props[0].0, colour);
        assert!(xattr_name_allowed("user.comment"));
        assert!(xattr_name_allowed("user.webdav.lock"));
    }

    /// SD-57: FUSE's setxattr and PROPPATCH have one table. A name in `DAV:`
    /// other than `displayname`, and one in the `xml` or `xmlns` namespace,
    /// is not set through an xattr, and one set before is not listed, so a
    /// PROPFIND's live `getetag` or `resourcetype` is not overridden and the
    /// multistatus stays a document a namespace-checking client reads. The
    /// names PROPPATCH stores pass.
    #[test]
    fn a_dead_property_set_through_an_xattr_follows_the_proppatch_table() {
        let named = |namespace: Option<&str>, local: &str| DavQName {
            namespace: namespace.map(str::to_string),
            local_name: local.to_string(),
        };
        let refused = [
            named(Some(DAV_NS), "resourcetype"),
            named(Some(DAV_NS), "getetag"),
            named(Some(DAV_NS), "getcontentlength"),
            named(Some(DAV_NS), "getlastmodified"),
            named(Some(DAV_NS), "getcontenttype"),
            named(Some(DAV_NS), "lockdiscovery"),
            named(Some(XMLNS_NS), "x"),
            named(Some(XML_NS), "lang"),
        ];
        let allowed = [
            named(Some(DAV_NS), "displayname"),
            named(Some("urn:x"), "colour"),
            named(Some("http://www.w3.org/2000/xmlns"), "near-miss"),
            named(None, "unqualified"),
        ];
        let mut inode = sample_inode();
        for name in &refused {
            let key = dead_prop_xattr_key(name);
            assert!(!xattr_name_allowed(&key), "{name:?}");
            // Planted before the table was shared: not shown.
            inode.xattrs.insert(key, b"fake".to_vec());
            let instruction = ProppatchInstruction::Set { name: name.clone(), value_xml: "fake".to_string() };
            assert_eq!(
                apply_proppatch_instruction(&mut inode, &instruction).unwrap_err(),
                StatusCode::CONFLICT,
                "{name:?}"
            );
        }
        assert!(dead_properties_for_inode(&inode).is_empty());
        let live = available_properties_for_inode(&inode);
        assert_ne!(live.get(&DavQName::dav("getetag")).cloned(), Some(PropertyValue::RawXml("fake".to_string())));
        assert_ne!(live.get(&DavQName::dav("getetag")).cloned(), Some(PropertyValue::Text("fake".to_string())));

        for name in allowed {
            let key = dead_prop_xattr_key(&name);
            assert!(xattr_name_allowed(&key), "{name:?}");
            assert_eq!(parse_dead_prop_xattr_key(&key), Some(name.clone()), "{name:?}");
            let instruction = ProppatchInstruction::Set { name, value_xml: "v".to_string() };
            apply_proppatch_instruction(&mut sample_inode(), &instruction).unwrap();
        }
    }

    /// SC-43: a folder 1002 sees only through a file shared from inside it
    /// is listed and copied without its dead properties, as the Web and FUSE
    /// show it. Its owner still gets them.
    #[tokio::test]
    async fn a_folder_seen_through_its_contents_has_no_dead_properties() {
        use crate::common::inode::Permission::Read;
        use crate::common::metadata::ROOT_INODE;
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let projects = state
            .metadata
            .create_directory(ROOT_INODE, "projects", 1001, 1001, 0o700, Acl::default())
            .unwrap();
        let mut noted = (*projects).clone();
        noted
            .xattrs
            .insert(format!("{DEAD_PROP_XATTR_PREFIX}urn%3Ax|note"), b"bonus list".to_vec());
        state.metadata.save_inode(Arc::new(noted)).unwrap();
        let source = pool.join("upload");
        std::fs::write(&source, b"plan").unwrap();
        state
            .metadata
            .import_file(projects.id, "plan.txt", &source, 1001, 1001, 0o600, acl_of(&[("1002", &[Read])]), None)
            .unwrap();
        state.metadata.refresh_visibility(projects.id).unwrap();
        state
            .metadata
            .create_directory(ROOT_INODE, "mine", 1002, 1002, 0o755, Acl::default())
            .unwrap();

        let propfind = |uid: u32| {
            let state = state.clone();
            async move {
                let mut headers = dav_request_as(uid, None);
                headers.insert("depth", "0".parse().unwrap());
                let response =
                    handle_propfind(&headers, state, vec!["projects".to_string()], Bytes::new()).await;
                assert_eq!(response.status().as_u16(), 207);
                let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
                String::from_utf8(body.to_vec()).unwrap()
            }
        };
        let ghost = propfind(1002).await;
        assert!(ghost.contains("<D:href>/dav/projects/</D:href>"), "{ghost}");
        assert!(!ghost.contains("bonus list") && !ghost.contains("urn:x"), "{ghost}");
        let owner = propfind(1001).await;
        assert!(owner.contains("bonus list"), "{owner}");

        let copied = handle_copy_move(
            &dav_request_as(1002, Some("/mine/projects")),
            state.clone(),
            vec!["projects".to_string()],
            false,
        )
        .await;
        assert_eq!(copied.status(), StatusCode::CREATED);
        let mine = state.metadata.lookup(ROOT_INODE, "mine").unwrap().unwrap();
        let copy = state.metadata.lookup(mine, "projects").unwrap().unwrap();
        let copy = state.metadata.get_inode(copy).unwrap().unwrap();
        assert!(
            !copy.xattrs.keys().any(|key| key.starts_with(DEAD_PROP_XATTR_PREFIX)),
            "{:?}",
            copy.xattrs
        );
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// PA-48: a name WebDAV creates is held to the same rule as an upload.
    #[test]
    fn a_name_webdav_creates_follows_the_shared_rule() {
        let state = crate::api::test_support::test_state();
        let long = "x".repeat(256);
        for bad in ["back\\slash", "tab\there", "line\nbreak", long.as_str()] {
            let err = resolve_parent(&state, &[bad.to_string()], 0).unwrap_err();
            assert_eq!(err.status, StatusCode::BAD_REQUEST, "{bad:?}");
        }
        let (parent, name) = resolve_parent(&state, &["note.txt".to_string()], 0).unwrap();
        assert_eq!((parent.id, name.as_str()), (crate::common::metadata::ROOT_INODE, "note.txt"));
    }

    #[test]
    fn depth_header_parsing_accepts_dav_values() {
        let headers = HeaderMap::new();
        assert_eq!(parse_depth_header(&headers).unwrap(), None);

        let mut headers = HeaderMap::new();
        headers.insert("depth", "0".parse().unwrap());
        assert_eq!(parse_depth_header(&headers).unwrap(), Some(DavDepth::Zero));

        let mut headers = HeaderMap::new();
        headers.insert("depth", "1".parse().unwrap());
        assert_eq!(parse_depth_header(&headers).unwrap(), Some(DavDepth::One));

        let mut headers = HeaderMap::new();
        headers.insert("depth", "infinity".parse().unwrap());
        assert_eq!(
            parse_depth_header(&headers).unwrap(),
            Some(DavDepth::Infinity)
        );
    }

    #[test]
    fn dead_property_keys_round_trip() {
        // A local name never holds a colon (it is an NCName, SC-42), but
        // may hold what the key has to escape.
        let name = DavQName::new(Some("urn:test/ns"), "display\u{B7}name.\u{8272}");
        let key = dead_prop_xattr_key(&name);
        assert_eq!(parse_dead_prop_xattr_key(&key), Some(name));
    }

    #[test]
    fn propfind_defaults_to_allprop() {
        let mode = parse_propfind_request(None, &Bytes::new()).unwrap();
        assert!(matches!(mode, PropfindMode::AllProp { include } if include.is_empty()));
    }

    #[test]
    fn propfind_parses_include_and_propname() {
        let body = Bytes::from(
            r#"
                <propfind xmlns="DAV:">
                    <allprop>
                        <include>
                            <x:custom xmlns:x="urn:test" />
                        </include>
                    </allprop>
                </propfind>
            "#,
        );
        match parse_propfind_request(None, &body).unwrap() {
            PropfindMode::AllProp { include } => {
                assert_eq!(include, vec![DavQName::new(Some("urn:test"), "custom")]);
            }
            other => panic!("unexpected mode: {:?}", other),
        }

        let body = Bytes::from(r#"<propfind xmlns="DAV:"><propname/></propfind>"#);
        assert!(matches!(
            parse_propfind_request(None, &body).unwrap(),
            PropfindMode::PropName
        ));
    }

    #[test]
    fn propfind_accepts_utf16le_bodies_with_charset() {
        let xml = r#"<propfind xmlns="DAV:"><propname/></propfind>"#;
        let mut bytes = vec![];
        for unit in xml.encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }

        let mut headers = HeaderMap::new();
        headers.insert(
            header::CONTENT_TYPE,
            "application/xml; charset=utf-16le".parse().unwrap(),
        );

        let body = Bytes::from(bytes);
        assert!(matches!(
            parse_propfind_request(Some(&headers), &body).unwrap(),
            PropfindMode::PropName
        ));
    }

    #[test]
    fn proppatch_allows_displayname_but_not_protected_dav_properties() {
        let mut inode = sample_inode();
        let displayname = ProppatchInstruction::Set {
            name: DavQName::dav("displayname"),
            value_xml: "My File".to_string(),
        };
        apply_proppatch_instruction(&mut inode, &displayname).unwrap();
        assert!(inode
            .xattrs
            .contains_key(&dead_prop_xattr_key(&DavQName::dav("displayname"))));

        let protected = ProppatchInstruction::Set {
            name: DavQName::dav("getetag"),
            value_xml: "nope".to_string(),
        };
        assert_eq!(
            apply_proppatch_instruction(&mut inode, &protected).unwrap_err(),
            StatusCode::CONFLICT
        );
    }

    #[test]
    fn propfind_dead_property_overrides_live_displayname() {
        let mut inode = sample_inode();
        inode.xattrs.insert(
            dead_prop_xattr_key(&DavQName::dav("displayname")),
            b"Override".to_vec(),
        );
        let props = available_properties_for_inode(&inode);
        assert_eq!(
            props.get(&DavQName::dav("displayname")).cloned(),
            Some(PropertyValue::RawXml("Override".to_string()))
        );
    }

    #[test]
    fn get_and_head_responses_sandbox_active_content() {
        let inode = sample_inode();
        for status in [StatusCode::OK, StatusCode::PARTIAL_CONTENT] {
            let html = common_file_builder(&inode, status, "text/html").body(()).unwrap();
            assert_eq!(html.headers()[header::CONTENT_TYPE], "text/html");
            assert_eq!(html.headers()["Content-Security-Policy"], "sandbox");
            assert_eq!(html.headers()["X-Content-Type-Options"], "nosniff");
        }
        let svg = common_file_builder(&inode, StatusCode::OK, "image/svg+xml")
            .body(())
            .unwrap();
        assert_eq!(svg.headers()["Content-Security-Policy"], "sandbox");
        let text = common_file_builder(&inode, StatusCode::OK, "text/plain")
            .body(())
            .unwrap();
        assert!(text.headers().get("Content-Security-Policy").is_none());
    }

    fn proppatch_set(body: &str) -> Vec<ProppatchInstruction> {
        parse_proppatch_request(None, &Bytes::from(body.to_string())).unwrap()
    }

    #[test]
    fn a_property_sharing_its_namespace_with_an_attribute_stays_well_formed() {
        let instructions = proppatch_set(
            r#"<?xml version="1.0"?>
<D:propertyupdate xmlns:D="DAV:" xmlns:x="urn:a">
  <D:set><D:prop><x:tag><x:inner x:kind="1">v</x:inner></x:tag></D:prop></D:set>
</D:propertyupdate>"#,
        );
        let ProppatchInstruction::Set { value_xml, .. } = &instructions[0] else {
            panic!("expected a set");
        };
        assert!(is_well_formed_fragment(value_xml), "{value_xml}");
        let wrapped = format!("<f>{value_xml}</f>");
        let doc = Document::parse(&wrapped).unwrap();
        let inner = doc.descendants().find(|n| n.has_tag_name(("urn:a", "inner"))).unwrap();
        assert_eq!(inner.attribute(("urn:a", "kind")), Some("1"));
        assert_eq!(inner.text(), Some("v"));
    }

    #[test]
    fn oversized_or_too_many_dead_properties_are_refused() {
        let mut inode = sample_inode();
        let big = ProppatchInstruction::Set {
            name: DavQName::new(Some("urn:a"), "big"),
            value_xml: "x".repeat(DEAD_PROP_MAX_VALUE_BYTES + 1),
        };
        assert_eq!(
            apply_proppatch_instruction(&mut inode, &big),
            Err(StatusCode::INSUFFICIENT_STORAGE)
        );
        for n in 0..crate::common::inode::XATTRS_MAX_PER_INODE {
            let set = ProppatchInstruction::Set {
                name: DavQName::new(Some("urn:a"), &format!("p{n}")),
                value_xml: "v".to_string(),
            };
            apply_proppatch_instruction(&mut inode, &set).unwrap();
        }
        let one_more = ProppatchInstruction::Set {
            name: DavQName::new(Some("urn:a"), "one-more"),
            value_xml: "v".to_string(),
        };
        assert_eq!(
            apply_proppatch_instruction(&mut inode, &one_more),
            Err(StatusCode::INSUFFICIENT_STORAGE)
        );
        // Rewriting an existing property is still fine at the cap.
        let rewrite = ProppatchInstruction::Set {
            name: DavQName::new(Some("urn:a"), "p0"),
            value_xml: "w".to_string(),
        };
        assert!(apply_proppatch_instruction(&mut inode, &rewrite).is_ok());
    }

    #[test]
    fn a_malformed_stored_value_is_listed_as_text() {
        let mut inode = sample_inode();
        let name = DavQName::new(Some("urn:a"), "raw");
        inode
            .xattrs
            .insert(dead_prop_xattr_key(&name), b"<unclosed><x:y/>".to_vec());
        let props = dead_properties_for_inode(&inode);
        assert_eq!(props, vec![(name, PropertyValue::Text("<unclosed><x:y/>".to_string()))]);
    }
}

/// SE-54: COPY and MOVE put a whole tree at a new path, and a tree is as deep
/// as the paths that were allowed.
#[cfg(test)]
mod deep_tree_tests {
    use super::*;
    use crate::api::test_support::{folder_chain, test_state_with_pool};
    use crate::common::metadata::ROOT_INODE;
    use std::sync::atomic::{AtomicU64, Ordering};

    #[test]
    fn a_deep_folder_is_copied_whole_without_a_call_per_level() {
        let (state, pool) = test_state_with_pool();
        // "/c" and 1,999 more "/a" is 4,000 bytes: inside the limit.
        let chain = folder_chain(&state, ROOT_INODE, "a", 2000);
        let created = AtomicU64::new(0);

        let copy = copy_inode_to_destination(&state, chain[0], ROOT_INODE, "c", 0, true, &created)
            .unwrap_or_else(|e| panic!("{}", e.message));

        assert_eq!(created.load(Ordering::SeqCst), copy.id);
        let mut depth = 0;
        let mut cursor = copy.id;
        while let Some(next) = state.metadata.lookup(cursor, "a").unwrap() {
            depth += 1;
            cursor = next;
        }
        assert_eq!(depth, 1999);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SE-59: a COPY that would leave the disk under its free-space floor is
    /// 507, and makes no file.
    #[test]
    fn a_copy_keeps_the_free_space_floor() {
        let (state, pool) = test_state_with_pool();
        let source = pool.join("upload");
        std::fs::write(&source, b"copy me").unwrap();
        let file = state
            .metadata
            .import_file(ROOT_INODE, "a.txt", &source, 0, 0, 0o644, Acl::default(), None)
            .unwrap();
        let created = AtomicU64::new(0);
        let _floor = crate::common::disk_floor::FloorUnderForTest::set(&pool, 1 << 60);

        let Err(error) = copy_inode_to_destination(&state, file.id, ROOT_INODE, "b.txt", 0, true, &created) else {
            panic!("a copy past the floor is refused");
        };

        assert_eq!(error.status, StatusCode::INSUFFICIENT_STORAGE, "{}", error.message);
        assert_eq!(created.load(Ordering::SeqCst), 0);
        assert!(state.metadata.lookup(ROOT_INODE, "b.txt").unwrap().is_none());
        let _ = std::fs::remove_dir_all(&pool);
    }

    #[test]
    fn a_copy_that_would_pass_the_path_limit_makes_nothing() {
        let (state, pool) = test_state_with_pool();
        let chain = folder_chain(&state, ROOT_INODE, "a", 2000);
        let bottom = *folder_chain(&state, ROOT_INODE, "b", 1000).last().unwrap();
        let created = AtomicU64::new(0);

        let Err(error) = copy_inode_to_destination(&state, chain[0], bottom, "a", 0, true, &created) else {
            panic!("a copy past the limit is refused");
        };

        assert_eq!(error.status, StatusCode::BAD_REQUEST, "{}", error.message);
        assert_eq!(created.load(Ordering::SeqCst), 0);
        assert!(state.metadata.readdir(bottom).unwrap().is_empty());
        // The folder alone, without its children, is a short path.
        let shallow = AtomicU64::new(0);
        assert!(copy_inode_to_destination(&state, chain[0], bottom, "a", 0, false, &shallow).is_ok());
        assert_ne!(shallow.load(Ordering::SeqCst), 0);
        let _ = std::fs::remove_dir_all(&pool);
    }

    #[test]
    fn a_move_that_would_pass_the_path_limit_is_refused() {
        let (state, pool) = test_state_with_pool();
        let chain = folder_chain(&state, ROOT_INODE, "a", 2000);
        let bottom = *folder_chain(&state, ROOT_INODE, "b", 1000).last().unwrap();
        let source = state.metadata.get_inode(chain[0]).unwrap().unwrap();

        let Err(error) = move_inode_to_destination(&state, &source, (ROOT_INODE, "a"), bottom, "a", 0) else {
            panic!("a move past the limit is refused");
        };

        assert_eq!(error.status, StatusCode::BAD_REQUEST, "{}", error.message);
        assert_eq!(state.metadata.lookup(ROOT_INODE, "a").unwrap(), Some(chain[0]));
        assert!(state.metadata.readdir(bottom).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&pool);
    }
}
