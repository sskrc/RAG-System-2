use crate::vfs::def::VirtualFS;
use fuser::ReplyStatfs;
use crate::vfs::def::Caller;

impl VirtualFS {
    pub fn statfs(&self, _req: &Caller, _ino: u64, reply: ReplyStatfs) {
        let (total_blocks, free_blocks, avail_blocks, block_size) = self.sources.native().statfs();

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
