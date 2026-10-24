//! A text cut into pieces an engine takes (at most `max` characters), at the
//! ends of sentences where it can: a long text is read piece by piece, and
//! each piece begins and ends where a voice would pause.

/// Characters a sentence ends at.
const STOPS: &[char] = &['。', '！', '？', '.', '!', '?', '\n', '…'];
/// Characters a clause ends at, the second choice for a sentence longer than `max`.
const PAUSES: &[char] = &['、', ',', ';', '；', ':', '：', ' ', '　'];

/// The pieces of `text`, in order, each of 1 to `max` characters, none of
/// them only white space. Nothing is dropped but the white space around a
/// piece.
pub fn pieces(text: &str, max: usize) -> Vec<String> {
    assert!(max > 0);
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let mut start = 0;
    while start < chars.len() {
        let end = (start + max).min(chars.len());
        let cut = if end == chars.len() {
            end
        } else {
            let window = &chars[start..end];
            // The last sentence end in the window, then the last pause, else
            // the window's own end. A stop closes over the characters that
            // follow it as a run (`?!`, `…」`).
            let at = |marks: &[char]| window.iter().rposition(|ch| marks.contains(ch)).map(|position| start + position + 1);
            at(STOPS).or_else(|| at(PAUSES)).unwrap_or(end)
        };
        let piece: String = chars[start..cut].iter().collect();
        let piece = piece.trim();
        if !piece.is_empty() {
            out.push(piece.to_string());
        }
        start = cut;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_short_text_is_one_piece() {
        assert_eq!(pieces("  こんにちは。  ", 1000), ["こんにちは。"]);
        assert!(pieces("  \n ", 1000).is_empty());
    }

    #[test]
    fn a_long_text_is_cut_at_the_last_sentence_end_that_fits() {
        let text = "一つ目の文です。二つ目の文です。三つ目の文です。";
        assert_eq!(pieces(text, 18), ["一つ目の文です。二つ目の文です。", "三つ目の文です。"]);
    }

    #[test]
    fn a_sentence_longer_than_a_piece_is_cut_at_a_pause_then_anywhere() {
        assert_eq!(pieces("あいう、えおかきくけこ", 8), ["あいう、", "えおかきくけこ"]);
        assert_eq!(pieces("あいうえおかきくけこ", 4), ["あいうえ", "おかきく", "けこ"]);
    }

    #[test]
    fn nothing_is_lost_and_no_piece_is_too_long() {
        let text: String = (0..5000).map(|n| if n % 37 == 36 { '。' } else { 'あ' }).collect();
        let cut = pieces(&text, 1000);
        assert!(cut.iter().all(|piece| !piece.is_empty() && piece.chars().count() <= 1000));
        assert_eq!(cut.concat(), text);
        let english = "Hello there. ".repeat(300);
        let cut = pieces(&english, 1000);
        assert!(cut.iter().all(|piece| piece.chars().count() <= 1000));
        assert_eq!(cut.join(" ").split_whitespace().count(), 600);
    }
}
