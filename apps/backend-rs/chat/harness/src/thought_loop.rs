//! A step whose thinking goes round in a circle (chat-thinking-loop-2026-11-30.md).
//!
//! A model sometimes writes the same few paragraphs again and again in one
//! step's thinking and never gets out: on dev, a row wrote the same two
//! paragraphs 73 times until the user stopped the turn, and another 47 times
//! (66,000 characters) over whether to walk or drive to a car wash. Nothing of
//! it is new after the second round, and each round costs the window and the
//! user's wait. [`ThoughtLoop`] watches the thinking as it streams and says
//! when its tail is the same few units over and over; the step is then cut
//! and asked again without thinking (`AgentLoop::step`).
//!
//! It looks only at what comes back to back at the tail. How often a line
//! recurs across the whole thought says nothing: code, CSS and a plan's steps
//! legitimately come back many times. Its numbers were checked against the
//! 145 stored thoughts of dev longer than 2,000 characters: both loops were
//! found (at 4,600 and 7,600 characters), and nothing else.

use std::collections::{HashSet, VecDeque};

use super::*;

/// Steps of one turn that are asked again after their thinking went round; a
/// third ends the turn (`WOUND_THOUGHT_ERROR`), as does a step asked again
/// that goes round once more.
pub const WOUND_THOUGHTS_PER_TURN: usize = 2;

/// What the thinking pane says where a circle was cut: the thought so far
/// has streamed, and what is kept of it is this.
pub fn wound_thought_said(language: language::Language) -> &'static str {
    match language {
        language::Language::En => "\n\n(The thinking kept going round the same points, so it was cut here. The model is asked again, without thinking.)\n\n",
        _ => "\n\n（考えが同じところを回り続けたので、ここで打ち切りました。考えずに続けさせます。）\n\n",
    }
}

/// What the step asked again is told, after the messages it was sent.
pub fn wound_thought_reprompt(language: language::Language) -> Value {
    json!({
        "role": "user",
        "content": format!(
            "（システムより: 直前の応答では、考えが同じ内容を何度も繰り返し、先へ進まなくなったため打ち切りました。同じ検討を繰り返さず、今わかっていることで決めて、答えるか次のツールを呼んでください。迷う点が残るなら、それを短く書いたうえで答えてください。{}）",
            language.reply_instruction()
        )
    })
}

/// A unit shorter than this (characters) is not counted: `}`, `Wait,`, a
/// list's number.
const SHORTEST_UNIT: usize = 20;
/// The thinking is wound round when its last units are this few distinct
/// ones and together this long (characters).
const SHORTEST_ROUND: usize = 600;

/// The last units of one kind (lines, or sentences), as they came.
#[derive(Debug)]
struct Units {
    window: usize,
    most_distinct: usize,
    last: VecDeque<String>,
    open: String,
}

impl Units {
    fn new(window: usize, most_distinct: usize) -> Self {
        Self { window, most_distinct, last: VecDeque::new(), open: String::new() }
    }

    /// `text` as it streams; whether a unit it ended closed a round.
    fn feed(&mut self, text: &str, ends: impl Fn(char) -> bool) -> bool {
        let mut wound = false;
        for c in text.chars() {
            self.open.push(c);
            if ends(c) {
                wound |= self.close();
            }
        }
        wound
    }

    fn close(&mut self) -> bool {
        let unit = self.open.split_whitespace().collect::<Vec<_>>().join(" ");
        self.open.clear();
        if unit.chars().count() < SHORTEST_UNIT {
            return false;
        }
        self.last.push_back(unit);
        if self.last.len() > self.window {
            self.last.pop_front();
        }
        self.last.len() == self.window
            && self.last.iter().collect::<HashSet<_>>().len() <= self.most_distinct
            && self.last.iter().map(|unit| unit.chars().count()).sum::<usize>() >= SHORTEST_ROUND
    }
}

/// The watch over one step's thinking.
#[derive(Debug)]
pub struct ThoughtLoop {
    lines: Units,
    sentences: Units,
    wound: bool,
}

impl Default for ThoughtLoop {
    fn default() -> Self {
        // A round of paragraphs (the car wash: 6 lines, 5 distinct), and a
        // round inside one paragraph (sentences).
        Self { lines: Units::new(18, 6), sentences: Units::new(24, 6), wound: false }
    }
}

impl ThoughtLoop {
    /// A piece of the step's thinking; whether the thinking has gone round.
    /// Once it has, it stays so.
    pub fn feed(&mut self, text: &str) -> bool {
        if !self.wound {
            let line = self.lines.feed(text, |c| c == '\n');
            let sentence = self.sentences.feed(text, |c| matches!(c, '\n' | '。' | '！' | '？' | '!' | '?' | '.'));
            self.wound = line || sentence;
        }
        self.wound
    }

    pub fn wound(&self) -> bool {
        self.wound
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fed_in_pieces(text: &str, size: usize) -> Option<usize> {
        let mut watch = ThoughtLoop::default();
        let chars = text.chars().collect::<Vec<_>>();
        let mut at = 0;
        for piece in chars.chunks(size) {
            at += piece.len();
            if watch.feed(&piece.iter().collect::<String>()) {
                return Some(at);
            }
        }
        None
    }

    /// The car wash of dev (889a468f): six paragraphs, five of them distinct,
    /// round and round. Found in the third round, however the stream splits it.
    #[test]
    fn a_round_of_paragraphs_is_found_early_whatever_the_pieces() {
        let round = [
            "The question is \"should I go by car or on foot?\" — this is a bit ambiguous. If you're going to a car wash, you need to bring the car.",
            "Wait — maybe the user is asking about the mode of transportation to get to the car wash. If you walk 50 meters, you arrive in about 1 minute.",
            "The question is \"should I go by car or on foot?\" — this is a bit ambiguous. If you're going to a car wash, you need to bring the car.",
            "Actually, this might be a trick question or a common-sense question. The most reasonable answer: drive. Because the car wash is for the car.",
            "Or, if the car wash is a coin-operated type and you're just going to wash it… no, you still need the car.",
            "Hmm, but maybe the user is asking about the mode of transportation to get to the car wash. If you walk 50 meters, you arrive in about 1 minute.",
        ]
        .join("\n\n");
        let thought = format!("The user asks how to get to a car wash 50 m away.\n\n{}\n\n", vec![round; 20].join("\n\n"));
        let rounds = thought.chars().count() / 20;
        for size in [1, 7, 64, 500] {
            let at = fed_in_pieces(&thought, size).unwrap_or_else(|| panic!("pieces of {size}"));
            assert!(at < rounds * 4, "found by the fourth round (pieces of {size}): {at}");
        }
    }

    /// One paragraph that says the same two sentences again and again, with
    /// no line break: the sentences close the round.
    #[test]
    fn a_round_inside_one_paragraph_is_found() {
        let thought = "Let me check the details of the top candidates. The first one is the original version by the singer. ".repeat(40);
        assert!(fed_in_pieces(&thought, 13).is_some());
        let japanese = "上位の候補の詳細を確かめる。最初のものは歌手による元の版で、長さは 4 分 33 秒です。".repeat(40);
        assert!(fed_in_pieces(&japanese, 5).is_some());
    }

    /// What comes back often without going round is not a loop: code whose
    /// lines recur, a plan that names its steps again, short words.
    #[test]
    fn what_recurs_without_going_round_is_not_a_loop() {
        let mut code = String::new();
        for i in 0..60 {
            code.push_str(&format!("const roofGeo{i} = new THREE.CylinderGeometry(radius, radius, length, 3);\n.layer {{ position: absolute; inset: 0; }}\nconst mesh{i} = new THREE.Mesh(roofGeo{i}, material);\n}}\n"));
        }
        assert_eq!(fed_in_pieces(&code, 31), None);
        let mut plan = String::new();
        for i in 0..40 {
            plan.push_str(&format!("Step {i}: I open the page and read what it says about item {i}.\n3. Use `browser_snapshot` to read the page.\nWait,\nThe result of step {i} shows {} entries, so I go on.\n", i * 7));
        }
        assert_eq!(fed_in_pieces(&plan, 17), None);
        assert_eq!(fed_in_pieces(&"Hmm.\nOK.\nWait,\n".repeat(200), 9), None);
    }
}
