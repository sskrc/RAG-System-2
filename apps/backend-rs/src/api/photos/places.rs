//! Camera and place facets, including Nominatim reverse geocoding.
//!
//! Split out of the former single `api/photos.rs` (5,364 lines).

use crate::api::error::AppError;
use super::*;

pub(crate) const NOMINATIM_USER_AGENT: &str = "RAG-System photo places reverse geocoder";

/// Where reverse geocoding may send a photo's coordinates, or `None` when it
/// may not: the external services setting's master switch (`enabled`), its
/// own switch (`services.geocoding`) and URL (`geocodingUrl`), the same
/// three a viewer's call out answers to. The coordinates of every user's
/// photos went to the public nominatim.openstreetmap.org with nothing to
/// stop it short of turning the photo explorer off, and the closed-network
/// switch reached only the browser (security-review-fixes-2026-10-06.md SR-85).
///
/// A missing key keeps the default (on, at OpenStreetMap), as it does for
/// the viewers; a blanked URL turns it off. A setting that is not a JSON
/// object sends nothing: unlike a viewer, this runs without anyone asking.
pub(crate) fn reverse_geocoding_endpoint(external_services: &str) -> Option<String> {
    let trimmed = external_services.trim();
    let parsed: serde_json::Value = if trimmed.is_empty() {
        serde_json::from_str(&crate::common::config::default_external_services_json()).ok()?
    } else {
        serde_json::from_str(trimmed).ok()?
    };
    let settings = parsed.as_object()?;
    if settings.get("enabled").and_then(serde_json::Value::as_bool) == Some(false) {
        return None;
    }
    let switched_off = settings
        .get("services")
        .and_then(|services| services.get("geocoding"))
        .and_then(serde_json::Value::as_bool)
        == Some(false);
    if switched_off {
        return None;
    }
    let url = match settings.get("geocodingUrl") {
        Some(serde_json::Value::String(url)) => url.trim().to_string(),
        Some(_) => return None,
        None => crate::common::config::DEFAULT_GEOCODING_URL.to_string(),
    };
    let parsed_url = reqwest::Url::parse(&url).ok()?;
    matches!(parsed_url.scheme(), "http" | "https").then_some(url)
}

/// The geocoder for this moment's settings (see [`reverse_geocoding_endpoint`]).
pub(crate) fn configured_reverse_geocoder(state: &crate::api::ApiState) -> Option<String> {
    reverse_geocoding_endpoint(&crate::api::config::resolve_app_config(state).external_services)
}

/// A coordinate as it is sent: five decimals, about a metre, which is all a
/// building-level lookup uses. The stored value has six or more.
pub(crate) fn coordinate_for_geocoder(value: f64) -> String {
    format!("{value:.5}")
}

pub(crate) static NOMINATIM_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
pub(crate) static PLACE_GEOCODE_CACHE: OnceLock<Mutex<HashMap<String, PhotoGeocodeMetadata>>> =
    OnceLock::new();
pub(crate) static PLACE_LABEL_INFLIGHT: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
pub(crate) static PLACE_LABEL_CACHE_HYDRATED: OnceLock<()> = OnceLock::new();
pub(crate) static NOMINATIM_SERIAL_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

#[derive(Debug, Deserialize)]
pub(crate) struct NominatimReverseResponse {
    #[serde(default)]
    pub(crate) name: Option<String>,
    #[serde(default)]
    pub(crate) category: Option<String>,
    #[serde(default)]
    pub(crate) display_name: Option<String>,
    #[serde(default)]
    pub(crate) address: HashMap<String, String>,
}

pub async fn list_camera_options(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
    Query(query): Query<ListCameraOptionsQuery>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let needle = query
        .q
        .as_deref()
        .map(|value| value.trim().to_ascii_lowercase())
        .filter(|value| !value.is_empty());

    // SQL groups by the raw (make, model); this loop only merges the handful of
    // distinct cameras, instead of walking every asset and calling `get_inode`
    // on each. The `index_uid` filter already applies the
    // per-user index rules, which is the other half of
    // `asset_visible_in_photo_index`, so the SQL predicate covers both.
    let grouped = match state
        .photo_store
        .group_catalog_cameras(
            Some(uid),
            asset_visibility_filter(&state, uid),
            &CatalogScope::Everything,
        )
    {
        Ok(grouped) => grouped,
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };
    let mut camera_counts: Vec<(Option<String>, Option<String>, i64)> = grouped.rows;
    // Assets whose inode belongs to another backend are counted the old way.
    for asset in &grouped.foreign {
        if asset_visible_in_photo_index(&state, asset, uid) {
            camera_counts.push((asset.camera_make.clone(), asset.camera_model.clone(), 1));
        }
    }

    #[derive(Debug)]
    struct CameraOptionAccumulator {
        key: String,
        label: String,
        search_text: String,
        asset_count: i64,
    }

    let mut options: BTreeMap<String, CameraOptionAccumulator> = BTreeMap::new();
    for (raw_make, raw_model, count) in camera_counts {
        let make = normalize_camera_text(raw_make.as_deref());
        let model = normalize_camera_text(raw_model.as_deref());
        if make.is_none() && model.is_none() {
            continue;
        }

        let label = model.clone().or_else(|| make.clone()).unwrap_or_default();
        let search_text = camera_option_search_text(&label, make.as_deref(), model.as_deref());
        if let Some(needle) = &needle {
            if !search_text.to_ascii_lowercase().contains(needle) {
                continue;
            }
        }

        let key = format!(
            "{}|{}",
            make.as_deref().unwrap_or("").to_ascii_lowercase(),
            model.as_deref().unwrap_or("").to_ascii_lowercase(),
        );
        let entry = options
            .entry(key.clone())
            .or_insert_with(|| CameraOptionAccumulator {
                key,
                label: label.clone(),
                search_text: search_text.clone(),
                asset_count: 0,
            });
        entry.asset_count += count;
    }

    let mut responses = options
        .into_values()
        .map(|entry| PhotoCameraOptionResponse {
            key: entry.key,
            label: entry.label,
            search_text: entry.search_text,
            asset_count: entry.asset_count,
        })
        .collect::<Vec<_>>();
    responses.sort_by(|left, right| {
        left.label
            .to_ascii_lowercase()
            .cmp(&right.label.to_ascii_lowercase())
    });

    (StatusCode::OK, Json(responses)).into_response()
}

pub(crate) const MAX_GEO_ASSETS: usize = 20_000;

pub async fn list_place_options(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    // Unlike the camera list this cannot become a GROUP BY: it picks a cover
    // asset per place, averages GPS and builds the geo-asset list, all of which
    // need the rows. What it no longer does is one `get_inode` per row — the
    // visibility check is a SQL predicate now.
    let catalog = match state
        .photo_store
        .list_assets_for_index_catalog_visible(
            Some(uid),
            asset_visibility_filter(&state, uid),
            &CatalogScope::Everything,
        )
    {
        Ok(catalog) => catalog,
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };
    // Assets whose inode belongs to another backend still go the old way.
    let assets = catalog.rows.into_iter().chain(
        catalog
            .foreign
            .into_iter()
            .filter(|asset| asset_visible_in_photo_index(&state, asset, uid)),
    );
    let response = place_options(
        &state,
        assets,
        |asset| format!("/api/fs/files/{}/thumbnail", asset.file_uuid),
        asset_response,
    );
    (StatusCode::OK, Json(response)).into_response()
}

/// The places and the map points of `assets`: what the places tab and the
/// map area picker read. `thumbnail_url` and `cover` address an asset the
/// way the caller reads assets, so the owner's gallery and a shared one
/// answer from the same code; a share used to have no places at all, and
/// its map picker's request was a 404 (AR-24).
pub(crate) fn place_options<C>(
    state: &Arc<crate::api::ApiState>,
    assets: impl Iterator<Item = PhotoAsset>,
    thumbnail_url: impl Fn(&PhotoAsset) -> String,
    cover: impl Fn(PhotoAsset) -> C,
) -> PhotoPlacesResponse<C> {
    struct PlaceAccumulator {
        label: String,
        raw_labels: std::collections::BTreeSet<String>,
        asset_count: i64,
        lat_sum: f64,
        lon_sum: f64,
        gps_count: i64,
        date_from: Option<String>,
        date_to: Option<String>,
        cover: PhotoAsset,
        cover_time: (String, i64),
    }

    fn asset_sort_time(asset: &PhotoAsset) -> (String, i64) {
        (
            asset.captured_at.clone().unwrap_or_default(),
            asset.modified_at.unwrap_or(0),
        )
    }

    hydrate_place_label_cache(&state.photo_store);

    let mut places: BTreeMap<String, PlaceAccumulator> = BTreeMap::new();
    let mut geo_assets: Vec<PhotoGeoAssetResponse> = Vec::new();
    let mut geo_asset_total: i64 = 0;
    let mut pending_geocode: HashSet<String> = HashSet::new();
    // Off, a missing name is not "pending": nothing will resolve it (SR-85).
    let geocoder = configured_reverse_geocoder(state);

    for asset in assets {
        let gps = asset
            .gps_lat
            .zip(asset.gps_lon)
            .filter(|(lat, lon)| lat.is_finite() && lon.is_finite());
        let cached_geocode = gps.and_then(|(lat, lon)| {
            let cache_key = geocode_cache_key(lat, lon);
            let cached = place_geocode_cache()
                .lock()
                .ok()
                .and_then(|cache| cache.get(&cache_key).cloned());
            if let (None, Some(geocoder)) = (&cached, &geocoder) {
                pending_geocode.insert(cache_key.clone());
                spawn_place_label_warmup(state.clone(), geocoder.clone(), cache_key, lat, lon);
            }
            cached
        });
        let raw_label = normalize_camera_text(asset.place_label.as_deref());
        let geocoded_label = cached_geocode
            .as_ref()
            .and_then(|metadata| metadata.place_label.clone());
        let label = match raw_label {
            Some(ref label) if !coordinate_like_place_label(label) => Some(label.clone()),
            Some(label) => geocoded_label.clone().or(Some(label)),
            None => geocoded_label.clone(),
        };

        if let Some((lat, lon)) = gps {
            geo_asset_total += 1;
            if geo_assets.len() < MAX_GEO_ASSETS {
                geo_assets.push(PhotoGeoAssetResponse {
                    id: asset.id,
                    lat,
                    lon,
                    media_type: asset.media_type.clone(),
                    captured_at: asset.captured_at.clone(),
                    place_label: geocoded_label.or(asset.place_label.clone()),
                    thumbnail_url: thumbnail_url(&asset),
                });
            }
        }

        let Some(label) = label else {
            continue;
        };
        let key = label.to_lowercase();
        let captured = asset.captured_at.clone().filter(|value| !value.is_empty());
        let time = asset_sort_time(&asset);
        let entry = places.entry(key).or_insert_with(|| PlaceAccumulator {
            label: label.clone(),
            raw_labels: std::collections::BTreeSet::new(),
            asset_count: 0,
            lat_sum: 0.0,
            lon_sum: 0.0,
            gps_count: 0,
            date_from: None,
            date_to: None,
            cover: asset.clone(),
            cover_time: time.clone(),
        });
        entry.raw_labels.insert(label);
        entry.asset_count += 1;
        if let (Some(lat), Some(lon)) = (asset.gps_lat, asset.gps_lon) {
            if lat.is_finite() && lon.is_finite() {
                entry.lat_sum += lat;
                entry.lon_sum += lon;
                entry.gps_count += 1;
            }
        }
        if let Some(captured) = captured {
            if entry
                .date_from
                .as_deref()
                .map(|current| captured.as_str() < current)
                .unwrap_or(true)
            {
                entry.date_from = Some(captured.clone());
            }
            if entry
                .date_to
                .as_deref()
                .map(|current| captured.as_str() > current)
                .unwrap_or(true)
            {
                entry.date_to = Some(captured);
            }
        }
        if time > entry.cover_time {
            entry.cover_time = time;
            entry.cover = asset;
        }
    }

    let mut responses = Vec::with_capacity(places.len());
    for (key, entry) in places {
        let lat = (entry.gps_count > 0).then(|| entry.lat_sum / entry.gps_count as f64);
        let lon = (entry.gps_count > 0).then(|| entry.lon_sum / entry.gps_count as f64);
        let raw_labels: Vec<String> = entry.raw_labels.into_iter().collect();
        responses.push(PhotoPlaceOptionResponse {
            key,
            label: raw_labels
                .first()
                .cloned()
                .unwrap_or_else(|| entry.label.clone()),
            display_label: entry.label,
            labels: raw_labels,
            asset_count: entry.asset_count,
            lat,
            lon,
            date_from: entry.date_from,
            date_to: entry.date_to,
            cover: Some(cover(entry.cover)),
        });
    }
    responses.sort_by(|left, right| {
        right
            .asset_count
            .cmp(&left.asset_count)
            .then_with(|| {
                left.display_label
                    .to_lowercase()
                    .cmp(&right.display_label.to_lowercase())
            })
            .then_with(|| left.label.to_lowercase().cmp(&right.label.to_lowercase()))
    });

    PhotoPlacesResponse {
        places: responses,
        geo_assets,
        geo_asset_total,
        pending_geocode: pending_geocode.len() as i64,
    }
}


pub(crate) fn normalize_camera_text(value: Option<&str>) -> Option<String> {
    let text = value
        .map(|value| value.split_whitespace().collect::<Vec<_>>().join(" "))
        .unwrap_or_default();
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

pub(crate) fn camera_option_search_text(
    label: &str,
    make: Option<&str>,
    model: Option<&str>,
) -> String {
    let mut values = vec![label.trim().to_string()];
    if let Some(make) = make {
        let make = make.trim();
        if !make.is_empty() {
            values.push(make.to_string());
        }
    }
    if let Some(model) = model {
        let model = model.trim();
        if !model.is_empty() {
            values.push(model.to_string());
        }
    }
    values
        .into_iter()
        .flat_map(|value| {
            value
                .split_whitespace()
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

pub(crate) fn place_geocode_cache() -> &'static Mutex<HashMap<String, PhotoGeocodeMetadata>> {
    PLACE_GEOCODE_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn nominatim_client() -> &'static reqwest::Client {
    NOMINATIM_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(NOMINATIM_USER_AGENT)
            .timeout(Duration::from_secs(5))
            .build()
            .expect("failed to build Nominatim client")
    })
}

pub(crate) fn coordinate_like_place_label(value: &str) -> bool {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return false;
    }

    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("gpsposition") || lower.contains("iso6709") || lower.contains("deg") {
        return true;
    }
    let sign_count = trimmed.chars().filter(|ch| matches!(ch, '+' | '-')).count();
    if sign_count >= 2 && !trimmed.chars().any(|ch| ch.is_ascii_alphabetic()) {
        return true;
    }
    if trimmed.contains('°')
        || trimmed.contains('º')
        || trimmed.contains('′')
        || trimmed.contains('″')
    {
        return true;
    }

    let has_digit = trimmed.chars().any(|ch| ch.is_ascii_digit());
    let has_cardinal = trimmed
        .split(|ch: char| !ch.is_ascii_alphabetic())
        .any(|token| {
            matches!(
                token.to_ascii_uppercase().as_str(),
                "N" | "S" | "E" | "W" | "NORTH" | "SOUTH" | "EAST" | "WEST"
            )
        });
    let numeric_chunks = trimmed
        .split(|ch: char| !(ch.is_ascii_digit() || matches!(ch, '.' | '+' | '-' | ',')))
        .filter(|chunk| chunk.chars().any(|ch| ch.is_ascii_digit()))
        .count();

    has_digit
        && (has_cardinal
            || (numeric_chunks >= 2
                && (trimmed.contains(',') || trimmed.contains('+') || trimmed.contains('-'))))
}

pub(crate) fn address_component(address: &HashMap<String, String>, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|key| {
        address
            .get(*key)
            .and_then(|value| normalize_camera_text(Some(value)))
    })
}

pub(crate) fn push_unique_part(parts: &mut Vec<String>, part: Option<String>) {
    let Some(part) = part else {
        return;
    };
    if parts.last().map(|last| last == &part).unwrap_or(false) {
        return;
    }
    parts.push(part);
}

pub(crate) fn build_reverse_geocoded_place_label(result: &NominatimReverseResponse) -> Option<String> {
    let detail = address_component(
        &result.address,
        &[
            "neighbourhood",
            "suburb",
            "city_district",
            "quarter",
            "hamlet",
        ],
    );
    let locality = address_component(
        &result.address,
        &["city", "town", "village", "municipality"],
    );
    let region = address_component(&result.address, &["county", "state", "country"]);

    // A building-zoom reverse hit that lands on a named POI (park, station,
    // shop, …) carries its name; prefer it over pure address parts. Road hits
    // also carry a name, but "国道16号" is a worse label than the
    // neighbourhood, so highways fall through to the address form.
    let facility = result
        .name
        .as_deref()
        .filter(|_| !matches!(result.category.as_deref(), Some("highway")))
        .and_then(|value| normalize_camera_text(Some(value)));

    let mut parts = Vec::new();
    if let Some(facility) = facility {
        push_unique_part(&mut parts, Some(facility));
        push_unique_part(&mut parts, locality.or(detail));
    } else {
        push_unique_part(&mut parts, detail);
        push_unique_part(&mut parts, locality);
        push_unique_part(&mut parts, region);
    }

    if parts.is_empty() {
        normalize_camera_text(result.display_name.as_deref())
    } else {
        Some(parts.join(", "))
    }
}

pub(crate) fn push_unique_address_part(parts: &mut Vec<String>, part: Option<String>) {
    let Some(part) = part else {
        return;
    };
    if parts.iter().any(|existing| existing == &part) {
        return;
    }
    parts.push(part);
}

/// Prefectures by their ISO 3166-2 number (the JIS X 0401 code).
const JP_PREFECTURES: [&str; 47] = [
    "北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県", "茨城県", "栃木県",
    "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県", "新潟県", "富山県", "石川県", "福井県",
    "山梨県", "長野県", "岐阜県", "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府",
    "兵庫県", "奈良県", "和歌山県", "鳥取県", "島根県", "岡山県", "広島県", "山口県", "徳島県",
    "香川県", "愛媛県", "高知県", "福岡県", "佐賀県", "長崎県", "熊本県", "大分県", "宮崎県",
    "鹿児島県", "沖縄県",
];

/// The prefecture of a reverse hit, named in Japanese.
///
/// Nominatim puts it in `state` for most prefectures, but not for Tokyo: a
/// hit in the 23 wards comes back with the ward as `city` and the prefecture
/// only as `ISO3166-2-lvl4: JP-13` (checked 2026-09-28 at Tokyo Station). The
/// address then read "千代田区丸の内…" and a search for 東京 found signs
/// that say 東京 rather than photos taken there.
fn japanese_prefecture(address: &HashMap<String, String>) -> Option<String> {
    address_component(address, &["state", "province", "region"]).or_else(|| {
        let code = address.get("ISO3166-2-lvl4")?.trim().strip_prefix("JP-")?;
        let number: usize = code.parse().ok()?;
        JP_PREFECTURES
            .get(number.checked_sub(1)?)
            .map(|name| (*name).to_string())
    })
}

pub(crate) fn build_reverse_geocoded_full_address(result: &NominatimReverseResponse) -> Option<String> {
    let country_code = address_component(&result.address, &["country_code"])
        .map(|value| value.to_ascii_lowercase());
    let country = address_component(&result.address, &["country"]);
    let state = japanese_prefecture(&result.address);
    let is_japanese_address = country_code.as_deref() == Some("jp")
        || country.as_deref() == Some("日本")
        || state
            .as_deref()
            .map(|value| matches!(value.chars().last(), Some('都' | '道' | '府' | '県')))
            .unwrap_or(false);

    if !is_japanese_address {
        return normalize_camera_text(result.display_name.as_deref());
    }

    let mut parts = Vec::new();
    push_unique_address_part(&mut parts, state);
    push_unique_address_part(
        &mut parts,
        address_component(
            &result.address,
            &["city", "municipality", "town", "village"],
        ),
    );
    push_unique_address_part(
        &mut parts,
        address_component(&result.address, &["county", "city_district", "borough"]),
    );
    push_unique_address_part(
        &mut parts,
        address_component(
            &result.address,
            &["suburb", "quarter", "neighbourhood", "hamlet"],
        ),
    );
    push_unique_address_part(
        &mut parts,
        address_component(
            &result.address,
            &["road", "pedestrian", "residential", "path"],
        ),
    );
    push_unique_address_part(
        &mut parts,
        address_component(&result.address, &["house_number"]),
    );

    if parts.is_empty() {
        normalize_camera_text(result.display_name.as_deref())
    } else {
        Some(parts.join(""))
    }
}

pub(crate) async fn reverse_geocode_metadata(
    geocoder: &str,
    cache_key: String,
    lat: f64,
    lon: f64,
) -> Option<PhotoGeocodeMetadata> {
    let lat = coordinate_for_geocoder(lat);
    let lon = coordinate_for_geocoder(lon);
    let response = nominatim_client()
        .get(geocoder)
        .query(&[
            ("format", "jsonv2"),
            ("addressdetails", "1"),
            // Building-level zoom so POI/facility names come back; the label
            // builder falls back to neighbourhood parts when the hit is
            // unnamed or a road.
            ("zoom", "18"),
            ("accept-language", "ja"),
            ("lat", lat.as_str()),
            ("lon", lon.as_str()),
        ])
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }

    let parsed = response.json::<NominatimReverseResponse>().await.ok()?;
    Some(PhotoGeocodeMetadata {
        cache_key,
        place_label: build_reverse_geocoded_place_label(&parsed),
        full_address: build_reverse_geocoded_full_address(&parsed),
        postal_code: address_component(&parsed.address, &["postcode"]),
    })
}

// Resolve all uncached GPS coordinates without waiting for someone to open the
// Places tab: sweep shortly after startup and then periodically, so place
// labels, full addresses, and postal codes for newly synced photos are ready
// ahead of time. Each sweep only queues cache misses; resolved metadata
// persists in SQLite, so a steady-state sweep never touches Nominatim.
pub fn spawn_place_geocode_backfill(state: Arc<crate::api::ApiState>) {
    let store = state.photo_store.clone();
    let config_store = state.config_store.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(30)).await;
        loop {
            let photo_explorer_enabled = config_store
                .load()
                .ok()
                .flatten()
                .and_then(|cfg| cfg.photo_explorer_enabled)
                .unwrap_or(true);
            // Asked each sweep, so turning it off (or on) in the settings
            // applies from the next one (SR-85).
            let geocoder = configured_reverse_geocoder(&state);
            if let (true, Some(geocoder)) = (photo_explorer_enabled, geocoder) {
                hydrate_place_label_cache(&store);
                let candidates = store.list_place_geocode_candidates().unwrap_or_default();
                let mut seen = HashSet::new();
                for (lat, lon) in candidates {
                    if !(lat.is_finite() && lon.is_finite()) {
                        continue;
                    }
                    let cache_key = geocode_cache_key(lat, lon);
                    if !seen.insert(cache_key.clone()) {
                        continue;
                    }
                    let cached = place_geocode_cache()
                        .lock()
                        .map(|cache| cache.contains_key(&cache_key))
                        .unwrap_or(false);
                    if cached {
                        continue;
                    }
                    spawn_place_label_warmup(state.clone(), geocoder.clone(), cache_key, lat, lon);
                }
            }
            tokio::time::sleep(Duration::from_secs(30 * 60)).await;
        }
    });
}

/// Queue a lexical rebuild for every photo taken at this place.
fn enqueue_lexical_rebuild_for_place(state: &Arc<crate::api::ApiState>, cache_key: &str) {
    let inos = match state.photo_store.inos_with_geocode_key(cache_key) {
        Ok(inos) => inos,
        Err(error) => {
            tracing::warn!(cache_key, %error, "could not list the photos of a resolved place");
            return;
        }
    };
    for ino in inos {
        crate::workers::photo_search_index_worker::enqueue(
            state,
            crate::workers::photo_search_index_worker::PhotoSearchIndexJob::Text { ino },
        );
    }
}

// Seed the in-memory geocoding cache from SQLite once per process so resolved
// place names and postal addresses survive restarts.
pub(crate) fn hydrate_place_label_cache(store: &Arc<PhotoStore>) {
    PLACE_LABEL_CACHE_HYDRATED.get_or_init(|| {
        let Ok(rows) = store.list_geocode_metadata() else {
            return;
        };
        if let Ok(mut cache) = place_geocode_cache().lock() {
            for metadata in rows {
                cache.entry(metadata.cache_key.clone()).or_insert(metadata);
            }
        }
    });
}

pub(crate) fn place_label_inflight() -> &'static Mutex<HashSet<String>> {
    PLACE_LABEL_INFLIGHT.get_or_init(|| Mutex::new(HashSet::new()))
}

pub(crate) fn nominatim_serial_lock() -> &'static tokio::sync::Mutex<()> {
    NOMINATIM_SERIAL_LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

pub(crate) fn spawn_place_label_warmup(
    state: Arc<crate::api::ApiState>,
    geocoder: String,
    cache_key: String,
    lat: f64,
    lon: f64,
) {
    {
        let Ok(mut inflight) = place_label_inflight().lock() else {
            return;
        };
        if !inflight.insert(cache_key.clone()) {
            return;
        }
    }
    tokio::spawn(async move {
        {
            // Nominatim usage policy allows at most one request per second;
            // serialize warmups and keep the lock across the cooldown.
            let _serial = nominatim_serial_lock().lock().await;
            // The settings may have changed while this waited for the lock.
            let still_allowed = configured_reverse_geocoder(&state).as_deref() == Some(geocoder.as_str());
            let resolved = if still_allowed {
                reverse_geocode_metadata(&geocoder, cache_key.clone(), lat, lon).await
            } else {
                None
            };
            if let Some(metadata) = resolved {
                if let Ok(mut cache) = place_geocode_cache().lock() {
                    cache.insert(cache_key.clone(), metadata.clone());
                }
                if state.photo_store.upsert_geocode_metadata(&metadata).is_ok() {
                    // The place name and address are part of each photo's
                    // lexical document, and resolving happens after the
                    // photo was indexed: without this the name only arrived
                    // with whatever next touched the photo.
                    enqueue_lexical_rebuild_for_place(&state, &cache_key);
                }
            }
            if still_allowed {
                tokio::time::sleep(Duration::from_millis(1100)).await;
            }
        }
        if let Ok(mut inflight) = place_label_inflight().lock() {
            inflight.remove(&cache_key);
        }
    });
}
