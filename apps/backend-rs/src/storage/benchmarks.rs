//! The numbers the benchmarks measure (architecture-review-pools-2026-10-17.md,
//! AR-18): each pool's at startup, which sets the order the pools are read
//! in, and the mount's when an admin asks ([`measure_mount`],
//! architecture-review-benchmark-2026-10-17.md, AR-23). They are numbers
//! only: the set of pools is [`PoolSet`]'s.

use crate::storage::pools::PoolSet;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::time::Instant;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PerformanceStats {
    pub latency_us: u64,
    pub seq_read_mbps: f64,
    pub seq_write_mbps: f64,
    pub rand_read_iops: f64,
}

#[derive(Debug, Default)]
pub struct Benchmarks {
    /// Pool path → its numbers.
    pools: Mutex<HashMap<String, PerformanceStats>>,
}

impl Benchmarks {
    pub fn pool(&self, path: &str) -> Option<PerformanceStats> {
        self.pools.lock().get(path).cloned()
    }

    /// Measure every online pool, keep the numbers, and read the pools
    /// fastest first from then on. The set of pools is not changed: a pool
    /// offline now keeps its place after the measured ones, to be used again
    /// when its disk is back.
    // Its only caller is gated out under `cargo test` (see
    // `Storage::start_benchmarks`), which would otherwise make this read as
    // dead code there.
    #[cfg_attr(test, allow(dead_code))]
    pub(crate) fn run_pools(&self, pools: &PoolSet) {
        tracing::info!("running full storage benchmarks for performance analysis");
        use rand::RngCore;

        let pools_snapshot = pools.online();
        let mut temporary_stats: HashMap<String, PerformanceStats> = HashMap::new();

        for pool in pools_snapshot.iter() {
            let test_file = PathBuf::from(&pool.path).join(".benchmark_full");
            let chunk_size = 1024 * 1024; // 1MB
            let num_chunks = 512; // 512MB total
            let mut data = vec![0u8; chunk_size];
            // Use random data to bypass deduplication
            rand::thread_rng().fill_bytes(&mut data);

            // 1. Sequential Write
            let start_write = Instant::now();
            let mut file = match std::fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .open(&test_file)
            {
                Ok(f) => f,
                Err(e) => {
                    tracing::warn!(pool = pool.path, error = %e, "benchmark write open failed");
                    continue;
                }
            };

            for _ in 0..num_chunks {
                if let Err(e) = file.write_all(&data) {
                    tracing::warn!(pool = pool.path, error = %e, "benchmark write failed");
                    break;
                }
            }
            let _ = file.sync_all();
            let write_duration = start_write.elapsed();
            let seq_write_mbps = (num_chunks as f64) / write_duration.as_secs_f64();

            // Flush page cache so the read benchmark hits actual disk
            // Without this, Linux serves reads from RAM (inflated ~10x)
            {
                use std::os::unix::io::AsRawFd;
                let fd = file.as_raw_fd();
                let file_len = (num_chunks as i64) * (chunk_size as i64);
                unsafe {
                    libc::posix_fadvise(fd, 0, file_len, libc::POSIX_FADV_DONTNEED);
                }
            }
            drop(file); // Close write handle

            // 2. Sequential Read
            let start_read = Instant::now();
            let mut file = match std::fs::File::open(&test_file) {
                Ok(f) => f,
                Err(e) => {
                    tracing::warn!(pool = pool.path, error = %e, "benchmark read open failed");
                    continue;
                }
            };
            let mut buffer = vec![0u8; chunk_size];
            for _ in 0..num_chunks {
                if let Err(e) = file.read_exact(&mut buffer) {
                    tracing::warn!(pool = pool.path, error = %e, "benchmark read failed");
                    break;
                }
            }
            let read_duration = start_read.elapsed();
            let seq_read_mbps = (num_chunks as f64) / read_duration.as_secs_f64();

            // 3. Random Read (IOPS)
            // Perform 1000 random 4KB reads
            let num_rand_reads = 1000;
            let rand_buffer_size = 4096;
            let mut rand_buffer = vec![0u8; rand_buffer_size];
            let file_size = num_chunks as u64 * chunk_size as u64;
            let start_rand = Instant::now();
            for _ in 0..num_rand_reads {
                let offset = rand::random::<u64>() % (file_size - rand_buffer_size as u64);
                let _ = file.seek(SeekFrom::Start(offset));
                let _ = file.read_exact(&mut rand_buffer);
            }
            let rand_duration = start_rand.elapsed();
            let rand_read_iops = (num_rand_reads as f64) / rand_duration.as_secs_f64();

            // 4. Latency (already measured roughly, but let's do a dedicated small read)
            let start_lat = Instant::now();
            let _ = file.seek(SeekFrom::Start(0));
            let _ = file.read_exact(&mut rand_buffer);
            let latency_us = start_lat.elapsed().as_micros() as u64;

            let stats = PerformanceStats {
                latency_us,
                seq_read_mbps,
                seq_write_mbps,
                rand_read_iops,
            };

            tracing::info!(
                pool = pool.path,
                latency_us,
                seq_read_mibps = seq_read_mbps,
                seq_write_mibps = seq_write_mbps,
                rand_read_iops,
                "storage pool benchmark"
            );

            temporary_stats.insert(pool.path.clone(), stats);

            // Cleanup
            drop(file);
            let _ = std::fs::remove_file(&test_file);
        }

        pools.set_read_order(&rank(&temporary_stats));
        *self.pools.lock() = temporary_stats;
        tracing::info!("storage pools sorted by performance profile");
    }
}

/// Measures the mount (FUSE) in `folder`, a folder of the mounted tree: a
/// 128 MB file written, read, read at random places, then removed. What was
/// left in the folder by a run that did not finish is removed first.
pub fn measure_mount(folder: &std::path::Path) -> Result<PerformanceStats, String> {
    if let Ok(left) = std::fs::read_dir(folder) {
        for entry in left.flatten() {
            let _ = std::fs::remove_file(entry.path());
        }
    }
    let test_file = folder.join(uuid::Uuid::new_v4().to_string());
    tracing::info!(folder = %folder.display(), "running FUSE system benchmark");
    let measured = measure_file(&test_file);
    let _ = std::fs::remove_file(&test_file);
    let stats = measured?;
    tracing::info!(
        latency_us = stats.latency_us,
        seq_read_mibps = stats.seq_read_mbps,
        seq_write_mibps = stats.seq_write_mbps,
        rand_read_iops = stats.rand_read_iops,
        "FUSE performance"
    );
    Ok(stats)
}

fn measure_file(test_file: &std::path::Path) -> Result<PerformanceStats, String> {
    use rand::RngCore;
    let chunk_size = 1024 * 1024; // 1MB
    let num_chunks = 128; // 128MB total
    let mut data = vec![0u8; chunk_size];
    rand::thread_rng().fill_bytes(&mut data);

    // 1. Sequential Write
    let start_write = Instant::now();
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(test_file)
        .map_err(|e| format!("could not create the benchmark file: {e}"))?;
    for _ in 0..num_chunks {
        file.write_all(&data).map_err(|e| format!("could not write the benchmark file: {e}"))?;
    }
    let _ = file.sync_all();
    let write_duration = start_write.elapsed();
    let seq_write_mbps = (num_chunks as f64) / write_duration.as_secs_f64();

    // Flush page cache so read benchmark measures FUSE overhead, not RAM speed
    {
        use std::os::unix::io::AsRawFd;
        let fd = file.as_raw_fd();
        let file_len = (num_chunks as i64) * (chunk_size as i64);
        unsafe {
            libc::posix_fadvise(fd, 0, file_len, libc::POSIX_FADV_DONTNEED);
        }
    }
    drop(file); // Close write handle

    // 2. Sequential Read
    let start_read = Instant::now();
    let mut file = std::fs::File::open(test_file).map_err(|e| format!("could not open the benchmark file: {e}"))?;
    let mut buffer = vec![0u8; chunk_size];
    for _ in 0..num_chunks {
        file.read_exact(&mut buffer).map_err(|e| format!("could not read the benchmark file: {e}"))?;
    }
    let read_duration = start_read.elapsed();
    let seq_read_mbps = (num_chunks as f64) / read_duration.as_secs_f64();

    // 3. Random Read (IOPS)
    let num_rand_reads = 500; // Fewer for FUSE
    let rand_buffer_size = 4096;
    let mut rand_buffer = vec![0u8; rand_buffer_size];
    let file_size = num_chunks as u64 * chunk_size as u64;
    let start_rand = Instant::now();
    for _ in 0..num_rand_reads {
        let offset = rand::random::<u64>() % (file_size - rand_buffer_size as u64);
        let _ = file.seek(SeekFrom::Start(offset));
        let _ = file.read_exact(&mut rand_buffer);
    }
    let rand_duration = start_rand.elapsed();
    let rand_read_iops = (num_rand_reads as f64) / rand_duration.as_secs_f64();

    // 4. Latency
    let start_lat = Instant::now();
    let _ = file.seek(SeekFrom::Start(0));
    let _ = file.read_exact(&mut rand_buffer);
    let latency_us = start_lat.elapsed().as_micros() as u64;

    Ok(PerformanceStats {
        latency_us,
        seq_read_mbps,
        seq_write_mbps,
        rand_read_iops,
    })
}

/// The measured pools in read order: by sequential read speed (fastest
/// first), then latency.
fn rank(stats: &HashMap<String, PerformanceStats>) -> Vec<String> {
    let mut measured: Vec<(&String, &PerformanceStats)> = stats.iter().collect();
    measured.sort_by(|(_, a), (_, b)| {
        b.seq_read_mbps
            .partial_cmp(&a.seq_read_mbps)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.latency_us.cmp(&b.latency_us))
    });
    measured.into_iter().map(|(path, _)| path.clone()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::config::StoragePool;

    fn stats(read: f64, latency: u64) -> PerformanceStats {
        PerformanceStats { latency_us: latency, seq_read_mbps: read, seq_write_mbps: 0.0, rand_read_iops: 0.0 }
    }

    /// AR-18: the benchmark measures the online pools only. A pool that was
    /// offline then stays, after the measured ones, so it is used again once
    /// its disk is back.
    #[test]
    fn the_ranking_keeps_pools_it_did_not_measure() {
        let pools = PoolSet::new(
            ["slow", "offline", "fast"]
                .iter()
                .map(|name| StoragePool { path: format!("/p/{name}"), group: (*name).to_string() })
                .collect(),
        );
        let measured = HashMap::from([("/p/slow".to_string(), stats(100.0, 900)), ("/p/fast".to_string(), stats(900.0, 100))]);
        pools.set_read_order(&rank(&measured));
        let order: Vec<String> = pools.online().into_iter().map(|pool| pool.path).collect();
        assert_eq!(order, ["/p/fast", "/p/slow", "/p/offline"]);
    }
}
