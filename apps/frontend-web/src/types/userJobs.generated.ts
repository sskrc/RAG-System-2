// Made from apps/backend-rs/src/services/user_jobs/mod.rs by its test
// `the_frontend_types_are_generated_from_the_jobs`. Not to be edited:
// run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types` and commit it.

export type JobKind = "conversion" | "upscale" | "separation" | "image-generation" | "music-generation";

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
 * The source file's name; none for a job that reads no file (a
 * generation).
 */
source_name: string | null, 
/**
 * What it makes, in order: one file, or several (a separation's stems,
 * a generation's images).
 */
outputs: Array<JobOutput>, save_to_storage: boolean, };

export type JobOutput = { 
/**
 * The file's name once taken in (the first free one), the download's
 * otherwise.
 */
name: string, 
/**
 * The file it made, once taken in.
 */
uuid: string | null, };
