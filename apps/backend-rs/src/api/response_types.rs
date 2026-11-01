//! The TypeScript types of the API's answers, written by the test below
//! (architecture-review-api-routes-2026-10-18.md). The web app read these
//! answers through types it wrote by hand, two or three of them per answer,
//! which drifted from the structs (AR-83).
//!
//! The answers the AI side reads (the AI status, the chat's preferences and
//! conversations, the AI backends' report: what the chat and the admin screen
//! of the AI-Router are made of) go to the workspace package `apps/ai-types`;
//! the web app's own answers stay in its `src/types/api.generated.ts`
//! (ai-types-package-2026-11-01.md).

#[cfg(test)]
mod tests {
    use crate::ai_chat::{
        AiModels, AiStatus, CaptionModelRow, CaptionModelState, ChatModelKind, ChatModelRow, ChatModelState, FeatureState, NativeModelState, VoiceTranscript,
        ResourcePolicy, WebSearchState,
    };
    use crate::services::assignments::{AssignableModel, ModelKind};
    use crate::api::ai_backends::{AiBackendRow, AiBackendsReport, AutoAnswers, PinnedSetting, PurposeRows};
    use crate::common::config::RowReach;
    use crate::api::photos::{
        AssignClusterRequest, CreatePersonGroupRequest, CreatePersonRequest, FaceClusterPage, FaceMoveRequest, MergePersonRequest,
        MovePeopleToPersonGroupRequest, PatchPersonGroupRequest, PatchPersonRequest, PhotoAssetDetailResponse, PhotoAssetResponse,
    };
    use crate::api::ai_chat_preferences::{ChatPreferences, ChatPreferencesUpdate};
    use crate::api::ai_chat_view::{MessageDetails, MessageView, SessionDetailResponse};
    use crate::api::music_score::{ScoreRender, ScoreRenderRequest};
    use crate::common::music_score as score;
    use crate::benchmarks::{StartupBenchmarkItem, StartupBenchmarksSnapshot};
    use crate::stores::ai_chat_store::{ChatAttachmentRow, ChatSession, MessageRole, MessageStatus};
    use crate::api::service_health::ServiceHealthReply;
    use crate::common::build_version::BuildVersion;
    use crate::api::shares::{ShareListing, ShareListingTarget};
    use crate::services::speech::SpeechEngine;
    use crate::services::storyboards::StoryboardLayout;
    use crate::common::ai_service_client::music::{MusicCapabilities, MusicLength, MusicPlan, ScoreDialect};
    use crate::common::ai_service_client::{EngineAbout, Voice};
    use crate::common::ai_service_client::heavy::Credit;
    use crate::api::system::{
        CpuStats, DatabaseStats, FuseBenchmark, HostStats, MemoryStats, MountStats, StorageStats, SystemStats, UsageNode,
    };
    use crate::services::ai_router::{AiRouterServiceStatus, AiRouterStatus};
    use crate::services::index_router::EmbeddingIndexStatus;
    use crate::services::liveness::{Reach, ServiceHealth};
    use crate::storage::{PerformanceStats, PoolStats};
    use crate::stores::db::{HistogramSnapshot, WriterHoldSite, WriterHoldSnapshot};
    use crate::stores::photo_store::{ManualStatus, PhotoAsset, PhotoAssetFace, PhotoFaceCluster, PhotoPerson, PhotoPersonGroup};
    use crate::stores::task_queue_store::{FailedTaskView, PendingTaskView, QueueCounts, QueueStatus, RunningTaskView};
    use crate::common::source_scan::{settle_generated, GeneratedHome};
    use ts_rs::TS;

    #[test]
    fn the_frontend_types_are_generated_from_the_answers() {
        let cfg = ts_rs::Config::new().with_large_int("number");
        let exported = |declaration: String| match declaration.strip_prefix("type ") {
            Some(rest) => format!("export type {rest}\n\n"),
            None => format!("{}\n\n", declaration.replacen("\ntype ", "\nexport type ", 1)),
        };
        let mut out = String::from(
            "// Made from the API's answer types (apps/backend-rs/src/api/response_types.rs)\n\
             // by its test `the_frontend_types_are_generated_from_the_answers`. Not to be\n\
             // edited: run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types` and commit it.\n\n\
             import type { ArbiterSnapshot } from '@rag-system/ai-types/arbiter';\n\
             import type { Reach } from '@rag-system/ai-types/aiApi';\n\n",
        );
        for declaration in [
            // The gallery.
            PhotoAsset::decl(&cfg),
            PhotoAssetResponse::decl(&cfg),
            ManualStatus::decl(&cfg),
            PhotoAssetFace::decl(&cfg),
            PhotoAssetDetailResponse::decl(&cfg),
            PhotoPerson::decl(&cfg),
            PhotoPersonGroup::decl(&cfg),
            PhotoFaceCluster::decl(&cfg),
            FaceClusterPage::<PhotoFaceCluster>::decl(&cfg),
            // What the people and faces routes take (photoPeopleApi.ts).
            CreatePersonRequest::decl(&cfg),
            PatchPersonRequest::decl(&cfg),
            MergePersonRequest::decl(&cfg),
            AssignClusterRequest::decl(&cfg),
            FaceMoveRequest::decl(&cfg),
            CreatePersonGroupRequest::decl(&cfg),
            PatchPersonGroupRequest::decl(&cfg),
            MovePeopleToPersonGroupRequest::decl(&cfg),
            // A video's storyboard (the seek bar's frames).
            StoryboardLayout::decl(&cfg),
            // Reading aloud.
            SpeechEngine::decl(&cfg),
            EngineAbout::decl(&cfg),
            Credit::decl(&cfg),
            Voice::decl(&cfg),
            // A score drawn by the score viewer (`music_score`).
            ScoreRenderRequest::decl(&cfg),
            ScoreRender::decl(&cfg),
            score::Summary::decl(&cfg),
            score::SectionSummary::decl(&cfg),
            score::Problem::decl(&cfg),
            score::ProblemCode::decl(&cfg),
            score::Voice::decl(&cfg),
            // Share links.
            ShareListing::decl(&cfg),
            ShareListingTarget::decl(&cfg),
            // The dashboard.
            MusicCapabilities::decl(&cfg),
            MusicLength::decl(&cfg),
            MusicPlan::decl(&cfg),
            ScoreDialect::decl(&cfg),
            ServiceHealth::decl(&cfg),
            BuildVersion::decl(&cfg),
            ServiceHealthReply::decl(&cfg),
            QueueCounts::decl(&cfg),
            RunningTaskView::decl(&cfg),
            PendingTaskView::decl(&cfg),
            FailedTaskView::decl(&cfg),
            QueueStatus::decl(&cfg),
            PerformanceStats::decl(&cfg),
            PoolStats::decl(&cfg),
            FuseBenchmark::decl(&cfg),
            HistogramSnapshot::decl(&cfg),
            WriterHoldSite::decl(&cfg),
            WriterHoldSnapshot::decl(&cfg),
            CpuStats::decl(&cfg),
            MemoryStats::decl(&cfg),
            StorageStats::decl(&cfg),
            DatabaseStats::decl(&cfg),
            HostStats::decl(&cfg),
            MountStats::decl(&cfg),
            SystemStats::decl(&cfg),
            UsageNode::decl(&cfg),
        ] {
            out.push_str(&exported(declaration));
        }
        settle_generated(GeneratedHome::Web, "api.generated.ts", &(out.trim_end().to_string() + "\n"));
        let mut ai = String::from(
            "// Made from the API's answer types (apps/backend-rs/src/api/response_types.rs)\n\
             // by its test `the_frontend_types_are_generated_from_the_answers`. Not to be\n\
             // edited: run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types` and commit it.\n\n\
             import type { Purpose, ThinkingLevel, ThinkingSupport, ThinkingWire } from './aiSettings.generated';\n\n",
        );
        for declaration in [
            // What a service answers to a reach check (the dashboard's, and an AI backend row's).
            Reach::decl(&cfg),
            // The AI status (the chat's model menu, the dashboard).
            ChatModelKind::decl(&cfg),
            ChatModelRow::decl(&cfg),
            ChatModelState::decl(&cfg),
            CaptionModelRow::decl(&cfg),
            CaptionModelState::decl(&cfg),
            NativeModelState::decl(&cfg),
            AiModels::decl(&cfg),
            FeatureState::decl(&cfg),
            WebSearchState::decl(&cfg),
            ResourcePolicy::decl(&cfg),
            StartupBenchmarkItem::decl(&cfg),
            StartupBenchmarksSnapshot::decl(&cfg),
            AiStatus::decl(&cfg),
            VoiceTranscript::decl(&cfg),
            // The user's instructions to the chat (settings).
            ChatPreferences::decl(&cfg),
            ChatPreferencesUpdate::decl(&cfg),
            // The settings screen's AI backends.
            RowReach::decl(&cfg),
            AutoAnswers::decl(&cfg),
            AiBackendRow::decl(&cfg),
            ModelKind::decl(&cfg),
            AssignableModel::decl(&cfg),
            PurposeRows::decl(&cfg),
            PinnedSetting::decl(&cfg),
            AiRouterServiceStatus::decl(&cfg),
            EmbeddingIndexStatus::decl(&cfg),
            AiRouterStatus::decl(&cfg),
            AiBackendsReport::decl(&cfg),
            // A conversation as it opens, and a message's folded parts.
            ChatSession::decl(&cfg),
            MessageRole::decl(&cfg),
            MessageStatus::decl(&cfg),
            ChatAttachmentRow::decl(&cfg),
            MessageView::decl(&cfg),
            SessionDetailResponse::decl(&cfg),
            MessageDetails::decl(&cfg),
        ] {
            ai.push_str(&exported(declaration));
        }
        settle_generated(GeneratedHome::AiTypes, "aiApi.generated.ts", &(ai.trim_end().to_string() + "\n"));
    }
}
