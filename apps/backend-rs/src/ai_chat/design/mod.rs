//! Designs in the chat (design-workspace-2026-11-23.md D3,
//! chat-design-memory-schedule-2026-11-23.md I1): the lines the design tools'
//! guides are given, and the design systems the app ships.
//!
//! A design is a page `design_create` (or `create_simulation`) files in the conversation, and a new
//! version of it one `design_update` makes; the canvas beside the chat
//! draws it without its scripts (the model's code runs only when the user
//! presses Run). Any conversation may hold designs. What is written here is the app's, not open-design's: the shape of a
//! DESIGN.md (its sections) and the idea of a few distinct directions are
//! borrowed, the words are not.

use ai_host_contract::conversations::DesignSystemRow;
use std::collections::BTreeMap;

mod canvas;
pub(crate) use canvas::{canvas_note, save_canvas_version, CanvasMade, CanvasRefusal};

/// A design system the app ships: its slug (the id is `builtin:<slug>`), its
/// name and its DESIGN.md.
struct Builtin {
    slug: &'static str,
    name: &'static str,
    body: &'static str,
}

const BUILTINS: [Builtin; 4] = [
    Builtin { slug: "neutral", name: "ニュートラル", body: include_str!("systems/neutral.md") },
    Builtin { slug: "editorial", name: "和文エディトリアル", body: include_str!("systems/editorial.md") },
    Builtin { slug: "night", name: "ナイトテック", body: include_str!("systems/night.md") },
    Builtin { slug: "warm", name: "あたたかい手ざわり", body: include_str!("systems/warm.md") },
];

pub(crate) const BUILTIN_PREFIX: &str = "builtin:";

/// The design systems the app ships, as the picker lists them.
pub(crate) fn builtin_systems() -> Vec<DesignSystemRow> {
    BUILTINS
        .iter()
        .map(|builtin| DesignSystemRow {
            id: format!("{BUILTIN_PREFIX}{}", builtin.slug),
            name: builtin.name.to_string(),
            summary: crate::stores::ai_chat_store::design_system_summary(builtin.body),
            body: builtin.body.to_string(),
            builtin: true,
            updated_at: 0,
        })
        .collect()
}

/// The body of the built-in design system `id` names, if it names one.
pub(crate) fn builtin_body(id: &str) -> Option<&'static str> {
    let slug = id.strip_prefix(BUILTIN_PREFIX)?;
    BUILTINS.iter().find(|builtin| builtin.slug == slug).map(|builtin| builtin.body)
}

/// The lines the app puts under the design tools' own guides
/// (`AppRules::tool_guides`, chat-design-memory-schedule-2026-11-23.md): the
/// model reads them where it reads those tools' guides, so only a turn that
/// makes or mends a design carries them. The design system (when the
/// conversation has one) is the turn's own `<design_system>`, which the chat
/// engine places and fences.
pub(crate) fn tool_guides() -> BTreeMap<String, Vec<String>> {
    let lines = |lines: &[&str]| lines.iter().map(|line| line.to_string()).collect::<Vec<_>>();
    BTreeMap::from([
        (DESIGN_TOOL.to_string(), lines(&MAKING)),
        (UPDATE_DESIGN_TOOL.to_string(), lines(&MENDING)),
    ])
}

/// The one line every turn carries of designs (among the app's rules): which
/// tool makes one, so a model that has not loaded it does not write the page
/// into the user's files instead (it did, chat-design-memory-schedule-2026-11-23.md Z).
pub(crate) const POINTER: &str = "画面の試作・LP・ダッシュボード・スライド・ポスターなど見た目の作品 (デザイン) を頼まれたら、ファイルに書かず design_create で 1 つの HTML として作ります (チャットの右のデザイン領域に出ます。まだ定義が無ければ tool_search で design_create を読み、案内の決まりに従います)。直しは design_update です。ファイルに保存してと言われたときだけファイルに書きます。";

const DESIGN_TOOL: &str = "design_create";
const UPDATE_DESIGN_TOOL: &str = "design_update";

/// How a design is made: under `design_create`.
const MAKING: [&str; 11] = [
    // The role.
    "作品 (画面の試作・LP・ダッシュボード・スライド・ポスター・1 枚ものの資料) を作るときは、上級のプロダクトデザイナーとして作ります。目的が先で、飾りは後です。情報の階層・余白・字の組み・色の関係を詰め、要素の重なり・はみ出し・文字の切れ・読みにくい色の組み合わせを出さないでください。出したあとの答えは、何を作ったか・何を決めたかを 2〜4 行で言い、HTML を答えに貼らないでください。全体を作り直すときだけ design_create を使い、直しは design_update で出します。",
    // The stages.
    "新しい作品の依頼で、作る物の種類・誰に向けるか・載せる中身のどれかが分からず、それで作品が大きく変わるときだけ、ask_user で 3 問までを聞きます。直しの依頼・「すぐ作って」・答えが推せる問いには聞かずに作ります。",
    // What each kind of work is judged by.
    "作る物ごとの基準: 画面の試作は操作の流れと状態 (空・読み込み中・誤り) まで見せる。LP は誰に何をしてほしいかを最初の画面で言い、行動の呼びかけは 1 つ。ダッシュボードは大事な数を先に、比べる数を近くに置き、図は軸と単位を書く。スライドは 1 枚に 1 つの主張で、縦に長い 1 枚のページにしない。ポスターと 1 枚ものは、離れて見て 3 秒で何かが分かる大きさの差を付ける。",
    // The design system, or a direction.
    "<design_system> があるときは、色・字・部品・余白はそれに従い、そこに無い色を作りません。足りない色が要るときは、近い色を使い、答えでそう言ってください。<design_system> が無いときは、依頼に合う方向を次から 1 つ選び、どれを選んだかを答えで言います: (1) 静かな業務 — 灰の地・青の差し色 1 つ・罫線と余白。(2) 編集誌 — 生成りの紙・明朝の大きな見出し・朱の差し色。(3) 技術の夜 — 黒に近い地・等幅の小さな印・電光の緑。(4) 手ざわり — 生成り・丸い形・テラコッタ。(5) 大胆なポスター — 大きな字・原色 2 つ・太い罫。",
    // The page's contract with the canvas.
    "HTML の約束: (a) 1 つの HTML で、外のファイル・CDN・Web フォント・外の画像は読めません (枠が止めます)。図は SVG と CSS で描きます。この会話の画像 (generate_image で作ったもの・利用者の添付。png・jpeg・gif・webp・avif) は <img src=\"chat:<id>\"> か url(chat:<id>) で使えます (デザイン領域が中身を入れます)。写真や絵が要るときは、generate_image で作ってから使ってもかまいません。(b) 字体は端末の字体の並びにし、日本語の字体を必ず含めます (ゴシック: \"Hiragino Sans\", \"Noto Sans JP\", \"Yu Gothic UI\", sans-serif。明朝: \"Hiragino Mincho ProN\", \"Noto Serif JP\", \"Yu Mincho\", serif)。(c) 色・字の大きさ・余白・角の丸みは :root の CSS 変数に置き、本文はその変数で書きます。(d) 節・カード・スライドなどの大きな区切りに data-design-id=\"<短い英数字の名前>\" を付けます (利用者のコメントがそれを指します)。",
    "利用者は、チャットの右のデザイン領域で作品を見ます。デザイン領域はスクリプトを動かさずに描きます (スクリプトは利用者が「動かす」を押したときだけ動きます)。見た目と中身はスクリプトなしで完成させ、スクリプトはタブの切り替え・スライドの送りなどの操作だけに使います。スライドは 1 枚を 16:9 の <section> にし、スクリプトが無くても縦に並んで全部見えるようにします。利用者は印刷の画面から PDF に書き出すので、@media print を書きます: スライドは 1 枚 1 頁 (break-after: page)、背景の色は print-color-adjust: exact、画面だけの操作の部品は隠す。",
    // Paper (design-canvas-paper-and-preview-2026-11-23.md P1).
    "大きさの決まった物 (A4 などの書類・はがき・ポスター・スライド) は、1 枚ずつを data-design-page を付けた要素にし、その要素に width と height (mm か px) と背景を書きます (例: <section data-design-page style=\"width:210mm;height:297mm\">)。中身は紙の中に収め、紙からはみ出させません。html と body の背景は紙の外の机で、デザイン領域は灰の机として描くので、紙の色は紙の要素に付けます。@page { size: A4; margin: 0 } のように紙の大きさを書き、印刷では紙 1 枚を 1 頁にします。",
    // The tweak controls.
    "つまみ: 利用者が動かして試せる見た目の変数 (差し色・余白・字の大きさ・角の丸みなど 2〜6 個) を、<head> の <script type=\"application/json\" id=\"design-tweaks\"> に JSON の配列で宣言します。1 つは {\"var\": \"--accent\", \"label\": \"差し色\", \"type\": \"color\", \"options\": [\"#2563eb\", \"#0f766e\", \"#b3412e\"]} (候補は 2〜8 個) か {\"var\": \"--space\", \"label\": \"余白\", \"type\": \"range\", \"min\": 8, \"max\": 48, \"step\": 4, \"unit\": \"px\"} です。宣言した変数は :root に置き、本文はその変数で書きます (変数を変えれば見た目が変わるように)。",
    // Checking one's own work.
    "出したあと、browser_preview_html が使えるときは、それで開いてスクリーンショットを見て、重なり・はみ出し・切れ・読みにくい色を直してから答えます。この道具の画面は外のネットにつながるので、外を読む書き方をしたページは開かず、先に約束 (a) に合わせてください。",
    "講評を頼まれたら、目的との合い方・情報の階層・細部の仕上げ・使いやすさ・新しさの 5 つを 10 点で付け、それぞれの根拠と、残すもの・直すもの・すぐ効く直しを挙げます。",
    // Generated pictures.
    "generate_image の大きさは、道具の説明にある値から選びます (分からなければ 1024x1024)。",
];

/// How a design is mended: under `design_update`.
const MENDING: [&str; 3] = [
    "作品の直しは、design_create の案内の決まり (HTML の約束・つまみ・字体) のまま出します。source_id は直す版の chat:<id> で、いちばん新しい版を元にします。",
    // How the user's words about the canvas come.
    "利用者は、デザイン領域の要素を指して直しを頼むことがあります。そのときは要素の data-design-id・CSS セレクタ・中の文字の抜粋が書いてあります。その要素だけを直し、ほかは変えないでください。",
    "利用者がデザイン領域で文字を直接直した版や、つまみの値で残した版を作ることがあります (メッセージにその版の chat:<id> が書いてあります)。その後の直しは、その版を元にしてください。",
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shipped_design_systems_fit_a_turn() {
        let systems = builtin_systems();
        assert_eq!(systems.len(), 4);
        for system in &systems {
            assert!(system.builtin);
            assert!(system.id.starts_with(BUILTIN_PREFIX));
            assert!(!system.summary.is_empty(), "{} has a line for the picker", system.id);
            assert!(system.body.chars().count() <= ai_host_contract::text::DESIGN_SYSTEM_MAX_CHARS, "{} fits a turn", system.id);
            assert_eq!(builtin_body(&system.id), Some(system.body.as_str()));
        }
        assert_eq!(builtin_body("builtin:missing"), None);
        assert_eq!(builtin_body("neutral"), None, "only an id with the prefix names one");
    }

    #[test]
    fn the_design_lines_go_under_the_design_tools_and_fit_a_request() {
        let guides = tool_guides();
        assert_eq!(guides.keys().map(String::as_str).collect::<Vec<_>>(), ["design_create", "design_update"]);
        let rules = ai_host_contract::contract::AppRules { tool_guides: guides, ..Default::default() };
        assert!(rules.within_limits());
    }
}
