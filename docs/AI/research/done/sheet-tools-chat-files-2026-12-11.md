# 表計算の道具が会話のファイル (chat:<id>) を扱えない (2026-12-11、#35)

方針: `plan/sheet-tools-chat-files-2026-12-11.md`。修正内容: `prs/sheet-tools-chat-files-2026-12-11.md`。

Issue #35「ひょうけいさんつーるをChatファイルで扱えない」。`sheet_read`・`sheet_edit` に会話のファイル (`chat:<id>`) を渡すと、
道具は path として探して見つからない。

## 何が起きているか

- 道具がファイルを探すのは `sheet_tools.rs` の `sheet_file` だけ。`normalize_virtual_path` と `lookup_path` で木 (VFS) を引く。
  引数の説明も「`/` から始まる path」だった。`chat:<id>` は木に無いので「見つからない」になる。
- `run_sheet_tool` は会話を知らない。`fs_host.rs` の呼び出しは `(state, uid, tool, call)` だけを渡す。
  ほかの道具は `reference_id(target)` で `chat:<id>` を見分け、`chat_files::resolve(state, uid, session, id)` で会話のファイルを引く
  (`fs_host.rs` の `read_file` など)。
- Office の view を開く `OfficeViews::open_view` (`api/wopi.rs`) は、WOPISrc を `/api/wopi/files/{file_uuid}` と決め打ちしていた。
  トークンも木のファイルのもの (`chat: None`) だけ。会話のファイルの WOPI (`chat_<id>`) は `ChatFileClaim` (会話) の付いたトークンが要る。
- 会話のファイルの WOPI は読み取り専用。CheckFileInfo は `ReadOnly`・`UserCanWrite=false`、PutFile は 403 (`chat-attachment-office-2026-11-30.md`)。
  会話のファイルは書かない (id が版そのもの、2026-11-30 の決め)。

## 会話のファイルの置き場は 2 つある

- 会話が持つファイル: `ai_chat_attachments` の行とプールの実体。`chat_files::resolve` が引く。
- そのターンで道具が作ったファイル: ターンのエンジンの置き場 (`turns/files.rs`) にある。会話の行になるのはターンの終わり
  (`chat_turn_files.rs` の `bring_in`)。それまでは `chat_files::resolve` では見つからない。
  - 1 つのターンの中で `sheet_edit` が作ったファイルを、続けて `sheet_read`・`sheet_edit` に渡すと、こちらに当たる。
  - エンジンの置き場は、ターンの線 (`ChatLine::file_path`) から会話ごとに引ける。ただし名前を返していなかった (`(PathBuf, u64)`)。

## 読み取り専用の Collabora で読めるか

道具の読み方は `.uno:GoToCell` で範囲を選び、`gettextselection` で値を読み、`.uno:ToggleFormula` で式の表示にして読み、戻す
(`read_area`)。読み取り専用の view でこれが通るかは、dev で試していなかった (`claude-sheet-collabora-2026-12-04.md` の research)。
ソースで確かめた (dev ではまだ試していない)。

- coolwsd (`wsd/ClientSession.cpp`、CollaboraOnline/online.mirror の main):
  - 読み取り専用の session でも `uno` の命令は kit へ送る。`vnd.sun.star.script:` (マクロ) だけを落とす。
  - `filterMessage` が止めるのは、`downloadas` と、WOPI の `DisableCopy` が付いたときの `gettextselection` だけ。会話のファイルの CheckFileInfo は `DisableCopy` を返さない。
- kit (`kit/ChildSession.cpp`): `getTextSelection` は読み取り専用を見ない。読み取り専用を見るのは図形・スライドの編集の口だけ。
- core (LibreOffice、Collabora の `distro/collabora/co-26.04` の枝。dev の像は `collabora/code:26.04.4.1.1`):
  - `desktop/source/lib/init.cxx` の `isCommandAllowed`: 読み取り専用の view で断るのは `.uno:SidebarShow`・`.uno:SidebarHide` などの決まった命令だけ。
  - `sfx2/source/control/dispatch.cxx`: 読み取り専用の文書・view では、`ReadOnlyDoc` の付かない slot を断る。
  - `sc/sdi/scalc.sdi`: `GoToCell` (`SID_CURRENTCELL`) と `ToggleFormula` (`FID_TOGGLEFORMULA`) は、どちらも `ReadOnlyDoc = TRUE`。
    master と co-25.04 も同じ。
  - `sc/source/ui/view/tabvwsh3.cxx`: どちらの実行も、読み取り専用を見ない。`ToggleFormula` は view の設定 (`ScViewOptions`) を変えるだけで、文書を「変更あり」にしない。
- まとめ: 読み取り専用の view でも、道具の読み方 (範囲を選ぶ・式の表示にする・選んだ所の文字を読む) は通るはず。
  打つ命令 (`.uno:EnterString` など) は `ReadOnlyDoc` が無いので断られる。だから直すには書ける文書が要る。

## 書けない以上、直すには写しが要る

- 会話のファイルを直に書くことはできない (決めごと)。Collabora の読み取り専用の view では打てない。
- WOPI の `saveas` (別名で保存) も使えない。会話のファイルは `UserCanNotWriteRelative=true` を返し、coolwsd は `saveas` を断る。
- 写しを書ける文書として Collabora に渡すには、WOPI の口が要る。木のファイルの口 (uuid) と会話のファイルの口 (`chat_<id>`) のどちらも、その写しを指せない。

## 承認のカードと書き込みの判定

- `sheet_edit` は `approval: Always`。カードの `writes: [path]` で、会話の場所の許しと定期実行の判定がされる (`share_tools::app_card`)。
- 契約では、Preview に `Done` を答えると、カードを作らずに呼び出しが終わる (`HostToolOutcome::Done` の説明、`host_tools.rs` の `propose`)。
- カードのクリックで動くとき (`chat_cards::run_own`) は `FsHost::for_card` で、ターンも線も無い。
- アプリの道具に Preview を送るのは、ハーネスの `HostEntry::propose` (`host_tools.rs`) の 1 か所だけ。モデルの 1 回の呼び出しにつき 1 回。
- `save_chat_files` は会話の行 (`get_attachment`) だけを引く。このターンで作ったファイルは、ターンが終わって行になるまで渡せない。

## 文脈の文

- `sheet_tools.rs` の案内 (`guide`) と引数の説明は、木の path だけを書いていた。
- `chat_turn.rs` の `base_rules` は、会話のファイルを `chat:<id>` で渡すと書く。どの道具が受け取るかは `list_chat_files` の案内 (`fs_host.rs`) が並べる。そこに表計算の道具は無かった。
