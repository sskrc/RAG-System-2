//! The XML of the answers: the status line of a `propstat`, namespace
//! prefixes, and a request's XML written back out as well-formed markup.

use super::*;

pub(super) fn dav_status_line(status: StatusCode) -> &'static str {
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
/// Whether a parsed fragment holds a processing instruction whose target is
/// `xml` in any case: the one name XML reserves, and one a conforming parser
/// refuses anywhere but the first bytes of a document. roxmltree takes all
/// but `<?xml ` (SE-75), so a value with one was written into the multistatus
/// as markup.
pub(super) fn has_reserved_pi(doc: &Document<'_>) -> bool {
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

pub(super) fn qname_from_node(node: Node<'_, '_>) -> DavQName {
    let tag_name = node.tag_name();
    DavQName::new(tag_name.namespace(), tag_name.name())
}

pub(super) fn qname_to_xml_name(qname: &DavQName) -> (Option<String>, String) {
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

pub(super) fn serialize_xml_fragment(node: Node<'_, '_>) -> String {
    let mut out = String::new();
    for child in node.children() {
        serialize_xml_node(child, &mut out);
    }
    out
}
