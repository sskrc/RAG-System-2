use crate::common::dead_props::{
    dead_prop_xattr_key, dead_property_name_allowed, parse_dead_prop_xattr_key, DavQName, DAV_NS, XML_NS,
};
use crate::fsops::staging::{Cap, Staged};
use crate::fsops::Origin;
use super::util::AuthUid;
use crate::services::access::check_visible;
use crate::common::inode::{FileKind, Inode};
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

mod content;
mod copy_move;
mod dispatch;
mod mkcol_delete;
mod propfind;
mod proppatch;
mod request;
mod resolve;
mod xml;

pub use dispatch::handle;
pub(crate) use dispatch::options_response;
use dispatch::{empty_response, refused};
use content::*;
use copy_move::*;
use mkcol_delete::*;
use propfind::*;
use proppatch::*;
use request::*;
use resolve::*;
use xml::*;

const DAV_ALLOW: &str = "OPTIONS, PROPFIND, PROPPATCH, GET, HEAD, PUT, MKCOL, DELETE, MOVE, COPY";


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


/// Text and attribute values for the multistatus (`xml_text::escape`).
use crate::common::xml_text::escape as xml_escape;


/// Bodies other than PUT's are XML (PROPFIND, PROPPATCH, LOCK): read whole,
/// up to this much.
pub(crate) const XML_BODY_LIMIT: usize = 1024 * 1024;

#[cfg(test)]
mod tests;

/// SE-54: COPY and MOVE put a whole tree at a new path, and a tree is as deep
/// as the paths that were allowed.
#[cfg(test)]
mod deep_tree_tests;
