//! The arbiter of the machine's scarce resource that RAG-System itself uses:
//! the pool of heavy media processing ([`media`]) that every ffmpeg and
//! ImageMagick run takes a slot of, and an NVENC encode a share of. Another
//! process (the index worker) asks through the backend's internal API
//! ([`protocol`]). The GPU's order for the AI is AI-Router's, not here.
//!
//! How work is handed out, and which mechanism takes what, is the table in
//! docs/architecture.md.

pub mod media;
pub mod protocol;

use media::{MediaJobGate, MediaJobSnapshot};
use std::sync::OnceLock;

pub struct Arbiter {
    pub media: MediaJobGate,
}

static ARBITER: OnceLock<Arbiter> = OnceLock::new();

/// This process's arbiter. In another process than the backend, its media
/// pool is not used ([`media::use_backend_gate`]).
pub fn arbiter() -> &'static Arbiter {
    ARBITER.get_or_init(|| {
        let slots = media::configured_slot_count();
        tracing::info!(slots, "media pool: convert(image) > convert(media) > thumbnail > preview > index");
        Arbiter { media: MediaJobGate::new(slots) }
    })
}

/// What the arbiter holds and who waits, for the dashboard.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[cfg_attr(any(test, feature = "test-support"), derive(ts_rs::TS))]
pub struct ArbiterSnapshot {
    pub media: MediaJobSnapshot,
}

impl Arbiter {
    pub fn snapshot(&self) -> ArbiterSnapshot {
        ArbiterSnapshot { media: self.media.snapshot() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The dashboard's types are made from the snapshot's.
    #[test]
    fn the_frontend_types_are_generated_from_the_snapshot() {
        use ts_rs::TS;
        let cfg = ts_rs::Config::new().with_large_int("number");
        let exported = |declaration: String| match declaration.strip_prefix("type ") {
            Some(rest) => format!("export type {rest}\n\n"),
            None => format!("{}\n\n", declaration.replacen("\ntype ", "\nexport type ", 1)),
        };
        let mut out = String::from(
            "// Made from apps/backend-rs/core/src/arbiter/mod.rs by its test\n\
             // `the_frontend_types_are_generated_from_the_snapshot`. Not to be edited:\n\
             // run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types` and commit it.\n\n",
        );
        for declaration in [media::MediaClassSnapshot::decl(&cfg), MediaJobSnapshot::decl(&cfg), ArbiterSnapshot::decl(&cfg)] {
            out.push_str(&exported(declaration));
        }
        let out = out.trim_end().to_string() + "\n";
        crate::source_scan::settle_generated(crate::source_scan::GeneratedHome::Web, "mediaArbiter.generated.ts", &out);
    }
}
