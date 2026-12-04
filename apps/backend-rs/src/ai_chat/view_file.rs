//! `view_file`: what a file looks like, as one picture for the model
//! (chat-view-file-as-image-2026-12-01.md). `open_original_file` says what a
//! file holds; this shows how it looks, a page of it and a part of that, drawn
//! anew at the resolution the part needs.
//!
//! Who draws it:
//!
//! - a document (PDF, Office, OpenDocument): poppler, as `open_original_file`
//!   draws its pages (`common::document_pages`). The chat's browser draws no
//!   PDF (it has no viewer of its own for one) and does not reach Collabora;
//! - a picture: the converter's copy (`image_copy`), the part cut from a large one;
//! - a recording of sound: ffmpeg's still waveform over its spectrogram. The
//!   explorer's player draws only while it plays, and a drawing of it was a
//!   near-black panel (Issue #24, github-issues-19-30-2026-12-04.md);
//! - anything else: the app's own viewers, the preview the explorer shows,
//!   drawn in the user's browser on the server. The server keeps no list of
//!   them: a viewer added to the screen is one this tool draws.

use super::*;
use crate::common::view_region::Region;

/// The longer side of the picture a model is shown: under half the tokens of
/// a picture of [`super::image_copy::MAX_EDGE`], and a page's words still read
/// at it (a model of a 16k context was past it after a dozen pictures).
pub(super) const VIEW_EDGE: u32 = 1024;

/// What a call asks to see.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct ViewAsk {
    /// From 1.
    pub page: Option<usize>,
    pub seconds: Option<f64>,
    pub region: Region,
    /// Which way to look (`front`, `top`, `bottom`, …), for a viewer that turns.
    pub view: Option<String>,
}

impl ViewAsk {
    pub(super) fn from_arguments(arguments: &Value) -> Result<ViewAsk, ToolError> {
        let page = match arguments.get("page") {
            None | Some(Value::Null) => None,
            Some(value) => Some(
                value
                    .as_u64()
                    .or_else(|| value.as_str().and_then(|text| text.trim().parse().ok()))
                    .filter(|page| *page >= 1)
                    .ok_or_else(|| ToolError::from("page は 1 からの頁の番号 (1 つ) で書いてください".to_string()))? as usize,
            ),
        };
        let seconds = match arguments.get("seconds") {
            None | Some(Value::Null) => None,
            Some(value) => Some(
                value
                    .as_f64()
                    .filter(|seconds| seconds.is_finite() && *seconds >= 0.0)
                    .ok_or_else(|| ToolError::from("seconds は 0 以上の秒数で書いてください".to_string()))?,
            ),
        };
        let region = match arguments.get("region") {
            None | Some(Value::Null) => Region::WHOLE,
            Some(value) => Region::from_argument(value).map_err(ToolError::from)?,
        };
        let view = field_str(arguments, "view").map(str::trim).filter(|view| !view.is_empty()).map(str::to_ascii_lowercase);
        Ok(ViewAsk { page, seconds, region, view })
    }

    /// The fields asked that a drawer of `takes` does not use, by name.
    fn unused(&self, takes: &[&str]) -> Vec<&'static str> {
        let mut unused = Vec::new();
        for (name, asked) in [("page", self.page.is_some()), ("seconds", self.seconds.is_some()), ("view", self.view.is_some())] {
            if asked && !takes.contains(&name) {
                unused.push(name);
            }
        }
        unused
    }
}

/// Who draws a file of `extension`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Drawer {
    Document,
    Picture,
    Sound,
    Viewer,
}

pub(super) fn drawer_for(extension: &str) -> Drawer {
    if crate::common::document_pages::can_draw(extension) {
        Drawer::Document
    } else if super::image_copy::can_copy(extension) {
        Drawer::Picture
    } else if crate::common::media_types::ext_rows(extension).find_map(crate::common::media_types::ExtInfo::av_kind) == Some(crate::common::media_types::Kind::Audio) {
        Drawer::Sound
    } else {
        Drawer::Viewer
    }
}

/// The file a call names, as the drawers need it.
pub(super) enum ViewTarget<'a> {
    Stored(&'a Inode),
    Chat(&'a ChatFile),
}

/// The file at `path` (named `name`, of `extension`) drawn as `ask` says,
/// shown to the model when the turn's row takes pictures, else told in words
/// by a model of the router's that takes them.
#[allow(clippy::too_many_arguments)]
pub(super) async fn view(
    state: &ServerChat,
    uid: u32,
    target: ViewTarget<'_>,
    name: &str,
    path: &FsPath,
    extension: &str,
    ask: &ViewAsk,
    query: &str,
    row: Option<&str>,
    language: super::language::Language,
) -> Result<OriginalFileContent, ToolError> {
    let drawn = match drawer_for(extension) {
        Drawer::Document => document(name, path, extension, ask).await?,
        Drawer::Picture => picture(name, path, extension, ask).await?,
        Drawer::Sound => sound(name, path, ask).await?,
        Drawer::Viewer => viewer(state, uid, target, name, ask).await?,
    };
    shown(state, uid, drawn, query, row, language).await
}

/// A picture drawn, and what to say of it.
struct Drawn {
    jpeg: Vec<u8>,
    text: String,
}

/// The page asked (the first when none) of a document, the part asked of it,
/// drawn anew by poppler.
async fn document(name: &str, path: &FsPath, extension: &str, ask: &ViewAsk) -> Result<Drawn, ToolError> {
    let size = tokio::fs::metadata(path).await.map_err(|error| ToolError::final_error(error.to_string()))?.len();
    if size > super::attachments::DOCUMENT_WORDS_MAX_BYTES {
        return Err(ToolError::final_error(format!("{name} は大きすぎて頁を描けません ({size} bytes)")));
    }
    let number = ask.page.unwrap_or(1);
    let part = crate::common::document_pages::draw_page_part_async(path.to_path_buf(), extension.to_string(), number, ask.region, VIEW_EDGE)
        .await
        .map_err(|why| if why.contains("頁はありません") { ToolError::from(why) } else { ToolError::final_error(format!("頁を描けませんでした: {why}")) })?;
    let mut text = if ask.region.is_whole() {
        format!("{name} の {} 頁 (全 {} 頁) を画像にして、この tool 結果に添付しました。", part.number, part.total)
    } else {
        format!(
            "{name} の {} 頁 (全 {} 頁) の {} を、{} dpi で描き直して、この tool 結果に添付しました。",
            part.number,
            part.total,
            ask.region.describe(),
            part.dpi
        )
    };
    text.push_str(crate::common::document_pages::page_count_note(extension));
    text.push_str(" 細かいところは region (頁全体に対する比率) で選ぶと、高い解像度で描き直します。");
    note_unused(&mut text, ask, &["page"]);
    text.push_str(&format!("\n\n{} 頁の文字:\n{}", part.number, trim_text(&part.words, 4000)));
    Ok(Drawn { jpeg: part.jpeg, text })
}

/// A picture, the part asked of it.
async fn picture(name: &str, path: &FsPath, extension: &str, ask: &ViewAsk) -> Result<Drawn, ToolError> {
    let size = tokio::fs::metadata(path).await.map_err(|error| ToolError::final_error(error.to_string()))?.len();
    if size > ORIGINAL_IMAGE_MAX_BYTES.max(direct_image_max_bytes() as u64) {
        return Err(ToolError::final_error(format!("{name} は大きすぎて描けません ({size} bytes)")));
    }
    let copy = super::image_copy::part_from_file(path, extension, ask.region, VIEW_EDGE)
        .await
        .map_err(|error| ToolError::final_error(format!("画像を読み取れませんでした: {error}")))?;
    let mut text = if ask.region.is_whole() {
        format!("画像 {name} を、長辺 {VIEW_EDGE} px までに縮めて、この tool 結果に添付しました。")
    } else {
        format!("画像 {name} の {} を、元の解像度から切り出して、この tool 結果に添付しました。", ask.region.describe())
    };
    text.push_str(" 座標や大きさは、元の画像に対する比率で言ってください。");
    note_unused(&mut text, ask, &[]);
    Ok(Drawn { jpeg: copy.bytes, text })
}

/// How long ffmpeg may take over a recording's picture: it reads the whole
/// recording once (an hour of MP3 is a few seconds).
const SOUND_PICTURE_LIMIT: std::time::Duration = std::time::Duration::from_secs(120);
/// The waveform's and the spectrogram's heights; both are [`VIEW_EDGE`] wide.
const WAVEFORM_HEIGHT: u32 = 256;
const SPECTROGRAM_HEIGHT: u32 = 512;

/// A recording of sound as one still picture: its waveform (amplitude over
/// time, on white) over its spectrogram (frequency over time, low at the
/// bottom), both across the whole recording.
async fn sound(name: &str, path: &FsPath, ask: &ViewAsk) -> Result<Drawn, ToolError> {
    let (width, wave, spectrum) = (VIEW_EDGE, WAVEFORM_HEIGHT, SPECTROGRAM_HEIGHT);
    let filter = format!(
        "[0:a]aformat=channel_layouts=mono,asplit[a][b];\
         [a]showwavespic=s={width}x{wave}:colors=0x1f5fbf:scale=sqrt[wave];\
         color=c=white:s={width}x{wave}[ground];[ground][wave]overlay=shortest=1:format=auto[top];\
         [b]showspectrumpic=s={width}x{spectrum}:legend=0:scale=log[bottom];\
         [top][bottom]vstack=inputs=2,format=yuvj420p[out]"
    );
    let mut command = crate::common::ffmpeg::ffmpeg();
    command
        .args(["-hide_banner", "-loglevel", "error", "-nostdin"])
        .ffmpeg_input(path)
        .args(["-filter_complex", filter.as_str(), "-map", "[out]", "-frames:v", "1", "-f", "image2pipe", "-vcodec", "mjpeg", "-q:v", "3", "-"]);
    let output = command
        .run_media(SOUND_PICTURE_LIMIT, crate::common::arbiter::media::MediaJobClass::ConvertMedia)
        .await
        .map_err(|error| ToolError::final_error(format!("音声を絵にできませんでした: ffmpeg {error}")))?;
    if !output.status.success() || output.stdout.is_empty() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let why = stderr.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or("").trim().to_string();
        return Err(ToolError::final_error(format!("音声を絵にできませんでした: {why}")));
    }
    let length = crate::common::media_probe::probe_media(path)
        .await
        .and_then(|probe| probe.duration)
        .map(|seconds| format!(" (長さ {})", super::media_kind::format_clock(seconds)))
        .unwrap_or_default();
    let mut text = format!(
        "音声 {name}{length} の全体を、上に波形 (横は時間、縦は振幅)、下にスペクトログラム (横は時間、縦は周波数で下が低い、明るいほど強い) の 1 枚の絵にして、この tool 結果に添付しました。\
         左端が始まり、右端が終わりです。何を話している・歌っているかは media_transcript で読んでください。"
    );
    note_unused(&mut text, ask, &[]);
    Ok(Drawn { jpeg: output.stdout, text })
}

/// The app's own viewer's drawing, the preview the explorer shows.
async fn viewer(state: &ServerChat, uid: u32, target: ViewTarget<'_>, name: &str, ask: &ViewAsk) -> Result<Drawn, ToolError> {
    let source = match target {
        ViewTarget::Stored(inode) => {
            // The grant is of the folder the file is in, for the files beside it a viewer
            // reads (a model's textures, a schematic's libraries); of the file alone when
            // the user does not see the folder.
            let folder = state.app.metadata.get_inode(inode.parent_id).ok().flatten().filter(|folder| inode.parent_id != 0 && check_visible(&state.app, folder, uid));
            super::view_page::Source::Stored { uuid: inode.file_uuid.clone(), root: folder.map_or(inode.id, |folder| folder.id) }
        }
        ViewTarget::Chat(file) => super::view_page::Source::Chat { path: file.path.clone(), mime: file.mime.clone(), size: file.size },
    };
    let drawing = super::view_page::draw(state, uid, name, source, ask).await?;
    let by = if drawing.viewer.is_empty() { drawing.body.clone() } else { drawing.viewer.clone() };
    let mut text = if ask.region.is_whole() {
        format!("{name} を、このアプリのビューア ({by}) で描いて、この tool 結果に添付しました。")
    } else {
        format!("{name} の、このアプリのビューア ({by}) で描いた画面の {} を、この tool 結果に添付しました。", ask.region.describe())
    };
    text.push_str(" ビューアの画面をそのまま撮ったものなので、ビューアのボタンや欄も写っています。細かいところは region (region を付けずに見た全体の画像に対する比率) で選ぶと、高い解像度で描き直します。");
    let takes: Vec<&str> = drawing.takes.iter().map(String::as_str).collect();
    note_unused(&mut text, ask, &takes);
    if !takes.is_empty() {
        text.push_str(&format!(" このビューアは {} を受けます。", takes.join("・")));
    }
    if !drawing.settled {
        text.push_str(" 描き終わる前に撮ったかもしれません (動き続けるビューアか、描くのに時間のかかるファイル)。");
    }
    Ok(Drawn { jpeg: drawing.jpeg, text })
}

/// Says which of the fields asked the drawer did not use.
fn note_unused(text: &mut String, ask: &ViewAsk, takes: &[&str]) {
    let unused = ask.unused(takes);
    if !unused.is_empty() {
        text.push_str(&format!(" ({} は、このファイルでは使いませんでした。)", unused.join("・")));
    }
}

/// The picture to the model, or its words.
async fn shown(state: &ServerChat, uid: u32, drawn: Drawn, query: &str, row: Option<&str>, language: super::language::Language) -> Result<OriginalFileContent, ToolError> {
    if direct_image_input_enabled() && drawn.jpeg.len() <= direct_image_max_bytes() && super::router_vision::takes_images(state, row) {
        return Ok(OriginalFileContent { text: drawn.text, llm_images: vec![BASE64_STANDARD.encode(&drawn.jpeg)] });
    }
    let prompt = image_description_prompt(language, query);
    let caption = super::router_vision::describe(state, uid, &drawn.jpeg, "image/jpeg", &prompt, row).await.map_err(ToolError::from)?;
    // The text says the picture is attached; it is not: what it shows is in words.
    let said = drawn.text.replace("この tool 結果に添付しました", "画像を読めるモデルが言葉にしました");
    Ok(OriginalFileContent { text: format!("{said}\n\n見た目:\n{caption}"), llm_images: Vec::new() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_call_is_read_into_what_it_asks() {
        let ask = ViewAsk::from_arguments(&json!({"target": "/a.pdf", "page": 3, "region": {"x": 0.5, "y": 0, "width": 0.5, "height": 0.5}, "view": " Top "})).unwrap();
        assert_eq!(ask.page, Some(3));
        assert_eq!(ask.region, Region { x: 0.5, y: 0.0, width: 0.5, height: 0.5 });
        assert_eq!(ask.view.as_deref(), Some("top"));
        assert_eq!(ViewAsk::from_arguments(&json!({"page": "2"})).unwrap().page, Some(2));
        let whole = ViewAsk::from_arguments(&json!({"target": "/a.stl"})).unwrap();
        assert_eq!(whole, ViewAsk { page: None, seconds: None, region: Region::WHOLE, view: None });
    }

    #[test]
    fn a_bad_page_or_region_is_the_models_to_fix() {
        for bad in [json!({"page": 0}), json!({"page": "3-6"}), json!({"seconds": -1}), json!({"region": {"x": 10, "y": 0, "width": 100, "height": 100}})] {
            let error = ViewAsk::from_arguments(&bad).unwrap_err();
            assert_ne!(error.kind, Failure::Final, "{bad}");
        }
    }

    #[test]
    fn the_fields_a_drawer_does_not_use_are_named() {
        let ask = ViewAsk::from_arguments(&json!({"page": 2, "view": "top"})).unwrap();
        assert_eq!(ask.unused(&["page"]), ["view"]);
        assert_eq!(ask.unused(&[]), ["page", "view"]);
    }

    #[test]
    fn documents_and_pictures_are_drawn_by_the_server_the_rest_by_the_viewers() {
        assert_eq!(drawer_for("pdf"), Drawer::Document);
        assert_eq!(drawer_for("pptx"), Drawer::Document);
        assert_eq!(drawer_for("png"), Drawer::Picture);
        for extension in ["mp3", "wav", "flac"] {
            assert_eq!(drawer_for(extension), Drawer::Sound, "{extension}");
        }
        for extension in ["stl", "zip", "dcm", "kicad_pcb", "gbr", "step", "never-heard-of"] {
            assert_eq!(drawer_for(extension), Drawer::Viewer, "{extension}");
        }
    }
}
