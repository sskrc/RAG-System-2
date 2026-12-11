//! Designs in the chat (design-workspace-2026-11-23.md,
//! chat-design-memory-schedule-2026-11-23.md I1): the lines the design tools'
//! guides are given.
//!
//! A design is a page `design_create` files in the conversation, and a new
//! version of it one `design_update` makes; the design area beside the chat
//! runs it as it opens (in the chat's two frames; design-scripts-run-2026-12-09.md),
//! and draws a copy without its scripts to comment on, type over, tweak and
//! export. (A page the removed `create_simulation` made in an old conversation is
//! drawn there too, and runs only when asked: chat-simulation-tool-removed-2026-12-11.md.)
//! A slide deck of the conversation is made a new design by `design_import` or by the user's
//! button (`import`, pptx-into-design-2026-12-11.md).
//! Any conversation may hold designs. There is no design system
//! or direction to choose: the user asked for none
//! (design-direction-removal-and-canvas-scroll-2026-11-23.md).

use std::collections::BTreeMap;

mod canvas;
pub(crate) mod export;
pub(crate) mod import;
pub(crate) mod view;
pub(crate) use canvas::{canvas_note, import_canvas_design, save_canvas_version, CanvasMade, CanvasRefusal};

/// The lines the app puts under the design tools' own guides
/// (`AppRules::tool_guides`, chat-design-memory-schedule-2026-11-23.md): the
/// model reads them where it reads those tools' guides, so only a turn that
/// makes or mends a design carries them.
pub(crate) fn tool_guides() -> BTreeMap<String, Vec<String>> {
    let lines = |lines: &[&str]| lines.iter().map(|line| line.to_string()).collect::<Vec<_>>();
    BTreeMap::from([
        (DESIGN_TOOL.to_string(), lines(&MAKING)),
        (UPDATE_DESIGN_TOOL.to_string(), lines(&MENDING)),
        (IMPORT_DESIGN_TOOL.to_string(), lines(&IMPORTING)),
    ])
}

/// The one line every turn carries of designs (among the app's rules): which
/// tool makes one, so a model that has not loaded it does not write the page
/// into the user's files instead (it did, chat-design-memory-schedule-2026-11-23.md Z).
pub(crate) const POINTER: &str = "画面の試作・LP・ダッシュボード・スライド・ポスターなど見た目の作品 (デザイン) や、物理・アルゴリズム・グラフなどを動かして見せる図解・シミュレーションを頼まれたら、ファイルに書かず design_create で 1 つの HTML として作ります (チャットの右のデザイン領域に出ます。まだ定義が無ければ tool_search で design_create を読み、案内の決まりに従います)。直しは design_update です。ファイルに保存してと言われたときだけファイルに書きます。利用者のスライド (PPTX など、chat:<id>) を直す・作り直すときは、先に design_import でデザインに読み込み、design_update で直します。";

const DESIGN_TOOL: &str = "design_create";
const UPDATE_DESIGN_TOOL: &str = "design_update";
const IMPORT_DESIGN_TOOL: &str = "design_import";

/// How a design is made: under `design_create`.
const MAKING: [&str; 12] = [
    // The role.
    "作品 (画面の試作・LP・ダッシュボード・スライド・ポスター・1 枚ものの資料) を作るときは、上級のプロダクトデザイナーとして作ります。目的が先で、飾りは後です。情報の階層・余白・字の組み・色の関係を詰め、要素の重なり・はみ出し・文字の切れ・読みにくい色の組み合わせを出さないでください。出したあとの答えは、何を作ったか・何を決めたかを 2〜4 行で言い、HTML を答えに貼らないでください。全体を作り直すときだけ design_create を使い、直しは design_update で出します。",
    // The stages.
    "新しい作品の依頼で、作る物の種類・誰に向けるか・載せる中身のどれかが分からず、それで作品が大きく変わるときだけ、ask_user で 3 問までを聞きます。直しの依頼・「すぐ作って」・答えが推せる問いには聞かずに作ります。",
    // What each kind of work is judged by.
    "作る物ごとの基準: 画面の試作は操作の流れと状態 (空・読み込み中・誤り) まで見せる。LP は誰に何をしてほしいかを最初の画面で言い、行動の呼びかけは 1 つ。ダッシュボードは大事な数を先に、比べる数を近くに置き、図は軸と単位を書く。スライドは 1 枚に 1 つの主張で、縦に長い 1 枚のページにしない。ポスターと 1 枚ものは、離れて見て 3 秒で何かが分かる大きさの差を付ける。",
    // What moves (the removed create_simulation's work: chat-simulation-tool-removed-2026-12-11.md).
    "物理・アルゴリズム・グラフなどを動かして見せる図解やシミュレーションも、design_create で作ります。動き自体が目的なので、図は canvas や SVG にスクリプトで描いてかまいません。ただし題・説明・凡例・操作の部品 (開始・止める・つまみ) は HTML に書き、スクリプトを抜いた写しでも何の図かが分かるようにします。",
    // The colours: one tone the request asks for, without a direction to name.
    "色・字・余白は依頼に合わせて 1 つの調子にまとめ、差し色は 1〜2 色にします。",
    // The page's contract with the canvas.
    "HTML の約束: (a) 1 つの HTML にします。https:// の外のスクリプト・スタイル・Web フォント・画像 (CDN のライブラリなど) は読めますが、fetch・WebSocket などの通信と http: の外のファイルは枠が止めるので、データは HTML の中に書きます。コメント・直接の編集・書き出しに使う写しは外のものを読まないので、見た目の土台 (配置・色・字の大きさ) は HTML の中の CSS に書き、外のものは無くても崩れない部分 (図のライブラリ・字体の飾り) に使います。図は SVG と CSS で描きます。この会話の画像 (generate_image で作ったもの・利用者の添付。png・jpeg・gif・webp・avif) は <img src=\"chat:<id>\"> か url(chat:<id>) で使えます (デザイン領域が中身を入れます)。写真や絵が要るときは、generate_image で作ってから使ってもかまいません。(b) 字体は端末の字体の並びにし、日本語の字体を必ず含めます (ゴシック: \"Hiragino Sans\", \"Noto Sans JP\", \"Yu Gothic UI\", sans-serif。明朝: \"Hiragino Mincho ProN\", \"Noto Serif JP\", \"Yu Mincho\", serif)。(c) 色・字の大きさ・余白・角の丸みは :root の CSS 変数に置き、本文はその変数で書きます。(d) 節・カード・スライドなどの大きな区切りに data-design-id=\"<短い英数字の名前>\" を付けます (利用者のコメントがそれを指します)。",
    "利用者は、チャットの右のデザイン領域で作品を見ます。デザイン領域はスクリプトを動かして見せます (アプリのデータに届かない枠の中で、https の外のスクリプトなどは読めます)。ただし、コメント・文字の直接の編集・つまみ・印刷・PDF などへの書き出しは、スクリプトを抜いた写しで行うので、見た目と中身 (文字・図・表) は HTML と CSS に書き、スクリプトで後から作らないでください。スクリプトはタブの切り替え・スライドの送り・動き・入力への反応・動かして見せる図の描画などに使います。スライドは 1 枚を 16:9 の <section> にし、スクリプトが無くても縦に並んで全部見えるようにします。利用者は印刷の画面から PDF に書き出すので、@media print を書きます: スライドは 1 枚 1 頁 (break-after: page)、背景の色は print-color-adjust: exact、画面だけの操作の部品は隠す。PowerPoint に書き出すと、HTML の文字は直せる文字の枠になり、SVG の中の文字と回転した文字は絵のまま入るので、見出しと本文は HTML の文字で書きます。",
    // Paper (design-canvas-paper-and-preview-2026-11-23.md P1).
    "大きさの決まった物 (A4 などの書類・はがき・ポスター・スライド) は、1 枚ずつを data-design-page を付けた要素にし、その要素に width と height (mm か px) と背景を書きます (例: <section data-design-page style=\"width:210mm;height:297mm\">)。中身は紙の中に収め、紙からはみ出させません。html と body の背景は紙の外の机で、デザイン領域は灰の机として描くので、紙の色は紙の要素に付けます。@page { size: A4; margin: 0 } のように紙の大きさを書き、印刷では紙 1 枚を 1 頁にします。",
    // The tweak controls.
    "つまみ: 利用者が動かして試せる見た目の変数 (差し色・余白・字の大きさ・角の丸みなど 2〜6 個) を、<head> の <script type=\"application/json\" id=\"design-tweaks\"> に JSON の配列で宣言します。1 つは {\"var\": \"--accent\", \"label\": \"差し色\", \"type\": \"color\", \"options\": [\"#2563eb\", \"#0f766e\", \"#b3412e\"]} (候補は 2〜8 個) か {\"var\": \"--space\", \"label\": \"余白\", \"type\": \"range\", \"min\": 8, \"max\": 48, \"step\": 4, \"unit\": \"px\"} です。宣言した変数は :root に置き、本文はその変数で書きます (変数を変えれば見た目が変わるように)。",
    // Checking one's own work.
    "design_create と design_update の結果には、デザイン領域が描くとおり (スクリプトを動かして) 撮った絵と、ページのコンソールのエラーと警告が付きます。その絵とエラーを見て、重なり・はみ出し・切れ・読みにくい色・スクリプトのエラーがあれば design_update で直してから答えます。操作の後の姿を見る・エラーの原因を調べる・大きさを測るには design_run_script (版の上で JavaScript を 1 回動かし、値・コンソール・絵を返す。何も残らない) を使います。デザインを確かめるためにブラウザの道具 (browser_preview_html など) は使いません。絵は、外の https のファイルも読んでから撮ります。止められる書き方 (通信・http:) をした所は絵でも欠けるので、先に約束 (a) に合わせてください。",
    "講評を頼まれたら、目的との合い方・情報の階層・細部の仕上げ・使いやすさ・新しさの 5 つを 10 点で付け、それぞれの根拠と、残すもの・直すもの・すぐ効く直しを挙げます。",
    // Generated pictures.
    "generate_image の大きさは、道具の説明にある値から選びます (分からなければ 1024x1024)。",
];

/// How a design is mended: under `design_update`.
const MENDING: [&str; 4] = [
    "作品の直しは、design_create の案内の決まり (HTML の約束・つまみ・字体) のまま出します。source_id は直す版の chat:<id> で、いちばん新しい版を元にします。",
    // How the user's words about the canvas come.
    "利用者は、デザイン領域の要素を指して直しを頼むことがあります。そのときは要素の data-design-id・CSS セレクタ・中の文字の抜粋が書いてあります。その要素だけを直し、ほかは変えないでください。",
    "利用者がデザイン領域で文字を直接直した版や、つまみの値で残した版を作ることがあります (メッセージにその版の chat:<id> が書いてあります)。その後の直しは、その版を元にしてください。",
    // A deck made a design (pptx-into-design-2026-12-11.md).
    "スライドから読み込んだデザインでは、文字の大きさや行の送りを .t の class (共有の class) で変えると、同じ種類のブロックがみな変わります。1 つのブロックだけ変えるときは、そのブロックの style に書きます。",
];

/// How a deck made a design is read and mended: under `design_import` (pptx-into-design-2026-12-11.md).
const IMPORTING: [&str; 3] = [
    "読み込んだデザインの形: スライド 1 枚が紙 1 枚 (<section data-design-page data-design-id=\"s<スライド>\">) で、背景はそのスライドの絵 (<img class=\"bg\" src=\"chat:<id>\">)、文字は図形ごとのブロック (<div class=\"t\" data-design-id=\"s<スライド>-<図形>\">、1 段落 1 行の <p>) です。箇条の印は段落の class が描き、文字ではありません。HTML の全体を見るときは read_file chat:<id> で行の範囲を読みます。",
    "背景の絵の中のもの (図形・写真・表・グラフ・回転した文字) は HTML の要素ではないので、動かせず、消せません。変えるときは、上に HTML の要素を重ねて隠すか、そのスライドの紙を HTML で作り直します。img.bg は消さないでください (消すとスライドの図形や写真が消えます)。",
    "design_update で文字を直すときは、search に data-design-id を含めて (例: data-design-id=\"s3-2\" から直す段落まで)、場所を 1 つに決めます。同じ文がほかのスライドにもあることがあるからです。",
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_design_lines_go_under_the_design_tools_and_fit_a_request() {
        let guides = tool_guides();
        assert_eq!(guides.keys().map(String::as_str).collect::<Vec<_>>(), ["design_create", "design_import", "design_update"]);
        let rules = ai_host_contract::contract::AppRules { tool_guides: guides, ..Default::default() };
        assert!(rules.within_limits());
    }
}
