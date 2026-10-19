# エディタの Ctrl+L のチャットだけ、会話一覧を閉じたドロワーにした

Ctrl+L のパネルは 260px の一覧の列が常に出て本文が狭く、列の ✕ は何も閉じなかった。専用のチャットのタブは以前のまま (広い幅は列、狭い幅はドロワー) にする。

- `AIChat` に `embedded` を足し、`PreviewAiChatPanel` だけが渡す。ルートに `.chat-embedded` が付き、index.css の `.chat-embedded` の規則で一覧がどの幅でも左のドロワー (初期は閉じる) になる。
- `ChatSessionList` は `alwaysDrawer` で role・inert をドロワーとして扱う。開くのはヘッダーのタイトルのボタン (このときは常に出す)。
- 先の同日の変更 (746fd729、全体をドロワーにした) は取り消した。
