//! A mail archive as a tree of folders and a table of messages: an Outlook
//! data file (`.pst`, `.ost`) or Outlook for Mac's export (`.olm`, a zip of
//! XML). Not an archive of files, so it does not take the listing's shape;
//! the server answers with this (`common::parse_run`, the command
//! `mail-archive`) and the page draws it.
//!
//! The body is shown as text: an HTML body is reduced to its text here,
//! never passed on as markup. An attachment is a name and a size.

mod pst;

use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::Read;

/// The most messages an answer carries; `total_messages` says how many there are.
const MESSAGES_MAX: usize = 2_000;
/// The characters of a body kept for the preview.
const PREVIEW_CHARS: usize = 1_500;

#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub struct MailFolder {
    pub id: u32,
    pub parent: Option<u32>,
    pub name: String,
    pub messages: u32,
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub struct MailAttachment {
    pub name: String,
    pub size: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub struct MailMessage {
    pub folder: u32,
    pub subject: String,
    pub from: String,
    pub to: String,
    pub date: Option<String>,
    pub preview: String,
    pub attachments: Vec<MailAttachment>,
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub struct MailArchive {
    /// `pst` or `olm`.
    pub kind: String,
    pub folders: Vec<MailFolder>,
    pub messages: Vec<MailMessage>,
    pub total_messages: u64,
    /// Messages were left out to keep the answer small.
    #[serde(skip_serializing_if = "std::ops::Not::not", default)]
    pub truncated: bool,
}

/// The text of an HTML body: tags and the content of `script` and `style` left out, the common
/// entities decoded, blocks and line breaks as newlines.
pub fn html_text(html: &str) -> String {
    let mut out = String::new();
    let mut rest = html;
    let mut skipping: Option<&str> = None;
    while let Some(open) = rest.find('<') {
        if skipping.is_none() {
            out.push_str(&decode_entities(&rest[..open]));
        }
        rest = &rest[open + 1..];
        let Some(close) = rest.find('>') else { break };
        let tag = rest[..close].trim().to_ascii_lowercase();
        rest = &rest[close + 1..];
        let name = tag.trim_start_matches('/').split(|c: char| c.is_whitespace() || c == '/').next().unwrap_or("");
        match (skipping, tag.starts_with('/')) {
            (Some(inside), true) if name == inside => skipping = None,
            (None, false) if name == "script" || name == "style" => skipping = Some(if name == "script" { "script" } else { "style" }),
            (None, _) if matches!(name, "br" | "p" | "div" | "tr" | "li" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6") => out.push('\n'),
            _ => {}
        }
    }
    if skipping.is_none() {
        out.push_str(&decode_entities(rest));
    }
    // Runs of blank lines and spaces are one.
    let mut lines: Vec<String> = Vec::new();
    for line in out.lines() {
        let line = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if line.is_empty() && lines.last().is_none_or(String::is_empty) {
            continue;
        }
        lines.push(line);
    }
    lines.join("\n").trim().to_string()
}

fn decode_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let end = rest.find(';').filter(|end| *end <= 10);
        let decoded = end.and_then(|end| match &rest[1..end] {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            "nbsp" => Some(' '),
            entity => entity
                .strip_prefix('#')
                .and_then(|number| match number.strip_prefix(['x', 'X']) {
                    Some(hex) => u32::from_str_radix(hex, 16).ok(),
                    None => number.parse().ok(),
                })
                .and_then(char::from_u32),
        });
        match (decoded, end) {
            (Some(character), Some(end)) => {
                out.push(character);
                rest = &rest[end + 1..];
            }
            _ => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// The folders and messages of the mail archive `file`; `kind` is `pst` or `olm`, and
/// `limit` the most that one XML message or stream may be.
pub fn read(mut file: File, kind: &str, limit: u64) -> Result<MailArchive, String> {
    match kind {
        "pst" | "ost" => pst::read(&mut file, MESSAGES_MAX, PREVIEW_CHARS),
        "olm" => read_olm(file, limit),
        other => Err(format!("no such mail archive: {other}")),
    }
}

fn attribute<'a>(node: roxmltree::Node<'a, 'a>, name: &str) -> &'a str {
    node.attribute(name).unwrap_or("")
}

/// `Name <address>` of the first address of an `OPF…Addresses` element, all of them for `to`.
fn addresses(email: roxmltree::Node<'_, '_>, tag: &str) -> String {
    let Some(list) = email.children().find(|child| child.has_tag_name(tag)) else { return String::new() };
    list.children()
        .filter(|child| child.has_tag_name("emailAddress"))
        .map(|address| {
            let (name, mail) = (attribute(address, "OPFContactEmailAddressName"), attribute(address, "OPFContactEmailAddressAddress"));
            match (name.is_empty(), mail.is_empty()) {
                (false, false) => format!("{name} <{mail}>"),
                (true, false) => mail.to_string(),
                _ => name.to_string(),
            }
        })
        .collect::<Vec<_>>()
        .join(", ")
}

fn read_olm(file: File, limit: u64) -> Result<MailArchive, String> {
    const MARK: &str = "com.microsoft.__Messages/";
    let mut zip = crate::common::zip_open::open(file)?;
    let mut names: Vec<(usize, String)> = Vec::new();
    for index in 0..zip.len().min(500_000) {
        if let Ok(entry) = zip.by_index_raw(index) {
            let name = String::from_utf8_lossy(entry.name_raw()).into_owned();
            if name.contains(MARK) && name.ends_with(".xml") && !entry.is_dir() {
                names.push((index, name));
            }
        }
    }
    names.sort_by(|left, right| left.1.cmp(&right.1));
    let mut folder_ids: std::collections::HashMap<String, u32> = std::collections::HashMap::new();
    let mut folders: Vec<MailFolder> = Vec::new();
    let mut messages = Vec::new();
    let mut total = 0u64;
    let mut read_total = 0u64;
    for (index, name) in names {
        let inside = name.rsplit(MARK).next().unwrap_or("");
        let folder_path = inside.rsplit_once('/').map(|(folder, _)| folder).unwrap_or("");
        // Each level of the folder path is a folder, made when first met.
        let mut parent: Option<u32> = None;
        let mut path = String::new();
        let mut folder = 0;
        for part in folder_path.split('/').filter(|part| !part.is_empty()) {
            path = if path.is_empty() { part.to_string() } else { format!("{path}/{part}") };
            let known = folder_ids.len() as u32 + 1;
            let id = *folder_ids.entry(path.clone()).or_insert_with(|| {
                folders.push(MailFolder { id: known, parent, name: part.to_string(), messages: 0 });
                known
            });
            parent = Some(id);
            folder = id;
        }
        if folder == 0 {
            // A message with no folder gets one of its own.
            let id = *folder_ids.entry(String::new()).or_insert_with(|| {
                folders.push(MailFolder { id: 1_000_000, parent: None, name: "(no folder)".to_string(), messages: 0 });
                1_000_000
            });
            folder = id;
        }
        let Ok(entry) = zip.by_index(index) else { continue };
        let mut xml = String::new();
        if entry.take(limit.min(16 * 1024 * 1024) + 1).read_to_string(&mut xml).is_err() || xml.len() as u64 > limit.min(16 * 1024 * 1024) {
            continue;
        }
        read_total += xml.len() as u64;
        let options = roxmltree::ParsingOptions { allow_dtd: false, nodes_limit: 1_000_000, ..Default::default() };
        let Ok(document) = roxmltree::Document::parse_with_options(&xml, options) else { continue };
        for email in document.descendants().filter(|node| node.has_tag_name("email")) {
            total += 1;
            if let Some(entry) = folders.iter_mut().find(|candidate| candidate.id == folder) {
                entry.messages += 1;
            }
            if messages.len() >= MESSAGES_MAX {
                continue;
            }
            let field = |tag: &str| email.children().find(|child| child.has_tag_name(tag)).and_then(|child| child.text()).unwrap_or("").to_string();
            let body = match field("OPFMessageCopyBody") {
                text if !text.trim().is_empty() => text,
                _ => html_text(&field("OPFMessageCopyHTMLBody")),
            };
            let date = Some(field("OPFMessageCopySentTime")).filter(|text| !text.is_empty()).or_else(|| Some(field("OPFMessageCopyReceivedTime")).filter(|text| !text.is_empty()));
            let attachments = email
                .descendants()
                .filter(|node| node.has_tag_name("messageAttachment"))
                .map(|attachment| MailAttachment {
                    name: attribute(attachment, "OPFAttachmentName").to_string(),
                    size: zip.index_for_name(attribute(attachment, "OPFAttachmentURL")).and_then(|at| zip.by_index_raw(at).ok().map(|entry| entry.size())),
                })
                .collect();
            messages.push(MailMessage {
                folder,
                subject: field("OPFMessageCopySubject"),
                from: addresses(email, "OPFMessageCopyFromAddresses"),
                to: addresses(email, "OPFMessageCopyToAddresses"),
                date,
                preview: body.trim().chars().take(PREVIEW_CHARS).collect(),
                attachments,
            });
        }
        if read_total > 512 * 1024 * 1024 {
            break;
        }
    }
    Ok(MailArchive { kind: "olm".to_string(), folders, messages, total_messages: total, truncated: total > MESSAGES_MAX as u64 })
}
