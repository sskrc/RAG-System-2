//! Work that blocks, done where an async task is.

/// `work`, on a thread the async runtime may block: the runtime's other tasks
/// move off a worker of a multi-threaded runtime while it runs. Elsewhere (no
/// runtime, a current-thread one) it just runs.
///
/// For work that borrows from its caller, or a `drop`; what owns its data goes
/// to `tokio::task::spawn_blocking`.
pub fn in_place<R>(work: impl FnOnce() -> R) -> R {
    match tokio::runtime::Handle::try_current() {
        Ok(handle) if handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread => tokio::task::block_in_place(work),
        _ => work(),
    }
}
