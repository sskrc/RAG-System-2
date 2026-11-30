//! What a request says: its body's charset and XML (held to a depth), the
//! `Depth` and `Prefer` headers, and the PROPFIND and PROPPATCH bodies.

use super::*;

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

pub(super) fn parse_depth_header(headers: &HeaderMap) -> Result<Option<DavDepth>, DavError> {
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

pub(super) fn prefer_contains(headers: &HeaderMap, token: &str) -> bool {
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

pub(super) fn parse_propfind_request(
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

pub(super) fn parse_proppatch_request(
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
