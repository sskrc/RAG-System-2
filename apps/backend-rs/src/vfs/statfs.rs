use crate::vfs::def::VirtualFS;
use fuser::{ReplyStatfs, Request};

impl VirtualFS {
    pub fn statfs(&mut self, _req: &Request, _ino: u64, reply: ReplyStatfs) {
        let (total_blocks, free_blocks, avail_blocks, block_size) = self.metadata.statfs();

        reply.statfs(
            total_blocks,
            free_blocks,
            avail_blocks,
            0, // files (inodes)
            0, // f_ffree
            block_size,
            255, // Name max
            block_size,
        );
    }
}
