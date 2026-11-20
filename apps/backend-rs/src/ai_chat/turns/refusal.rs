//! Why a turn was not started: a short code, and when to try again. The words
//! are the screen's (`chat_line::chat_trouble`); nothing here is an HTTP answer.

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    code: &'static str,
    retry_after: Option<u64>,
}

impl Refusal {
    pub fn new(code: &'static str) -> Self {
        Self { code, retry_after: None }
    }

    /// Tell the caller to try again in `seconds`.
    pub fn retry_after(mut self, seconds: u64) -> Self {
        self.retry_after = Some(seconds);
        self
    }

    pub fn code(&self) -> &'static str {
        self.code
    }

    pub fn retry_after_seconds(&self) -> Option<u64> {
        self.retry_after
    }
}

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.code)
    }
}

impl std::error::Error for Refusal {}

impl From<super::caller::NotItsUser> for Refusal {
    fn from(_: super::caller::NotItsUser) -> Self {
        Refusal::new("end_user_mismatch")
    }
}
