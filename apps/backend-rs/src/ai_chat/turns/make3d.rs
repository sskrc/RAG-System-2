//! `generate_3d`: a 3D model made of one picture of the conversation's, by AI-Router's
//! `mesh` job (TripoSR; new-backends-2026-11-15.md section 3, C1 and C2).
//!
//! The picture is lent to AI-Router's store, the job (`JobKind::Mesh`) is waited for
//! the way every job is (`RouterSide::run_job`: `JOB_POLL`, `JOB_TIMEOUT`, a stopped
//! turn drops the job and the lent file), and the model it made is taken into one
//! file of the holder's: `Document` with its `model/*` type, as `kind_of` has it
//! (the file's card of a conversation shows it; there is no viewer yet).
//!
//! What is checked here, not taken on AI-Router's word: the fields of the call are
//! held to the ranges of the job's `params` before anything is asked (a call out of
//! them is the model's to correct); the job made one file, of the type the format
//! has, and no more than the holder's room. The name of the file is the tool's. What
//! the model reads of a failure is a sentence of this tool's own for each code
//! AI-Router gave, never AI-Router's message ([`told`]).

use super::media::{ChatMedia, Failure, Made};
use super::services::RouterFailure;
use crate::ai_chat::turns::files::Kind;
use ai_harness::*;
use ai_router_client::jobs::{JobKind, JobRequest};
use serde_json::{json, Value};

/// The range of `mc_resolution` the job takes (ai-router.md, the mesh section).
const RESOLUTION: std::ops::RangeInclusive<u64> = 32..=320;

/// What the tool asks of the job, as the call said it.
#[derive(Debug, PartialEq)]
struct Asked {
    format: Format,
    params: Value,
}

/// A format of the model's file: its name in the job's `params`, and its type.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Format {
    Glb,
    Obj,
}

impl Format {
    fn name(self) -> &'static str {
        match self {
            Self::Glb => "glb",
            Self::Obj => "obj",
        }
    }

    fn mime(self) -> &'static str {
        match self {
            Self::Glb => "model/gltf-binary",
            Self::Obj => "model/obj",
        }
    }
}

/// The fields of a call of `generate_3d` held to the job's ranges: only the ones
/// the call gave are sent (AI-Router's defaults stand for the rest).
fn asked(args: &Value) -> Result<Asked, Failure> {
    let given = |key: &str| args.get(key).filter(|value| !value.is_null());
    let mut params = serde_json::Map::new();
    let mut format = Format::Glb;
    if let Some(value) = given("format") {
        format = match value.as_str().map(|text| text.trim().to_ascii_lowercase()).as_deref() {
            Some("glb") => Format::Glb,
            Some("obj") => Format::Obj,
            _ => return Err(Failure::retryable("format は glb か obj です")),
        };
        params.insert("format".to_string(), json!(format.name()));
    }
    if let Some(value) = given("mc_resolution") {
        let Some(resolution) = value.as_u64().filter(|resolution| RESOLUTION.contains(resolution)) else {
            return Err(Failure::retryable(format!("mc_resolution は {} から {} の整数です", RESOLUTION.start(), RESOLUTION.end())));
        };
        params.insert("mc_resolution".to_string(), json!(resolution));
    }
    if let Some(value) = given("remove_background") {
        let Some(remove) = value.as_bool() else {
            return Err(Failure::retryable("remove_background は true か false です"));
        };
        params.insert("remove_background".to_string(), json!(remove));
    }
    Ok(Asked { format, params: Value::Object(params) })
}

fn failed(code: &str) -> Failure {
    told(&RouterFailure { code: code.to_string(), temporary: false })
}

/// What the model is told when AI-Router did not make the model, for the code it
/// gave (or the chat's own word when no answer came): a sentence for the one who
/// asked, and whether the same call may do later or with other numbers. A code of
/// no sentence here is told as it is: the code alone.
fn told(failure: &RouterFailure) -> Failure {
    let (message, retryable) = match failure.code.as_str() {
        "out_of_memory" => ("3D を作る機械のメモリが足りませんでした。mc_resolution を小さくして、もう一度頼んでください", true),
        "invalid_params" => ("3D の指定 (形式・細かさ・背景の除去) を、3D を作る機械が受け付けませんでした。値を変えて、もう一度頼んでください", true),
        "image_too_large" => ("画像が大きすぎます", false),
        "unreadable_image" | "unsupported_media" => ("画像を読めませんでした。画像として壊れていないか確かめてください", false),
        "conversion_failed" => ("画像を 3D 用に整えられませんでした", false),
        "engine_failed" => ("3D を作る機械が、モデルを作れませんでした", false),
        "model_down" | "router_unavailable" | "upstream_error" => ("3D を作る機械が使えません。しばらくしてからもう一度頼んでください", true),
        "model_busy" | "rows_busy" | "queue_full" | "too_many_running" | "rate_limited" => ("3D を作る機械が混んでいます。しばらくしてからもう一度頼んでください", true),
        "service_not_allowed" | "files_not_allowed" | "model_not_found" => ("この会話では、3D を作れません", false),
        "files_full" | "file_too_large" | "output_too_large" | "no_room_to_write" => ("できた 3D モデルを置く場所に入りませんでした (ファイルが大きすぎるか、置き場がいっぱいです)", false),
        "restarted" => ("AI-Router が再起動して、3D の生成が中断されました。もう一度頼んでください", true),
        "job_timed_out" => ("3D の生成が、待てる時間のうちに終わりませんでした", false),
        "input_missing" | "file_not_found" | "file_unreadable" => ("画像を 3D を作る機械へ渡せませんでした", false),
        _ => return Failure { message: format!("3D を作れませんでした ({})", failure.code), retryable: failure.temporary },
    };
    Failure { message: message.to_string(), retryable }
}

impl ChatMedia {
    /// A 3D model of the picture `target` names: one file of the holder's.
    pub(super) async fn make_3d(&self, args: &Value, call_id: &str) -> Result<Made, Failure> {
        let Asked { format, params } = asked(args)?;
        let (record, path) = self.input_of(field_str(args, "target").unwrap_or_default(), &[Kind::Image])?;
        let router = self.router()?;
        let lent = router.lend(&record.name, &path, record.bytes).await.map_err(|failure| told(&failure))?;
        let mut request = JobRequest::new(JobKind::Mesh);
        request.input_file_id = Some(lent.id.clone());
        request.params = params;
        // The job is its lease's until the model is taken: a turn stopped meanwhile
        // drops the lease (the job and its output are removed) and the lent picture.
        let (job, lease) = router.run_job_with_progress(request, self.progress_target(call_id)).await.map_err(|failure| told(&failure))?;
        drop(lent);
        let [output] = job.outputs.as_slice() else {
            tracing::warn!(outputs = job.outputs.len(), "a mesh job made other than one file");
            return Err(failed("engine_failed"));
        };
        if output.mime_type != format.mime() {
            tracing::warn!("a mesh job made a file of other than the type asked for");
            return Err(failed("engine_failed"));
        }
        let scratch = self.scratch()?;
        if output.bytes > scratch.cap() {
            return Err(failed("output_too_large"));
        }
        router.fetch(&output.file_id, &scratch).await.map_err(|failure| told(&failure))?;
        let stem = record.name.rsplit_once('.').map_or(record.name.as_str(), |(stem, _)| stem);
        let name = format!("{}.{}", ai_harness::text::trim_text(stem, 80), format.name());
        let kept = self.keep(scratch, &name, format.mime(), Kind::Document).await?;
        drop(lease);
        Ok(Made::of_files(vec![kept], &[]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_fields_are_held_to_the_jobs_ranges_and_only_the_given_are_sent() {
        let ok = |args: Value| asked(&args).ok().unwrap_or_else(|| panic!("{args}"));
        assert_eq!(ok(json!({"target": "chat:a"})), Asked { format: Format::Glb, params: json!({}) });
        let all = ok(json!({"format": " OBJ ", "mc_resolution": 32, "remove_background": false, "extra": 1}));
        assert_eq!(all, Asked { format: Format::Obj, params: json!({"format": "obj", "mc_resolution": 32, "remove_background": false}) });
        assert_eq!(ok(json!({"mc_resolution": 320, "format": null})).params, json!({"mc_resolution": 320}));
        for bad in [json!({"format": "stl"}), json!({"format": 3}), json!({"mc_resolution": 31}), json!({"mc_resolution": 321}), json!({"mc_resolution": 64.5}), json!({"mc_resolution": "128"}), json!({"mc_resolution": -1}), json!({"remove_background": "yes"})] {
            let Err(refused) = asked(&bad) else { panic!("{bad} was taken") };
            assert!(refused.retryable, "{bad}: the model may correct it");
        }
    }

    #[test]
    fn every_code_of_the_mesh_job_has_a_sentence_and_never_the_engines_words() {
        for code in ["out_of_memory", "invalid_params", "image_too_large", "unreadable_image", "unsupported_media", "conversion_failed", "engine_failed", "model_down", "model_busy", "service_not_allowed", "files_full", "file_too_large", "restarted", "job_timed_out", "router_unavailable"] {
            let said = failed(code);
            assert!(!said.message.contains(code) && !said.message.contains("AI-Router でできませんでした"), "{code}: {}", said.message);
        }
        assert!(failed("out_of_memory").message.contains("mc_resolution"));
        let other = told(&RouterFailure { code: "http_418".to_string(), temporary: true });
        assert_eq!((other.message.as_str(), other.retryable), ("3D を作れませんでした (http_418)", true));
    }
}
