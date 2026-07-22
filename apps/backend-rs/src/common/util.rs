pub fn is_text_content(data: &[u8]) -> bool {
    // Check first 1024 bytes for null byte
    let check_len = std::cmp::min(data.len(), 1024);
    if check_len == 0 {
        return true;
    } // empty file is technically text

    let chunk = &data[..check_len];
    if chunk.contains(&0) {
        return false;
    }

    // Additional heuristics can be added here
    true
}

pub fn hash_password(password: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(password.as_bytes());
    format!("{:x}", hasher.finalize())
}
