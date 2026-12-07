//! An OCI image layout in a tar (`.oci`, `skopeo copy ... oci-archive:`): a
//! tar whose `index.json` names manifests, whose manifests name a config and
//! the layers, all stored as `blobs/<algorithm>/<hex>`. It is listed as the
//! tar it is, except that the blobs the manifests name are shown by what they
//! are (`layers/01-3a5f1c2b9d4e.tar.gz`, `config/<hex>.json`), so a reader can
//! tell the layers from one another. The layers themselves are not opened.

use super::{walk_tar, Cut, Item, Visit};
use serde_json::Value;
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

/// The most one small blob (index, manifest, config) read, and all of them.
const SMALL_MAX: u64 = 1024 * 1024;
const SMALL_TOTAL: usize = 32 * 1024 * 1024;
/// The most manifests followed, and layers named.
const MANIFESTS_MAX: usize = 64;
const LAYERS_MAX: usize = 4096;

/// The tar path of the blob a digest (`sha256:…`) names.
fn blob_path(digest: &str) -> Option<String> {
    let (algorithm, hex) = digest.split_once(':')?;
    let plain = |text: &str| !text.is_empty() && text.len() <= 128 && text.chars().all(|c| c.is_ascii_alphanumeric());
    (plain(algorithm) && plain(hex)).then(|| format!("blobs/{algorithm}/{hex}"))
}

fn short(digest: &str) -> String {
    digest.split_once(':').map_or(digest, |(_, hex)| hex).chars().take(12).collect()
}

fn layer_suffix(media_type: &str) -> &'static str {
    if media_type.contains("zstd") {
        ".tar.zst"
    } else if media_type.contains("gzip") {
        ".tar.gz"
    } else {
        ".tar"
    }
}

/// `index.json` and the blobs small enough to be a manifest or a config.
fn gather(file: &mut File) -> Result<HashMap<String, Vec<u8>>, String> {
    let mut small: HashMap<String, Vec<u8>> = HashMap::new();
    let mut total = 0usize;
    let mut archive = tar::Archive::new(&mut *file);
    for entry in archive.entries_with_seek().map_err(super::io_text)? {
        let mut entry = entry.map_err(|error| error.to_string())?;
        let name = String::from_utf8_lossy(&entry.path_bytes()).into_owned();
        let name = super::normalize(&name).to_string();
        if (name == "index.json" || name.starts_with("blobs/")) && entry.size() <= SMALL_MAX && total + (entry.size() as usize) <= SMALL_TOTAL {
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).map_err(super::io_text)?;
            total += bytes.len();
            small.insert(name, bytes);
        }
    }
    Ok(small)
}

/// What the manifests name: the shown name of each blob.
fn name_blobs(small: &HashMap<String, Vec<u8>>) -> HashMap<String, String> {
    let mut names: HashMap<String, String> = HashMap::new();
    let Some(index) = small.get("index.json").and_then(|bytes| serde_json::from_slice::<Value>(bytes).ok()) else { return names };
    // The manifests to read, with how deep an index of indexes went.
    let mut pending: Vec<(Value, usize)> = index["manifests"].as_array().map(|list| list.iter().cloned().map(|item| (item, 0)).collect()).unwrap_or_default();
    pending.reverse();
    let (mut images, mut layers) = (0usize, 0usize);
    let mut manifest_count = 0usize;
    while let Some((descriptor, depth)) = pending.pop() {
        manifest_count += 1;
        if manifest_count > MANIFESTS_MAX {
            break;
        }
        let Some(digest) = descriptor["digest"].as_str() else { continue };
        let Some(path) = blob_path(digest) else { continue };
        names.entry(path.clone()).or_insert_with(|| format!("manifests/{}.json", short(digest)));
        let Some(manifest) = small.get(&path).and_then(|bytes| serde_json::from_slice::<Value>(bytes).ok()) else { continue };
        if let Some(children) = manifest["manifests"].as_array() {
            if depth < 2 {
                for child in children.iter().rev() {
                    pending.push((child.clone(), depth + 1));
                }
            }
            continue;
        }
        images += 1;
        // More than one image: each in its own folder.
        let prefix = if index["manifests"].as_array().is_some_and(|list| list.len() > 1) { format!("image{images}/") } else { String::new() };
        if let Some(config) = manifest["config"]["digest"].as_str().and_then(|digest| blob_path(digest).map(|path| (path, short(digest)))) {
            names.entry(config.0).or_insert_with(|| format!("{prefix}config/{}.json", config.1));
        }
        for (position, layer) in manifest["layers"].as_array().into_iter().flatten().enumerate() {
            layers += 1;
            if layers > LAYERS_MAX {
                break;
            }
            let Some(digest) = layer["digest"].as_str() else { continue };
            let Some(path) = blob_path(digest) else { continue };
            let suffix = layer_suffix(layer["mediaType"].as_str().unwrap_or(""));
            names.entry(path).or_insert_with(|| format!("{prefix}layers/{:02}-{}{suffix}", position + 1, short(digest)));
        }
    }
    names
}

/// Every entry of the layout, the blobs under the names the manifests give them.
pub(super) fn walk_oci(file: &mut File, cut: &Cut, visit: Visit) -> Result<(), String> {
    file.seek(SeekFrom::Start(0)).map_err(super::io_text)?;
    let small = gather(file)?;
    let names = name_blobs(&small);
    drop(small);
    file.seek(SeekFrom::Start(0)).map_err(super::io_text)?;
    let mut archive = tar::Archive::new(&mut *file);
    let mut renamed = |item: &Item, entry: &mut dyn Read| {
        let name = names.get(&item.name).cloned().unwrap_or_else(|| item.name.clone());
        visit(&Item { name, size: item.size, is_dir: item.is_dir, last_modified: item.last_modified.clone() }, entry)
    };
    walk_tar(archive.entries_with_seek().map_err(super::io_text)?, cut, &mut renamed)
}
