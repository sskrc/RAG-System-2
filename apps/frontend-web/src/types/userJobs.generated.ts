// Made from apps/backend-rs/src/services/user_jobs/mod.rs by its test
// `the_frontend_types_are_generated_from_the_jobs`. Not to be edited:
// run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types` and commit it.

export type JobKind = "conversion" | "upscale";

export type JobState = "pending" | "running" | "completed" | "failed" | "cancelled";

export type UserJob = { id: string, kind: JobKind, state: JobState, 
/**
 * Why it failed.
 */
error: string | null, 
/**
 * 0 to 100.
 */
progress: number, 
/**
 * What it is doing now, as its work says it ("queued", "upscaling").
 */
stage: string | null, 
/**
 * Unix seconds.
 */
created_at: number, 
/**
 * The source file's name.
 */
source_name: string, 
/**
 * What it makes: the file's name once taken in (the first free one),
 * the download's otherwise.
 */
output_name: string, 
/**
 * The file it made, once taken in.
 */
output_uuid: string | null, save_to_storage: boolean, };
