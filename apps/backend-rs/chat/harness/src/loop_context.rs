//! What the loop runs with: the handles it is given (`ChatContext`), what it
//! keeps between calls (`ChatState`), and the traits by which the app that runs
//! it lends it what is the app's: the app's own tools (`OwnHosts`), the user's
//! storage for `run_code` (`CodeFiles`) and the conversion of a picture
//! (`ImageCopies`). Nothing here names a store, the tree or the pools: the
//! server makes them (`context.rs`, `server_ports.rs`) and the loop does not
//! know whose they are.

use super::*;

/// The loop's state, made once with the handles. A test makes its own.
pub struct ChatState {
    /// The cards that were run, for the turn that answers them (SC-56).
    pub operation_runs: Arc<OperationRuns>,
    /// The trace file, open while tracing is on.
    pub trace: TraceLog,
    /// The MCP servers as discovered.
    pub mcp: Arc<McpHost>,
    /// The apps that gave a turn tools, which run the cards of those tools
    /// when they are approved.
    pub hosts: HostRegistry,
    /// What the machine says: the web search, the MCP servers, the sandbox, the
    /// limits (`Deployment`).
    pub deployment: Arc<dyn Deployment>,
}

impl ChatState {
    /// The state of a loop on the machine `deployment` describes. The MCP
    /// connections are new; `with_mcp` shares some.
    pub fn new(deployment: Arc<dyn Deployment>) -> Self {
        Self { operation_runs: Arc::default(), trace: TraceLog::new(deployment.clone()), mcp: Arc::new(McpHost::new(deployment.clone())), hosts: HostRegistry::default(), deployment }
    }

    /// The same, over MCP connections that already exist (a router shares them
    /// between its turns).
    pub fn with_mcp(deployment: Arc<dyn Deployment>, mcp: Arc<McpHost>) -> Self {
        Self { mcp, ..Self::new(deployment) }
    }
}

impl Default for ChatState {
    fn default() -> Self {
        Self::new(Arc::new(FixedDeployment::default()))
    }
}

/// What the loop is given. Cloned where a turn moves to a task of its own.
#[derive(Clone)]
pub struct ChatContext {
    pub chat: Arc<ChatState>,
    pub settings: Arc<dyn CurrentSettings>,
    pub clients: rag_core::http::ChatClients,
    /// What the servers of the external APIs said of their models (`ChatCatalog`).
    pub llm_models: Arc<ChatCatalog>,
    /// What the machine offers the turn's tools (`Reachability`).
    pub liveness: Arc<dyn Reachability>,
    /// The cards waiting for a click (`PendingStore`).
    pub pending: Arc<dyn PendingStore>,
    /// The files of the conversations (`ChatFiles`).
    pub chat_files: Arc<dyn ChatFiles>,
    /// The app's own tools (`OwnHosts`).
    pub own: Arc<dyn OwnHosts>,
    /// The user's storage, for `run_code` (`CodeFiles`).
    pub code_files: Arc<dyn CodeFiles>,
    /// The copy of a picture a model is shown (`ImageCopies`).
    pub images: Arc<dyn ImageCopies>,
    /// The pictures of a design as the design area draws it (`DesignViews`).
    pub designs: Arc<dyn DesignViews>,
    /// A slide deck made a design (`DesignImports`).
    pub imports: Arc<dyn DesignImports>,
    /// AI-Router's web search for the turn's AI-Router token (`RouterSearch`):
    /// none where the app calls no AI-Router for it. Asked only when AI-Router
    /// said the token may use it (`search_way`).
    pub router_search: Option<Arc<dyn RouterSearch>>,
}

/// What the app that runs the loop says of itself in the prompt: who the
/// assistant is, and the rules that are the app's (how a file is named, what
/// the app's tools take). The harness's own lines say nothing of the app.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppPrompt {
    /// The first sentence: who the assistant is.
    pub identity: String,
    /// Lines (without their dash) put among the rules of the tools.
    pub rules: Vec<String>,
    /// Lines (without their dash) put with the warnings about untrusted data.
    pub cautions: Vec<String>,
    /// Lines (without their dash) put in the prompt of a task's child.
    pub child_rules: Vec<String>,
    /// Words that stand for the app's own in a tool's guide lines (`{name}` is
    /// replaced by the text), as the list of models of a conversion.
    pub substitutions: Vec<(String, String)>,
    /// The app's lines under a tool's own guide, by the tool's name
    /// (`AppRules::tool_guides`): read where the tool's guide is.
    pub tool_guides: std::collections::BTreeMap<String, Vec<String>>,
    /// What a model is told of the app's own check before a change under full
    /// access: how it finds out what it is about to change (ends with `、`).
    pub check_before_change: String,
    /// What a model is told of a sound an MCP server's result filed in the
    /// conversation, to say what can be done with it (`{reference}` is its name).
    pub filed_sound_hint: String,
    /// The same, for a picture.
    pub filed_image_hint: String,
    /// The `User-Agent` of the model's own HTTP requests.
    pub user_agent: String,
}

impl Default for AppPrompt {
    fn default() -> Self {
        Self {
            identity: "あなたはツールを使えるアシスタントです。".to_string(),
            rules: Vec::new(),
            cautions: Vec::new(),
            child_rules: Vec::new(),
            substitutions: Vec::new(),
            tool_guides: std::collections::BTreeMap::new(),
            check_before_change: "削除・上書き・移動の前に、読むツールで対象を確かめ、".to_string(),
            filed_sound_hint: String::new(),
            filed_image_hint: String::new(),
            user_agent: "ai-chat/1".to_string(),
        }
    }
}

/// The turn an app's own tools are made for: who it is for, the rows it runs
/// on, the message its files go under, the language, the folder the screen has
/// open, and where a running tool tells its progress (a task's child has none).
pub struct HostTurn<'a> {
    pub uid: u32,
    pub models: &'a TurnModels,
    pub turn: Option<&'a TurnRecord>,
    pub language: language::Language,
    pub selected_parent_path: &'a str,
    pub progress: Option<mpsc::Sender<Value>>,
}

/// The tools of the app that runs the loop, which run in its process, in its
/// own name (the files of RAG-System, the media tools). The loop holds them as
/// it holds the tools of an app it only talks to, and asks this for what a
/// connection cannot say: the app built for the click on a card, and a call of
/// a tool by its name with no loop around it.
#[async_trait::async_trait]
pub trait OwnHosts: Send + Sync {
    /// The set of a turn: the app's own tools, then `callers`' (those of the
    /// app that calls the chat).
    fn set_for(&self, state: &ChatContext, turn: &HostTurn<'_>, callers: &HostToolSet) -> HostToolSet;

    /// The app that runs the cards of `id` for `uid`, built for the click.
    fn for_card(&self, state: &ChatContext, uid: u32, id: &str) -> Option<Arc<dyn HostTools>>;

    /// The rows of the app's own tools (`ToolIndex`), for what runs with no
    /// turn around it.
    fn index(&self) -> ToolIndex;

    /// The group `uid` belongs to for the cap on the runs of the model's code (`run_code`): the users
    /// of one group share a cap of their own, so a caller that names a new user for each run does not
    /// get past it. The users of the app of this server are not grouped.
    fn sandbox_group(&self, _uid: u32) -> Option<u32> {
        None
    }

    /// What the app says of itself in the prompt.
    fn prompt(&self) -> AppPrompt {
        AppPrompt::default()
    }

    /// A call of one of the app's own tools by its name, run as the loop runs
    /// it. `None` when `call` names none of them.
    async fn run_named(&self, state: &ChatContext, turn: &HostTurn<'_>, call: &ToolCall, step: usize) -> Option<Result<ToolResult, ToolError>>;
}

/// A file of the user's storage the sandbox is given a copy of.
pub struct CodeInput {
    pub name: String,
    pub size: u64,
    /// Where the bytes lie, as the storage's backend opened it.
    pub path: PathBuf,
    /// What keeps the file open until its bytes are read.
    pub held: Option<Box<dyn std::any::Any + Send + Sync>>,
}

/// What `run_code` asks of the user's storage: a file read as `read_file`
/// reads it (the same resolution, the same access check), and the save of what
/// a run made into a folder. The sandbox itself is the harness's.
#[async_trait::async_trait]
pub trait CodeFiles: Send + Sync {
    /// The file `target` of the storage, for `uid`.
    async fn open_input(&self, state: &ChatContext, uid: u32, target: &str) -> Result<CodeInput, String>;

    /// Whether `uid` may save files named `names` into the folder
    /// `parent_path`, and that none of them is there already.
    async fn check_save(&self, state: &ChatContext, uid: u32, parent_path: &str, names: &[String]) -> Result<(), String>;

    /// Saves the conversation's files `files` (rows of what `run_code` kept:
    /// `id`, `name`) into the folder, as `uid`. The rows of what was saved.
    async fn save(&self, state: &ChatContext, uid: u32, parent_path: &str, files: &[Value]) -> Result<Vec<Value>, String>;
}

/// The conversion of a picture into what a model is shown: decoded and
/// encoded again by a converter, never as it was stored (SC-25).
#[async_trait::async_trait]
pub trait ImageCopies: Send + Sync {
    /// A copy of the image `bytes` of type `mime`.
    async fn copy_bytes(&self, bytes: Vec<u8>, mime: &str) -> Result<ImageCopy, String>;

    /// A small copy of a picture fetched from the web as WebP; `coder` is what
    /// its bytes are (`sniffed_coder`).
    async fn copy_thumbnail(&self, bytes: Vec<u8>, coder: &'static str) -> Result<ImageCopy, String>;
}

/// The pictures of a design as the user sees it on the design area: the page
/// with its scripts running, drawn by the app's browser in a page of its own
/// (design-capture-for-model-2026-12-01.md, design-scripts-run-2026-12-09.md).
/// What `design_create` and `design_update` show the model of the page they
/// made, and where `design_run_script` runs the model's script.
/// Made for the turn's user by the app (the loop's `uid` is its own number for
/// the holder, not the app's user).
#[async_trait::async_trait]
pub trait DesignViews: Send + Sync {
    /// `html`, its `chat:<id>` pictures already put in as `data:` URLs, drawn
    /// in the turn's user's browser. The error is why it could not be (said to the model).
    async fn draw(&self, html: &str) -> Result<DesignShots, String>;

    /// `html` drawn as [`DesignViews::draw`] draws it, then `script` run in it once, and
    /// the page drawn again. Nothing of it is kept: the next call loads the page anew.
    async fn run(&self, _html: &str, _script: &str) -> Result<DesignRun, String> {
        Err("この環境にはデザインを動かすブラウザがありません".to_string())
    }
}

/// A design drawn: its pictures (PNG, the first sheets or the top of the
/// page), and what of the design they show, in words for the model.
#[derive(Debug, Clone, Default)]
pub struct DesignShots {
    pub pictures: Vec<Vec<u8>>,
    pub shown: String,
    /// What the page said in its console while it was drawn (its errors and
    /// warnings; for a script run, its logs too), oldest first.
    pub console: Vec<String>,
    /// Why the page's scripts were stopped and it was drawn without them (a
    /// script that never ended), when they were.
    pub stopped: Option<String>,
    /// That the page was still loading what it reads from the web (a CDN's
    /// library) when it was drawn, when it was (html-external-scripts-2026-12-11.md).
    pub late: Option<String>,
}

/// A script run in a design (`design_run_script`): its value as JSON text, or
/// why it failed, and the page drawn after it.
#[derive(Debug, Clone)]
pub struct DesignRun {
    pub value: Result<String, String>,
    pub shots: DesignShots,
}

/// A slide deck of the conversation made a new design (pptx-into-design-2026-12-11.md): the
/// app's converters read the deck and draw its slides; what `design_import` files.
#[async_trait::async_trait]
pub trait DesignImports: Send + Sync {
    /// The deck at `path` (of type `extension`), its slides `slides` (numbers from 1, both
    /// ends taken; all when none) made a page titled `title`. The error is why it could
    /// not be (said to the model).
    async fn import(&self, path: &FsPath, extension: &str, title: &str, slides: Option<(usize, usize)>) -> Result<ImportedDeck, String>;
}

/// A deck made a design: the page, each slide's picture named in it by
/// `chat:{{bg:<slide>}}` until it is a file of the conversation ([`with_slide_pictures`]),
/// and what the model is told of it.
#[derive(Debug, Clone, Default)]
pub struct ImportedDeck {
    pub html: String,
    pub pictures: Vec<SlidePicture>,
    /// A row for each block of words the user and the model can edit.
    pub outline: Vec<OutlineRow>,
    /// What stays in the slides' pictures (cannot be moved or edited), with how many.
    pub left_in_pictures: Vec<(String, usize)>,
    /// The hidden slides not taken in.
    pub hidden: Vec<usize>,
    /// How many slides the deck has.
    pub total: usize,
}

/// A slide's picture: the slide without the words lifted out of it.
#[derive(Debug, Clone)]
pub struct SlidePicture {
    pub slide: usize,
    pub bytes: Vec<u8>,
    pub mime: &'static str,
}

/// A block of words of an imported design: its slide, its `data-design-id`, its first words.
#[derive(Debug, Clone, PartialEq)]
pub struct OutlineRow {
    pub slide: usize,
    pub id: String,
    pub excerpt: String,
}

/// `html` with each slide's picture's id (`ids`: by slide) in place of its `chat:{{bg:<slide>}}`.
pub fn with_slide_pictures(html: &str, ids: &HashMap<usize, String>) -> String {
    let mut out = String::with_capacity(html.len() + ids.len() * 40);
    let mut rest = html;
    while let Some(at) = rest.find("chat:{{bg:") {
        let after = &rest[at + "chat:{{bg:".len()..];
        let Some(end) = after.find("}}") else { break };
        match after[..end].parse::<usize>().ok().and_then(|slide| ids.get(&slide)) {
            Some(id) => {
                out.push_str(&rest[..at]);
                out.push_str("chat:");
                out.push_str(id);
            }
            None => out.push_str(&rest[..at + "chat:{{bg:".len() + end + 2]),
        }
        rest = &after[end + 2..];
    }
    out.push_str(rest);
    out
}

/// Where the app lends no converters: no deck is made a design.
pub struct NoDesignImports;

#[async_trait::async_trait]
impl DesignImports for NoDesignImports {
    async fn import(&self, _: &FsPath, _: &str, _: &str, _: Option<(usize, usize)>) -> Result<ImportedDeck, String> {
        Err("この環境ではスライドをデザインに読み込めません".to_string())
    }
}

/// Where the app lends no browser: a design is made, and not drawn.
pub struct NoDesignViews;

#[async_trait::async_trait]
impl DesignViews for NoDesignViews {
    async fn draw(&self, _: &str) -> Result<DesignShots, String> {
        Err("この環境にはデザインを描くブラウザがありません".to_string())
    }
}
