//! The TypeScript types of the API's answers, written by the test below
//! (architecture-review-api-routes-2026-10-18.md). The web app read these
//! answers through types it wrote by hand, two or three of them per answer,
//! which drifted from the structs (AR-83).
//!
//! The answers the chat reads of the app that hosts it (the AI status, the
//! chat's preferences and conversations, the jobs) are the contracts': their
//! types are in `ai-host-contract` (the chat's) and `ai-contract` (the jobs), whose
//! TypeScript comes with the packages `@sskrc/chat-types` and `@sskrc/ai-router-types`. What is written here is this app's own, in the web app's
//! `src/types/api.generated.ts`: the gallery, the dashboard, and the settings
//! screen's AI backends (`AiBackendsReport` and the router's status the app
//! builds from it), which only that screen reads (ai-types-package-2026-11-01.md).

#[cfg(test)]
mod tests {
    use crate::services::assignments::AssignableModel;
    use crate::api::ai_backends::{AiBackendsReport, PinnedSetting, PurposeRows};
    use crate::api::photos::{
        AssignClusterRequest, CreatePersonGroupRequest, CreatePersonRequest, FaceClusterPage, FaceMoveRequest, MergePersonRequest,
        MovePeopleToPersonGroupRequest, PatchPersonGroupRequest, PatchPersonRequest, PhotoAssetDetailResponse, PhotoAssetResponse,
    };
    use crate::api::music_score::{ScoreRender, ScoreRenderRequest};
    use crate::common::music_score as score;
    use crate::ai_chat::{ChatEngineStatus, ConnectionState, ConnectionStatus, McpFailureCode, McpServerState, McpServerStatus};
    use crate::api::service_health::ServiceHealthReply;
    use crate::common::build_version::BuildVersion;
    use crate::api::files::{ArchiveContents, SkipReason, SkippedItem};
    use crate::api::shares::{ShareListing, ShareListingTarget};
    use crate::common::archive::ArchiveEntry;
    use crate::services::speech::SpeechEngine;
    use crate::services::storyboards::StoryboardLayout;
    use ai_contract::music::{MusicCapabilities, MusicLength, MusicPlan, MusicQuality, ScoreDialect, ScoreFormat};
    use ai_contract::engine::{EngineAbout, Voice};
    use ai_contract::engine::Credit;
    use crate::api::system::{
        CpuStats, DatabaseStats, FuseBenchmark, HostStats, MemoryStats, MountStats, StorageStats, SystemStats, UsageNode,
    };
    use crate::services::ai_router::{AiRouterServiceStatus, AiRouterStatus};
    use crate::services::index_router::EmbeddingIndexStatus;
    use crate::services::liveness::{Reach, ServiceHealth};
    use crate::storage::{PerformanceStats, PoolStats};
    use crate::stores::db::{HistogramSnapshot, WriterHoldSite, WriterHoldSnapshot};
    use crate::stores::photo_store::{ManualStatus, PhotoAsset, PhotoAssetFace, PhotoFaceCluster, PhotoPerson, PhotoPersonGroup};
    use crate::stores::task_queue_store::{FailedTaskView, PendingTaskView, QueueCounts, QueueResources, QueueStatus, RunningTaskView};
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
             import type { Purpose } from './settings.generated';\n\
             import type { MediaJobSnapshot } from './mediaArbiter.generated';\n\n",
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
            // What a batch move or copy left out.
            SkippedItem::decl(&cfg),
            SkipReason::decl(&cfg),
            // What is in an archive.
            ArchiveContents::decl(&cfg),
            ArchiveEntry::decl(&cfg),
            // Share links.
            ShareListing::decl(&cfg),
            ShareListingTarget::decl(&cfg),
            // The dashboard.
            MusicCapabilities::decl(&cfg),
            MusicLength::decl(&cfg),
            MusicPlan::decl(&cfg),
            MusicQuality::decl(&cfg),
            ScoreFormat::decl(&cfg),
            ScoreDialect::decl(&cfg),
            ServiceHealth::decl(&cfg),
            BuildVersion::decl(&cfg),
            ServiceHealthReply::decl(&cfg),
            QueueCounts::decl(&cfg),
            RunningTaskView::decl(&cfg),
            PendingTaskView::decl(&cfg),
            FailedTaskView::decl(&cfg),
            QueueStatus::decl(&cfg),
            QueueResources::decl(&cfg),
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
            // What a service answers to a reach check (the dashboard's, and the router's below).
            Reach::decl(&cfg),
            // The settings screen's AI backends.
            AssignableModel::decl(&cfg),
            PurposeRows::decl(&cfg),
            PinnedSetting::decl(&cfg),
            AiRouterServiceStatus::decl(&cfg),
            EmbeddingIndexStatus::decl(&cfg),
            AiRouterStatus::decl(&cfg),
            AiBackendsReport::decl(&cfg),
            // The settings screen's chat engine status (ai-chat-engine-reload-2026-11-20.md).
            McpServerState::decl(&cfg),
            McpFailureCode::decl(&cfg),
            McpServerStatus::decl(&cfg),
            ConnectionState::decl(&cfg),
            ConnectionStatus::decl(&cfg),
            ChatEngineStatus::decl(&cfg),
        ] {
            out.push_str(&exported(declaration));
        }
        settle_generated(GeneratedHome::Web, "api.generated.ts", &(out.trim_end().to_string() + "\n"));
    }
}
