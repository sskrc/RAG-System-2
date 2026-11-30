//! `generate_3d` and `generate_3d_hq`: a 3D model made of one picture of the
//! conversation's, by AI-Router's `mesh` job: TripoSR (`triposr`; new-backends-2026-11-15.md
//! section 3, C1 and C2) or TRELLIS.2 (`trellis2`, a mesh with PBR textures; AI-Router's
//! trellis2-mesh-2026-11-30.md). The job names its engine (`JobRequest::engine`): with
//! both rows in AI-Router's table, a job that names none goes to either.
//!
//! The picture goes in the job's request (`JobKind::Mesh`), which is waited for
//! the way every job is (`RouterSide::run_job`: `JOB_TIMEOUT`, a stopped turn drops
//! the request, which ends the job), and the model it made is written as it comes
//! into one file of the holder's: `Document` with its `model/*` type, as `kind_of` has it
//! (the file's card of a conversation shows it; there is no viewer yet). TRELLIS.2
//! says its stage and how far it is (`sparse_structure`, `shape`, `texture`, …):
//! the call's progress shows them (`ChatOutputs::progress`).
//!
//! What is checked here, not taken on AI-Router's word: the fields of the call are
//! held to the ranges of the job's `params` before anything is asked (a call out of
//! them is the model's to correct): TripoSR's documented ones, and for TRELLIS.2 the
//! ones AI-Router said its engines take (`mesh-gen.trellis2` of `GET /v1/engines`). The
//! job made one file, of the type the format has, and no more than the holder's room.
//! The name of the file is the tool's. What the model reads of a failure is a sentence
//! of this tool's own for each code AI-Router gave, never AI-Router's message ([`told`]).

use super::media::{input_file, ChatMedia, ChatOutputs, Failure, Made, OutputFilter, MESH_HQ};
use super::services::RouterFailure;
use crate::ai_chat::turns::files::Kind;
use ai_contract::ai_services::Family;
use ai_harness::*;
use ai_router_client::engines::Trellis2Engines;
use ai_router_client::jobs::{JobKind, JobRequest};
use serde_json::{json, Value};

/// The range of `mc_resolution` the job takes (ai-router.md, the mesh section).
const RESOLUTION: std::ops::RangeInclusive<u64> = 32..=320;
/// The range of a TRELLIS.2 job's `seed` (AI-Router's trellis2.md).
const SEED: std::ops::RangeInclusive<u64> = 0..=2_147_483_647;

/// The engines (rows of AI-Router's table) a 3D model is made by, as a job names them
/// (`engine`) and as a tool's `Needs::Router` asks that one answers.
pub(super) const TRIPOSR: &str = "triposr";
pub(super) const TRELLIS2: &str = "trellis2";

/// The engine a call of a 3D tool goes to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Engine {
    /// `generate_3d`: the shape alone, in tens of seconds.
    Triposr,
    /// `generate_3d_hq`: the shape with PBR textures (a glb's), in minutes.
    Trellis2,
}

impl Engine {
    fn family(self) -> Family {
        match self {
            Self::Triposr => Family::Triposr,
            Self::Trellis2 => Family::Trellis2,
        }
    }
}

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

fn given<'a>(args: &'a Value, key: &str) -> Option<&'a Value> {
    args.get(key).filter(|value| !value.is_null())
}

/// The format a call named, of the ones the engine makes (`glb` when it named none).
fn format_of(args: &Value, formats: &[Format], params: &mut serde_json::Map<String, Value>) -> Result<Format, Failure> {
    let Some(value) = given(args, "format") else { return Ok(Format::Glb) };
    let named = value.as_str().map(|text| text.trim().to_ascii_lowercase());
    let Some(format) = formats.iter().copied().find(|format| named.as_deref() == Some(format.name())) else {
        let names: Vec<&str> = formats.iter().map(|format| format.name()).collect();
        return Err(Failure::retryable(format!("format は {} のどれかです", names.join("・"))));
    };
    params.insert("format".to_string(), json!(format.name()));
    Ok(format)
}

fn remove_background(args: &Value, params: &mut serde_json::Map<String, Value>) -> Result<(), Failure> {
    if let Some(value) = given(args, "remove_background") {
        let Some(remove) = value.as_bool() else {
            return Err(Failure::retryable("remove_background は true か false です"));
        };
        params.insert("remove_background".to_string(), json!(remove));
    }
    Ok(())
}

/// The fields of a call of `generate_3d` held to the job's ranges: only the ones
/// the call gave are sent (AI-Router's defaults stand for the rest).
fn asked_triposr(args: &Value) -> Result<Asked, Failure> {
    let given = |key: &str| given(args, key);
    let mut params = serde_json::Map::new();
    let format = format_of(args, &[Format::Glb, Format::Obj], &mut params)?;
    if let Some(value) = given("mc_resolution") {
        let Some(resolution) = value.as_u64().filter(|resolution| RESOLUTION.contains(resolution)) else {
            return Err(Failure::retryable(format!("mc_resolution は {} から {} の整数です", RESOLUTION.start(), RESOLUTION.end())));
        };
        params.insert("mc_resolution".to_string(), json!(resolution));
    }
    remove_background(args, &mut params)?;
    Ok(Asked { format, params: Value::Object(params) })
}

/// The fields of a call of `generate_3d_hq` held to what AI-Router said its TRELLIS.2
/// engines take (`engines`): only the ones the call gave are sent (AI-Router's
/// defaults stand for the rest: `512`, a seed of its own, a 2048 texture).
fn asked_trellis2(args: &Value, engines: &Trellis2Engines) -> Result<Asked, Failure> {
    let mut params = serde_json::Map::new();
    let formats: Vec<Format> = [Format::Glb, Format::Obj].into_iter().filter(|format| engines.formats.iter().any(|name| name == format.name())).collect();
    let format = format_of(args, &formats, &mut params)?;
    if let Some(value) = given(args, "pipeline") {
        let named = value.as_str().map(str::trim);
        let Some(pipeline) = engines.pipelines.iter().find(|pipeline| named == Some(pipeline.as_str())) else {
            return Err(Failure::retryable(format!("pipeline は {} のどれかです", engines.pipelines.join("・"))));
        };
        params.insert("pipeline".to_string(), json!(pipeline));
    }
    if let Some(value) = given(args, "seed") {
        let Some(seed) = value.as_u64().filter(|seed| SEED.contains(seed)) else {
            return Err(Failure::retryable(format!("seed は {} から {} の整数です", SEED.start(), SEED.end())));
        };
        params.insert("seed".to_string(), json!(seed));
    }
    if let Some(value) = given(args, "texture_size") {
        let Some(size) = value.as_u64().filter(|size| engines.texture_sizes.iter().any(|said| u64::from(*said) == *size)) else {
            let sizes: Vec<String> = engines.texture_sizes.iter().map(u32::to_string).collect();
            return Err(Failure::retryable(format!("texture_size は {} のどれかです", sizes.join("・"))));
        };
        params.insert("texture_size".to_string(), json!(size));
    }
    remove_background(args, &mut params)?;
    Ok(Asked { format, params: Value::Object(params) })
}

/// What AI-Router's documents say a TRELLIS.2 engine takes: what `generate_3d_hq`
/// is described by while AI-Router has said nothing (it is not offered then).
fn documented_trellis2() -> Trellis2Engines {
    Trellis2Engines {
        formats: vec!["glb".to_string(), "obj".to_string()],
        pipelines: vec!["512".to_string(), "1024_cascade".to_string()],
        texture_sizes: vec![512, 1024, 2048, 4096],
        ..Trellis2Engines::default()
    }
}

/// The definition of `generate_3d_hq`: its fields as AI-Router said its TRELLIS.2
/// engines take them.
pub(super) fn def_3d_hq(offer: &Offer) -> ToolDef {
    let documented = documented_trellis2();
    let engines = offer.liveness.mesh_engines().and_then(|mesh| mesh.trellis2.as_ref()).unwrap_or(&documented);
    let mut properties = serde_json::Map::new();
    properties.insert("target".to_string(), json!({"type": "string", "description": "chat:<id> の形の画像のファイル。"}));
    if !engines.formats.is_empty() {
        properties.insert("format".to_string(), json!({"type": "string", "enum": engines.formats, "description": "出力の形式 (省略すると glb)。glb は色・金属・粗さのテクスチャ付き、obj は頂点の色だけ。"}));
    }
    if !engines.pipelines.is_empty() {
        let fine = if engines.pipelines.iter().any(|pipeline| pipeline == "1024_cascade") { " 1024_cascade は高精細で 4〜5 分かかる。" } else { "" };
        properties.insert("pipeline".to_string(), json!({"type": "string", "enum": engines.pipelines, "description": format!("細かさ (省略すると 512、約 1 分)。{fine}").trim_end().to_string()}));
    }
    properties.insert("seed".to_string(), json!({"type": "integer", "minimum": SEED.start(), "maximum": SEED.end(), "description": "同じモデルを作り直すときの種 (省略可)。メモリ不足で失敗したら、変えて頼み直せる。"}));
    if !engines.texture_sizes.is_empty() {
        properties.insert("texture_size".to_string(), json!({"type": "integer", "enum": engines.texture_sizes, "description": "テクスチャの一辺の画素数 (省略すると 2048)。glb だけに効く。"}));
    }
    properties.insert("remove_background".to_string(), json!({"type": "boolean", "description": "背景を取り除くか (省略すると true)。背景が透明な PNG なら、透明が物体の形として使われるので false にしてよい。"}));
    tool_def(
        MESH_HQ,
        "TRELLIS.2 で、画像 1 枚から高品質の 3D モデルを作り、ファイルを作ります。generate_3d より形も表面も細かく、glb なら色・金属・粗さのテクスチャが付きます。その代わり時間がかかります: pipeline 512 で約 1 分、1024_cascade で 4〜5 分。しばらく使われていなければ、モデルの読み込みにさらに約 3 分。その間 GPU を使います。手早く形だけ要るときは generate_3d を使います。入力の画像は 1 枚で、物体が中央にあるものがよく仕上がります。作ったファイルは chat:<id> で返ります。",
        object_schema(Value::Object(properties), &["target"]),
    )
}

fn failed(code: &str, engine: Engine) -> Failure {
    told(&RouterFailure { code: code.to_string(), temporary: false }, engine)
}

/// What the model is told when AI-Router did not make the model, for the code it
/// gave (or the chat's own word when no answer came): a sentence for the one who
/// asked, and whether the same call may do later or with other numbers. A code of
/// no sentence here is told as it is: the code alone. What the one who asked may
/// change is the engine's: TripoSR's grid, TRELLIS.2's pipeline and seed (its
/// memory running out in the bake of `1024_cascade` depends on the seed).
fn told(failure: &RouterFailure, engine: Engine) -> Failure {
    let (message, retryable) = match (failure.code.as_str(), engine) {
        ("out_of_memory", Engine::Triposr) => ("3D を作る機械のメモリが足りませんでした。mc_resolution を小さくして、もう一度頼んでください", true),
        ("out_of_memory", Engine::Trellis2) => ("3D を作る機械のメモリが足りませんでした。pipeline を 512 にするか、seed を変えて、もう一度頼んでください", true),
        ("invalid_params", Engine::Triposr) => ("3D の指定 (形式・細かさ・背景の除去) を、3D を作る機械が受け付けませんでした。値を変えて、もう一度頼んでください", true),
        ("invalid_params", Engine::Trellis2) => ("3D の指定 (形式・pipeline・seed・テクスチャの大きさ・背景の除去) を、3D を作る機械が受け付けませんでした。値を変えて、もう一度頼んでください", true),
        ("image_too_large", _) => ("画像が大きすぎます", false),
        ("unreadable_image" | "unsupported_media", _) => ("画像を読めませんでした。画像として壊れていないか確かめてください", false),
        ("conversion_failed", _) => ("画像を 3D 用に整えられませんでした", false),
        ("engine_failed", _) => ("3D を作る機械が、モデルを作れませんでした", false),
        ("model_down" | "router_unavailable" | "upstream_error", _) => ("3D を作る機械が使えません。しばらくしてからもう一度頼んでください", true),
        ("model_busy" | "rows_busy" | "queue_full" | "too_many_running" | "rate_limited", _) => ("3D を作る機械が混んでいます。しばらくしてからもう一度頼んでください", true),
        ("service_not_allowed" | "jobs_not_allowed" | "model_not_found", _) => ("この会話では、3D を作れません", false),
        ("output_too_large" | "no_room_to_write", _) => ("できた 3D モデルを置く場所に入りませんでした (ファイルが大きすぎるか、置き場がいっぱいです)", false),
        ("router_restarted", _) => ("AI-Router が再起動して、3D の生成が中断されました。もう一度頼んでください", true),
        ("job_timed_out", _) => ("3D の生成が、待てる時間のうちに終わりませんでした", false),
        ("input_missing" | "file_unreadable", _) => ("画像を 3D を作る機械へ渡せませんでした", false),
        _ => return Failure { message: format!("3D を作れませんでした ({})", failure.code), retryable: failure.temporary },
    };
    Failure { message: message.to_string(), retryable }
}

impl ChatMedia {
    /// A 3D model of the picture `target` names, by `engine`: one file of the holder's.
    pub(super) async fn make_3d(&self, args: &Value, call_id: &str, engine: Engine) -> Result<Made, Failure> {
        let Asked { format, params } = match engine {
            Engine::Triposr => asked_triposr(args)?,
            Engine::Trellis2 => {
                // Offered only when AI-Router said it (the row's switch); a call that comes after it stopped saying is not run.
                let Some(engines) = self.trellis2_engines() else {
                    return Err(Failure::fatal(format!("{MESH_HQ} は、この会話の AI-Router では今使えません")));
                };
                asked_trellis2(args, engines)?
            }
        };
        let (record, path) = self.input_of(field_str(args, "target").unwrap_or_default(), &[Kind::Image])?;
        let router = self.router()?;
        let mut request = JobRequest::new(JobKind::Mesh);
        request.engine = Some(engine.family());
        request.params = params;
        // The model is written into a file of the holder's as it comes; a turn stopped
        // meanwhile drops the request (the job ends there) and the file.
        let mut outputs = ChatOutputs::new(self, OutputFilter::All, self.progress_target(call_id));
        router.run_job(request, Some(input_file(&record, &path)), &mut outputs).await.map_err(|failure| told(&failure, engine))?;
        let Ok([(scratch, output)]) = <[_; 1]>::try_from(outputs.into_kept()) else {
            tracing::warn!("a mesh job made other than one file");
            return Err(failed("engine_failed", engine));
        };
        if output.content_type != format.mime() {
            tracing::warn!("a mesh job made a file of other than the type asked for");
            return Err(failed("engine_failed", engine));
        }
        let stem = record.name.rsplit_once('.').map_or(record.name.as_str(), |(stem, _)| stem);
        let name = format!("{}.{}", ai_harness::text::trim_text(stem, 80), format.name());
        let kept = self.keep(scratch, &name, format.mime(), Kind::Document).await?;
        Ok(Made::of_files(vec![kept], &[]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_fields_are_held_to_the_jobs_ranges_and_only_the_given_are_sent() {
        let ok = |args: Value| asked_triposr(&args).ok().unwrap_or_else(|| panic!("{args}"));
        assert_eq!(ok(json!({"target": "chat:a"})), Asked { format: Format::Glb, params: json!({}) });
        let all = ok(json!({"format": " OBJ ", "mc_resolution": 32, "remove_background": false, "extra": 1}));
        assert_eq!(all, Asked { format: Format::Obj, params: json!({"format": "obj", "mc_resolution": 32, "remove_background": false}) });
        assert_eq!(ok(json!({"mc_resolution": 320, "format": null})).params, json!({"mc_resolution": 320}));
        for bad in [json!({"format": "stl"}), json!({"format": 3}), json!({"mc_resolution": 31}), json!({"mc_resolution": 321}), json!({"mc_resolution": 64.5}), json!({"mc_resolution": "128"}), json!({"mc_resolution": -1}), json!({"remove_background": "yes"})] {
            let Err(refused) = asked_triposr(&bad) else { panic!("{bad} was taken") };
            assert!(refused.retryable, "{bad}: the model may correct it");
        }
    }

    /// What AI-Router said its TRELLIS.2 engines take, here an engine that runs one more
    /// pipeline than the documented two and makes no 4096 texture.
    fn said() -> Trellis2Engines {
        Trellis2Engines {
            formats: vec!["glb".to_string(), "obj".to_string()],
            pipelines: vec!["512".to_string(), "1024_cascade".to_string(), "1536_cascade".to_string()],
            texture_sizes: vec![512, 1024, 2048],
            ..Trellis2Engines::default()
        }
    }

    #[test]
    fn a_trellis2_call_is_held_to_what_ai_router_said_its_engines_take() {
        let engines = said();
        let ok = |args: Value| asked_trellis2(&args, &engines).ok().unwrap_or_else(|| panic!("{args}"));
        assert_eq!(ok(json!({"target": "chat:a"})), Asked { format: Format::Glb, params: json!({}) }, "AI-Router's defaults stand");
        let all = ok(json!({"format": "obj", "pipeline": " 1536_cascade ", "seed": 2_147_483_647u64, "texture_size": 1024, "remove_background": false, "mc_resolution": 128}));
        assert_eq!(all.format, Format::Obj);
        assert_eq!(all.params, json!({"format": "obj", "pipeline": "1536_cascade", "seed": 2_147_483_647u64, "texture_size": 1024, "remove_background": false}), "TripoSR's grid is not sent to TRELLIS.2 (AI-Router refuses it there)");
        for bad in [json!({"pipeline": "2048"}), json!({"pipeline": 512}), json!({"seed": -1}), json!({"seed": 2_147_483_648u64}), json!({"seed": 1.5}), json!({"texture_size": 4096}), json!({"texture_size": "1024"}), json!({"format": "stl"}), json!({"remove_background": 1})] {
            let Err(refused) = asked_trellis2(&bad, &engines) else { panic!("{bad} was taken") };
            assert!(refused.retryable, "{bad}: the model may correct it");
        }
        // What the engine does not make is not taken, though TripoSR makes it.
        let glb_only = Trellis2Engines { formats: vec!["glb".to_string()], ..said() };
        let refused = asked_trellis2(&json!({"format": "obj"}), &glb_only).err().unwrap();
        assert_eq!(refused.message, "format は glb のどれかです");
        assert!(asked_trellis2(&json!({"pipeline": "2048"}), &engines).err().unwrap().message.contains("512・1024_cascade・1536_cascade"));
    }

    #[test]
    fn every_code_of_the_mesh_job_has_a_sentence_and_never_the_engines_words() {
        for engine in [Engine::Triposr, Engine::Trellis2] {
            for code in ["out_of_memory", "invalid_params", "image_too_large", "unreadable_image", "unsupported_media", "conversion_failed", "engine_failed", "model_down", "model_busy", "service_not_allowed", "jobs_not_allowed", "output_too_large", "router_restarted", "job_timed_out", "router_unavailable"] {
                let said = failed(code, engine);
                assert!(!said.message.contains(code) && !said.message.contains("AI-Router でできませんでした"), "{code}: {}", said.message);
            }
            let other = told(&RouterFailure { code: "http_418".to_string(), temporary: true }, engine);
            assert_eq!((other.message.as_str(), other.retryable), ("3D を作れませんでした (http_418)", true));
        }
        // What may be changed is the engine's own.
        assert!(failed("out_of_memory", Engine::Triposr).message.contains("mc_resolution"));
        let trellis2 = failed("out_of_memory", Engine::Trellis2);
        assert!(trellis2.retryable && trellis2.message.contains("pipeline を 512") && trellis2.message.contains("seed") && !trellis2.message.contains("mc_resolution"));
        assert!(failed("invalid_params", Engine::Trellis2).message.contains("pipeline"));
    }

    #[test]
    fn a_job_names_the_engine_of_its_tool() {
        assert_eq!(serde_json::to_value(Engine::Triposr.family()).unwrap(), TRIPOSR);
        assert_eq!(serde_json::to_value(Engine::Trellis2.family()).unwrap(), TRELLIS2);
    }
}
