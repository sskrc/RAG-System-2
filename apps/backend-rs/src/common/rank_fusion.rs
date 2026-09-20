//! Combining several ranked lists into one order.
//!
//! Photo search asks three retrievers the same question — the image vector,
//! the caption/OCR text vectors and the lexical index — and they answer with
//! scores that are not comparable: a cosine against a CLIP vector, a cosine
//! against bge-m3, and a BM25 rank. Reciprocal rank fusion throws the scores
//! away and keeps only the positions, which is what makes the three
//! commensurable at all.

/// The constant in `1 / (k + rank)`. 60 is the value from the original RRF
/// paper and the one every implementation that has not tuned on its own data
/// uses; it damps the difference between the top few positions so one
/// retriever being very confident cannot alone decide the order.
pub const RRF_K: f64 = 60.0;

/// One retriever's answer: its identifier, how much it is trusted, and the
/// ids it returned, best first.
pub struct Ranking<'a, T> {
    pub name: &'a str,
    pub weight: f64,
    pub ids: &'a [T],
}

/// A fused row: the id, its score, and which retrievers found it.
#[derive(Debug, Clone, PartialEq)]
pub struct Fused<T> {
    pub id: T,
    pub score: f64,
    pub retrievers: Vec<String>,
}

/// Fuse the rankings, best first.
///
/// An id is scored `Σ weight / (RRF_K + position)` over the rankings that
/// contain it, so appearing in two lists beats appearing higher in one.
/// Ties break on the id's first appearance, which keeps the output stable
/// across identical calls — paging depends on that.
pub fn fuse<T: Clone + Eq + std::hash::Hash>(rankings: &[Ranking<'_, T>]) -> Vec<Fused<T>> {
    let mut order: Vec<T> = Vec::new();
    let mut index: std::collections::HashMap<T, usize> = std::collections::HashMap::new();
    let mut scores: Vec<f64> = Vec::new();
    let mut retrievers: Vec<Vec<String>> = Vec::new();

    for ranking in rankings {
        if ranking.weight <= 0.0 {
            continue;
        }
        for (position, id) in ranking.ids.iter().enumerate() {
            let slot = match index.get(id) {
                Some(slot) => *slot,
                None => {
                    let slot = order.len();
                    index.insert(id.clone(), slot);
                    order.push(id.clone());
                    scores.push(0.0);
                    retrievers.push(Vec::new());
                    slot
                }
            };
            scores[slot] += ranking.weight / (RRF_K + position as f64 + 1.0);
            if !retrievers[slot].iter().any(|name| name == ranking.name) {
                retrievers[slot].push(ranking.name.to_string());
            }
        }
    }

    let mut fused: Vec<(usize, Fused<T>)> = order
        .into_iter()
        .enumerate()
        .map(|(slot, id)| {
            (
                slot,
                Fused {
                    id,
                    score: scores[slot],
                    retrievers: retrievers[slot].clone(),
                },
            )
        })
        .collect();
    fused.sort_by(|(left_slot, left), (right_slot, right)| {
        right
            .score
            .partial_cmp(&left.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(left_slot.cmp(right_slot))
    });
    fused.into_iter().map(|(_, row)| row).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fuse_ids(rankings: &[Ranking<'_, i64>]) -> Vec<i64> {
        fuse(rankings).into_iter().map(|row| row.id).collect()
    }

    #[test]
    fn agreement_between_retrievers_outranks_one_strong_opinion() {
        let clip = [1_i64, 2, 3];
        let text = [4_i64, 2, 5];
        let order = fuse_ids(&[
            Ranking {
                name: "clip",
                weight: 1.0,
                ids: &clip,
            },
            Ranking {
                name: "text",
                weight: 1.0,
                ids: &text,
            },
        ]);
        // 2 is second in both lists; 1 and 4 are first in one and absent from
        // the other.
        assert_eq!(order[0], 2);
    }

    #[test]
    fn a_missing_retriever_changes_nothing_but_the_scale() {
        let clip = [7_i64, 8, 9];
        let empty: [i64; 0] = [];
        let with_empty = fuse_ids(&[
            Ranking {
                name: "clip",
                weight: 1.0,
                ids: &clip,
            },
            Ranking {
                name: "lexical",
                weight: 1.0,
                ids: &empty,
            },
        ]);
        assert_eq!(with_empty, vec![7, 8, 9]);
    }

    #[test]
    fn weight_zero_drops_a_retriever_entirely() {
        let clip = [1_i64];
        let text = [2_i64];
        let order = fuse_ids(&[
            Ranking {
                name: "clip",
                weight: 0.0,
                ids: &clip,
            },
            Ranking {
                name: "text",
                weight: 1.0,
                ids: &text,
            },
        ]);
        assert_eq!(order, vec![2]);
    }

    #[test]
    fn the_order_is_stable_so_paging_does_not_shuffle() {
        let a = [1_i64, 2];
        let b = [2_i64, 1];
        let first = fuse_ids(&[
            Ranking {
                name: "a",
                weight: 1.0,
                ids: &a,
            },
            Ranking {
                name: "b",
                weight: 1.0,
                ids: &b,
            },
        ]);
        let second = fuse_ids(&[
            Ranking {
                name: "a",
                weight: 1.0,
                ids: &a,
            },
            Ranking {
                name: "b",
                weight: 1.0,
                ids: &b,
            },
        ]);
        assert_eq!(first, second);
        assert_eq!(first, vec![1, 2]);
    }

    #[test]
    fn every_contributing_retriever_is_named() {
        let clip = [5_i64];
        let text = [5_i64];
        let fused = fuse(&[
            Ranking {
                name: "clip",
                weight: 1.0,
                ids: &clip,
            },
            Ranking {
                name: "text",
                weight: 1.0,
                ids: &text,
            },
        ]);
        assert_eq!(fused[0].retrievers, vec!["clip", "text"]);
    }
}
