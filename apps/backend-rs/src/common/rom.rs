//! What a ZIP of a game holds: one ROM of a system the emulator knows (by its
//! extension), or a MAME set. `api::files::detect_rom_type` answers from it.

#[derive(serde::Serialize)]
pub struct RomDetectionResponse {
    pub is_mame_rom: bool,
    pub system: Option<String>,
    pub confidence: f32,
    pub reason: String,
}

pub fn file_extension_lower(name: &str) -> Option<String> {
    std::path::Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
}

pub fn emulator_system_for_rom_ext(ext: &str) -> Option<&'static str> {
    match ext {
        "nes" => Some("fceumm"),
        "sfc" | "smc" => Some("snes9x"),
        "gb" | "gbc" => Some("gambatte"),
        "gba" => Some("mgba"),
        "z64" | "n64" => Some("mupen64plus_next"),
        "gen" | "smd" => Some("genesis_plus_gx"),
        "sms" | "gg" => Some("smsplus"),
        "wsc" | "ws" => Some("mednafen_wswan"),
        "ngp" | "ngpc" => Some("mednafen_ngp"),
        "pbp" => Some("pcsx_rearmed"),
        _ => None,
    }
}

pub fn detect_rom_from_zip_path(path: &std::path::Path) -> Result<RomDetectionResponse, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut archive = crate::common::zip_open::open(file)?;

    let mut file_count: u64 = 0;
    let mut standard_rom_candidates: Vec<(String, &'static str, u64)> = Vec::new();

    for i in 0..archive.len() {
        // Raw: an encrypted entry must not fail the detection.
        let entry = archive.by_index_raw(i).map_err(|e| e.to_string())?;
        if entry.is_dir() {
            continue;
        }

        // A name zip cannot read is no ROM the emulator could be pointed at.
        let Ok(name) = entry.name().map(|name| name.into_owned()) else { continue };
        let size = entry.size();

        file_count += 1;
        // The emulator unpacks the ZIP itself and has no password to give it.
        if entry.encrypted() {
            continue;
        }
        if let Some(ext) = file_extension_lower(&name) {
            if let Some(system) = emulator_system_for_rom_ext(&ext) {
                standard_rom_candidates.push((name.clone(), system, size));
            }
        }
    }

    if file_count == 0 {
        return Ok(RomDetectionResponse {
            is_mame_rom: false,
            system: None,
            confidence: 0.0,
            reason: "ZIP is empty".to_string(),
        });
    }

    if standard_rom_candidates.len() == 1 {
        let (name, system, size) = &standard_rom_candidates[0];
        return Ok(RomDetectionResponse {
            is_mame_rom: false,
            system: Some((*system).to_string()),
            confidence: if file_count <= 3 { 0.95 } else { 0.80 },
            reason: format!(
                "standard ROM inside ZIP: entry={}, files={}, size={}",
                name, file_count, size
            ),
        });
    }

    if standard_rom_candidates.len() > 1 {
        return Ok(RomDetectionResponse {
            is_mame_rom: false,
            system: None,
            confidence: 0.0,
            reason: format!(
                "ZIP contains multiple ROM candidates; unable to choose one: count={}",
                standard_rom_candidates.len()
            ),
        });
    }

    Ok(RomDetectionResponse {
        is_mame_rom: false,
        system: None,
        confidence: 0.0,
        reason: format!(
            "ZIP contains no single explicit ROM candidate: files={}",
            file_count
        ),
    })
}
