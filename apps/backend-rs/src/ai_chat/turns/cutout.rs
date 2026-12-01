//! `image_remove_background`: a picture of the conversation's with its background
//! taken away, by AI-Router's `POST /v1/images/background-removal` (BiRefNet; AI-Router's
//! birefnet-background-removal-2026-12-01.md, here chat-background-removal-2026-12-01.md).
//!
//! The call is one request, not a job (a picture takes a second or two on a GPU): the
//! picture's bytes go in it and the PNG comes back in the answer, the way `speak`'s
//! sound does. AI-Router keeps nothing of either.
//!
//! - **What the model asks.** `target` (one of the conversation's pictures), `output`
//!   (`rgba`: the picture with the foreground's transparency; `mask`: the transparency
//!   alone, a grey PNG) and `background_removal_model` (a model AI-Router said). Both
//!   are held to what AI-Router said (`GET /v1/engines`, `background-removal`) before
//!   anything is asked: a call out of them is the model's to correct.
//! - **What is held here.** A picture larger than AI-Router takes (64 MiB) is not sent.
//!   The answer is a PNG (the client checks its signature) no larger than the holder's
//!   room.
//! - **What the model is told** is a sentence of this tool's own for each code AI-Router
//!   gave ([`told`]), never AI-Router's message.

use super::media::{ChatMedia, Failure, Made, CUTOUT};
use super::services::RouterFailure;
use crate::ai_chat::turns::files::Kind;
use ai_harness::*;
use ai_router_client::engines::BackgroundRemovalEngines;
use ai_router_client::services::CutOutput;
use serde_json::{json, Value};

/// The largest picture AI-Router takes (its `image_too_large` past it, as OCR's).
const INPUT_MAX_BYTES: u64 = 64 << 20;

/// What a call asks of AI-Router, as the call said it.
#[derive(Debug, PartialEq, Eq)]
struct Asked {
    output: CutOutput,
    model: Option<String>,
}

/// The fields of a call held to what AI-Router said (`said`; nothing said: the
/// outputs AI-Router's documents name, and any model, for AI-Router to judge).
fn asked(args: &Value, said: Option<&BackgroundRemovalEngines>) -> Result<Asked, Failure> {
    let given = |key: &str| args.get(key).filter(|value| !value.is_null());
    let outputs = outputs_of(said);
    let output = match given("output") {
        None => CutOutput::Rgba,
        Some(value) => {
            let named = value.as_str().map(|text| text.trim().to_ascii_lowercase());
            outputs
                .iter()
                .copied()
                .find(|output| named.as_deref() == Some(output.as_str()))
                .ok_or_else(|| Failure::retryable(format!("output は {} のどれかです", outputs.iter().map(|output| output.as_str()).collect::<Vec<_>>().join("・"))))?
        }
    };
    let model = match given("background_removal_model") {
        None => None,
        Some(value) => {
            let Some(id) = value.as_str().map(str::trim).filter(|id| !id.is_empty()) else {
                return Err(Failure::retryable("background_removal_model はモデルの id (文字列) です"));
            };
            let models = said.map(|said| said.models.as_slice()).unwrap_or_default();
            if !models.is_empty() && !models.iter().any(|model| model.id == id) {
                let ids: Vec<&str> = models.iter().map(|model| model.id.as_str()).collect();
                return Err(Failure::retryable(format!("background_removal_model は {} のどれかです", ids.join("・"))));
            }
            Some(id.to_string())
        }
    };
    Ok(Asked { output, model })
}

/// The outputs AI-Router said its engines make, of the ones this tool knows; none
/// said: both (AI-Router's documents).
fn outputs_of(said: Option<&BackgroundRemovalEngines>) -> Vec<CutOutput> {
    let named: Vec<CutOutput> = said.map(|said| said.outputs.iter().filter_map(|output| CutOutput::of(output)).collect()).unwrap_or_default();
    if named.is_empty() {
        CutOutput::ALL.to_vec()
    } else {
        named
    }
}

/// `image_remove_background`'s definition: the models AI-Router said, with the words
/// it gives each, the first being its default, and the outputs it makes.
pub(super) fn def_cutout(offer: &Offer) -> ToolDef {
    let said = offer.liveness.background_removal();
    let mut description = "画像の背景を取り除き、背景が透明な PNG を新しいファイルとして作ります (元の画像は変えません)。人物・物・動物など、前景の切り抜きに使います。作ったファイルは chat:<id> で返ります。".to_string();
    let outputs: Vec<&str> = outputs_of(said).iter().map(|output| output.as_str()).collect();
    let mut properties = serde_json::Map::new();
    properties.insert("target".to_string(), json!({"type": "string", "description": "chat:<id> の形の画像のファイル。"}));
    properties.insert(
        "output".to_string(),
        json!({"type": "string", "enum": outputs, "description": "rgba (省略時): 元の色で、背景が透明な画像。mask: 前景の形だけの白黒の画像 (白が前景)。"}),
    );
    let mut model = json!({"type": "string", "description": "背景を取り除くモデルの id (省略すると先頭のモデル)。"});
    if let Some(models) = said.map(|said| &said.models).filter(|models| !models.is_empty()) {
        let each: Vec<String> = models
            .iter()
            .map(|model| {
                let words = [model.label.as_deref().unwrap_or_default().trim(), model.description.as_deref().unwrap_or_default().trim()].into_iter().filter(|text| !text.is_empty()).collect::<Vec<_>>().join("、");
                if words.is_empty() {
                    model.id.clone()
                } else {
                    format!("{} ({})", model.id, ai_harness::text::trim_text(&words, 80))
                }
            })
            .collect();
        description.push_str(&format!("モデル (background_removal_model) は次から選べます: {}。省略すると {} です。", each.join("。"), models[0].id));
        model["enum"] = json!(models.iter().map(|model| model.id.as_str()).collect::<Vec<_>>());
    }
    properties.insert("background_removal_model".to_string(), model);
    tool_def(CUTOUT, &description, object_schema(Value::Object(properties), &["target"]))
}

/// What the model is told when AI-Router did not take the background away, for the
/// code it gave (or the chat's own word when no answer came).
fn told(failure: &RouterFailure) -> Failure {
    let (message, retryable) = match failure.code.as_str() {
        "image_too_large" | "payload_too_large" => ("画像が大きすぎます (背景を取り除けるのは 3,600 万画素・64 MiB まで)", false),
        "unreadable_image" | "unsupported_media" => ("画像を読めませんでした。画像として壊れていないか確かめてください", false),
        "engine_rejected" | "unsupported" | "invalid_params" => ("背景を取り除く機械が、この指定を受け付けませんでした。background_removal_model を省略して、もう一度頼んでください", true),
        "service_not_allowed" | "model_not_found" => ("この会話では、背景を取り除けません", false),
        "model_down" | "router_unavailable" | "upstream_error" | "unavailable" => ("背景を取り除く機械が使えません。しばらくしてからもう一度頼んでください", true),
        "model_busy" | "rows_busy" | "queue_full" | "too_many_running" | "rate_limited" => ("背景を取り除く機械が混んでいます。しばらくしてからもう一度頼んでください", true),
        "out_of_memory" => ("背景を取り除く機械のメモリが足りませんでした。小さな画像にするか、しばらくしてからもう一度頼んでください", true),
        "output_too_large" => ("できた画像を置く場所に入りませんでした (ファイルが大きすぎるか、置き場がいっぱいです)", false),
        "unreadable_answer" => ("背景を取り除く機械の答えを読めませんでした", false),
        _ => return Failure { message: format!("背景を取り除けませんでした ({})", failure.code), retryable: failure.temporary },
    };
    Failure { message: message.to_string(), retryable }
}

impl ChatMedia {
    /// The picture `target` names with its background taken away: a PNG kept as the holder's file.
    pub(super) async fn remove_background(&self, args: &Value) -> Result<Made, Failure> {
        let Asked { output, model } = asked(args, self.background_removal())?;
        let (record, path) = self.input_of(field_str(args, "target").unwrap_or_default(), &[Kind::Image])?;
        if record.bytes > INPUT_MAX_BYTES {
            return Err(told(&RouterFailure { code: "image_too_large".to_string(), temporary: false }));
        }
        let bytes = tokio::fs::read(&path).await.map_err(|_| Failure::fatal("画像を読めません"))?;
        let router = self.router()?;
        let scratch = self.scratch()?;
        let cut = router.remove_background(&record.name, bytes, model.as_deref(), output, scratch.cap()).await.map_err(|failure| told(&failure))?;
        {
            use tokio::io::AsyncWriteExt;
            let file = rag_core::converter::create_output(scratch.path()).map_err(|_| Failure::fatal("作業の置き場に書けませんでした"))?;
            let mut file = tokio::fs::File::from_std(file);
            file.write_all(&cut).await.map_err(|_| Failure::fatal("作業の置き場に書けませんでした"))?;
            file.flush().await.map_err(|_| Failure::fatal("作業の置き場に書けませんでした"))?;
        }
        let stem = record.name.rsplit_once('.').map_or(record.name.as_str(), |(stem, _)| stem);
        let suffix = match output {
            CutOutput::Rgba => "nobg",
            CutOutput::Mask => "mask",
        };
        let name = format!("{}-{suffix}.png", ai_harness::text::trim_text(stem, 80));
        let kept = self.keep(scratch, &name, "image/png", Kind::Image).await?;
        Ok(Made::of_files(vec![kept], &[]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ai_contract::engine::BackgroundRemovalModel;

    fn said() -> BackgroundRemovalEngines {
        let model = |id: &str| BackgroundRemovalModel { id: id.to_string(), label: None, description: None };
        BackgroundRemovalEngines { models: vec![model("general"), model("matting"), model("lite")], outputs: vec!["rgba".to_string(), "mask".to_string()], max_pixels: Some(36_000_000) }
    }

    #[test]
    fn a_call_is_held_to_what_ai_router_said_before_anything_is_asked() {
        let engines = said();
        let ok = |args: Value| asked(&args, Some(&engines)).ok().unwrap_or_else(|| panic!("{args}"));
        assert_eq!(ok(json!({"target": "chat:a"})), Asked { output: CutOutput::Rgba, model: None }, "AI-Router's defaults stand");
        assert_eq!(ok(json!({"output": " MASK ", "background_removal_model": " matting "})), Asked { output: CutOutput::Mask, model: Some("matting".to_string()) });
        assert_eq!(ok(json!({"output": null, "background_removal_model": null})), Asked { output: CutOutput::Rgba, model: None });
        for bad in [json!({"output": "png"}), json!({"output": 1}), json!({"background_removal_model": "u2net"}), json!({"background_removal_model": ""}), json!({"background_removal_model": 3})] {
            let Err(refused) = asked(&bad, Some(&engines)) else { panic!("{bad} was taken") };
            assert!(refused.retryable, "{bad}: the model may correct it");
        }
        assert!(asked(&json!({"background_removal_model": "u2net"}), Some(&engines)).err().unwrap().message.contains("general・matting・lite"));
        // An engine that makes the picture alone does not take a mask.
        let rgba_only = BackgroundRemovalEngines { outputs: vec!["rgba".to_string()], ..said() };
        assert_eq!(asked(&json!({"output": "mask"}), Some(&rgba_only)).err().unwrap().message, "output は rgba のどれかです");
        // Nothing said: both outputs, and any model for AI-Router to judge.
        assert_eq!(asked(&json!({"output": "mask", "background_removal_model": "any"}), None).ok(), Some(Asked { output: CutOutput::Mask, model: Some("any".to_string()) }));
    }

    /// A machine whose AI-Router said what a background removal takes (or nothing).
    struct Said(Option<BackgroundRemovalEngines>);
    impl ai_harness::Reachability for Said {
        fn deployment(&self) -> &dyn ai_harness::Deployment {
            static MACHINE: std::sync::OnceLock<ai_harness::FixedDeployment> = std::sync::OnceLock::new();
            MACHINE.get_or_init(Default::default)
        }
        fn background_removal(&self) -> Option<&BackgroundRemovalEngines> {
            self.0.as_ref()
        }
    }

    #[test]
    fn the_definition_names_the_models_and_outputs_ai_router_said() {
        let settings = TurnSettings::default();
        let def = |said: Said| def_cutout(&Offer::new(&settings, &said, &[]));
        let told = def(Said(Some(BackgroundRemovalEngines { outputs: vec!["rgba".to_string()], ..said() })));
        assert_eq!(told.name, CUTOUT);
        let properties = &told.parameters["properties"];
        assert_eq!(properties["background_removal_model"]["enum"], json!(["general", "matting", "lite"]));
        assert_eq!(properties["output"]["enum"], json!(["rgba"]));
        assert!(told.description.contains("省略すると general"));
        assert_eq!(told.parameters["required"], json!(["target"]));
        // Nothing said: both outputs, and no list of models.
        let unsaid = def(Said(None));
        assert_eq!(unsaid.parameters["properties"]["output"]["enum"], json!(["rgba", "mask"]));
        assert!(unsaid.parameters["properties"]["background_removal_model"].get("enum").is_none());
    }

    #[test]
    fn every_code_has_a_sentence_and_never_the_routers_words() {
        for code in ["image_too_large", "unreadable_image", "engine_rejected", "service_not_allowed", "model_down", "router_unavailable", "upstream_error", "model_busy", "rate_limited", "out_of_memory", "output_too_large", "unreadable_answer"] {
            let said = told(&RouterFailure { code: code.to_string(), temporary: false });
            assert!(!said.message.contains(code) && !said.message.contains("AI-Router でできませんでした"), "{code}: {}", said.message);
        }
        let other = told(&RouterFailure { code: "http_418".to_string(), temporary: true });
        assert_eq!((other.message.as_str(), other.retryable), ("背景を取り除けませんでした (http_418)", true));
    }
}
