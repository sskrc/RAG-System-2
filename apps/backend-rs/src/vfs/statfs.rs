use crate::vfs::def::VirtualFS;
use fuser::ReplyStatfs;
use crate::vfs::def::Caller;

/// Free inodes reported: the store has no limit of its own, and 0 made
/// `df -i` print nothing and could read as "full" to a tool that checks
/// (fuse-terminal-audit-2026-12-15.md F10).
const FREE_INODES: u64 = u32::MAX as u64;

impl VirtualFS {
    pub fn statfs(&self, _req: &Caller, _ino: u64, reply: ReplyStatfs) {
        let (total_blocks, free_blocks, avail_blocks, block_size) = self.sources.native().statfs();
        let used_inodes = self.metadata.highest_inode().unwrap_or(0);

        reply.statfs(
            total_blocks,
            free_blocks,
            avail_blocks,
            used_inodes + FREE_INODES, // files (inodes)
            FREE_INODES,               // f_ffree
            block_size,
            crate::common::names::MAX_COMPONENT_BYTES as u32,
            block_size,
        );
    }
}
