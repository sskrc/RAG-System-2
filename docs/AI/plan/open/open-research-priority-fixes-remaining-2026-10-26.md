# research/open の優先する修正の残り: Collabora を別のオリジンで配る (2026-10-26)

[open-research-priority-fixes-2026-10-26.md](../done/open-research-priority-fixes-2026-10-26.md) の段 10。ほかの 12 段は済んだ。
運用者が 2026-10-26 に「今回は見送る」と答えたので、別のホスト名にするか別のポートにするかが決まるまで、着手しない。
元の調査は [security-leftovers-remaining-2026-10-26.md](../../research/open/security-leftovers-remaining-2026-10-26.md) の 38。

## 決めるための事実

- Cookie は**ポートを区別しない**。同じホスト名の別ポートへ移しても、`rag_session` は Collabora のオリジンにも届く。SameSite=Lax は同じサイト (ホスト名が同じ) の別オリジンからの要求を止めないので、別ポートでは、Collabora のクライアントに XSS があったときの足場を切る目的を、半分しか果たさない。
- 別のホスト名なら、Cookie が届かない。ただし DNS と証明書が要る。dev は IP なので、hosts か、名前を引ける名前が要る。
- どちらでも、`/cool` の WebSocket をバックエンド越しにして、セッションが終わったら切る話 (SD-46) は別に要る。

## 段

| 段 | 内容 | 状態 |
| --- | --- | --- |
| 10 | Collabora を別のオリジンで配る | |

### 段 10 Collabora を別のオリジンで配る (38・SD-46)

**着手の前に、運用者が決めること**: 別のホスト名にするか、別のポートにするか。
別のホスト名には、DNS と証明書が要る。別のポートなら、公開するポートが 1 つ増える。

- Caddy のサイト・coolwsd の `server_name` と WOPI の許可ホスト・cool.html の `data-host`・フロントの `collaboraUrl` を、決めたオリジンにする。
- アプリの `rag_session` の Cookie は、Collabora のオリジンに届かない。Collabora 側の認証は WOPI のトークンだけになる。
- `/cool` の WebSocket をバックエンド越しにして、セッションが終わったら切る (SD-46)。
- 確かめ: dev の coolwsd で、開く・編集・保存・共有の経路 (5-8) と、ログアウトで編集の接続が切れること。
