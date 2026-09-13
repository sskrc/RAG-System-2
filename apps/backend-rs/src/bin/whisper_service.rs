fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    fs::common::logging::init();

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;
    runtime.block_on(fs::workers::whisper_service::run())
}
