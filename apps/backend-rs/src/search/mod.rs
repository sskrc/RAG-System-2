//! Finding things: the photo search (three retrievers fused by rank, then
//! the filter bar as SQL and the reader's visibility) and the RAG search
//! over the text index. It reads through the
//! services and the stores; the API, the chat and the shares ask it.

pub mod photos;
pub mod rag;
