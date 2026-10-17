//! WebDAV's dead properties, as they are kept: one xattr each, named
//! `user.webdav.prop.<namespace>|<local name>` (both percent-encoded). WebDAV
//! (PROPPATCH, PROPFIND) and the mount (FUSE and SMB set xattrs) read and
//! write the same names, so which names are properties, and which of those
//! may be set, is decided here once.

pub const DAV_NS: &str = "DAV:";
pub const XML_NS: &str = "http://www.w3.org/XML/1998/namespace";
/// The namespace `xmlns` stands in: Namespaces in XML forbids binding any
/// prefix to it, so an element in it cannot be written.
pub const XMLNS_NS: &str = "http://www.w3.org/2000/xmlns/";
pub const DEAD_PROP_XATTR_PREFIX: &str = "user.webdav.prop.";

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct DavQName {
    pub namespace: Option<String>,
    pub local_name: String,
}

impl DavQName {
    pub fn new(namespace: Option<&str>, local_name: &str) -> Self {
        Self {
            namespace: namespace.map(|value| value.to_string()),
            local_name: local_name.to_string(),
        }
    }

    pub fn dav(local_name: &str) -> Self {
        Self::new(Some(DAV_NS), local_name)
    }
}

/// A character XML 1.0 allows in a document (Char, production 2). The rest of
/// the control characters, U+FFFE and U+FFFF make a conforming parser refuse
/// the whole document (security-review-fixes-2026-10-12.md SE-75).
pub fn is_xml_char(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\r' | '\u{20}'..='\u{D7FF}' | '\u{E000}'..='\u{FFFD}' | '\u{10000}'..='\u{10FFFF}')
}

pub fn dead_prop_xattr_key(name: &DavQName) -> String {
    let namespace = name.namespace.as_deref().unwrap_or("");
    format!(
        "{}{}|{}",
        DEAD_PROP_XATTR_PREFIX,
        crate::common::encoding::percent_encode_component(namespace),
        crate::common::encoding::percent_encode_component(&name.local_name)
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
/// checks namespaces (security-review-fixes-2026-10-10.md SD-57). One table for
/// both doors, so they cannot drift.
pub fn dead_property_name_allowed(name: &DavQName) -> bool {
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
/// (security-review-fixes-2026-10-07.md SC-42). Anything else is not listed, and
/// neither is a name PROPPATCH would refuse (SD-57), which one set before
/// then is not shown either.
pub fn parse_dead_prop_xattr_key(key: &str) -> Option<DavQName> {
    let raw = key.strip_prefix(DEAD_PROP_XATTR_PREFIX)?;
    let (namespace, local_name) = raw.split_once('|')?;
    let namespace = crate::common::encoding::percent_decode(namespace)?;
    let local_name = crate::common::encoding::percent_decode(local_name)?;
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
pub fn xattr_name_allowed(name: &str) -> bool {
    !name.starts_with(DEAD_PROP_XATTR_PREFIX) || parse_dead_prop_xattr_key(name).is_some()
}
