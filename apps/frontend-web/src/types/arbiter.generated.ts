// Made from apps/backend-rs/src/common/arbiter/mod.rs by its test
// `the_frontend_types_are_generated_from_the_snapshot`. Not to be edited:
// run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types` and commit it.

export type LeaseClass = "interactive" | "user_job" | "batch";

export type HolderSnapshot = { holder: string, class: LeaseClass, yielded: boolean, expires_in_seconds: number | null, };

export type GpuGroupSnapshot = { group: string, holder: HolderSnapshot | null, shared: Array<string>, chat_claimed: boolean, waiting: number, };

export type MediaClassSnapshot = { class: string, running: number, queued: number, };

export type MediaJobSnapshot = { slots: number, running: number, queued: number, by_class: Array<MediaClassSnapshot>, };

export type ArbiterSnapshot = { gpu: Array<GpuGroupSnapshot>, media: MediaJobSnapshot, };
