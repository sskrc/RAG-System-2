# カスタム要素 `<ai-chat>` と、組み込みの口 (段 F6d、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/open/ai-router-2026-11-01.md) の F6d。前の段は F6c の [chat-ui-package-2026-11-01.md](chat-ui-package-2026-11-01.md)。

**状態: 途中。** 段ごとにコミットしている。済んだ段は下の表に、残りは「残り」に書く。

## 1. 小さな直し (F6c が範囲外で見つけたもの)

| 何 | どこ |
| --- | --- |
| `PersonDetailView` の `justify-content` の重複 3 か所。`.nameActionButton` が `justify-content: center` を持っていたが、同じ要素の `.ui-secondary-action`・`.ui-primary-action` が同じことを言っている (`styleConventions` が見つけていた)。モジュールの側から消した。見た目は同じ | `Photos/PersonDetailView.module.css` |
| `AiRouterPart.tsx` の `glass-button` (どの CSS にも無い class) は、C5a が作業ツリーで `ui-secondary-action` に直していた (未コミット)。ここでは触らず、C5a のコミットに任せた。C5a がコミットするまで、HEAD では `glass-button` のまま (`styleConventions` のこの 1 件は、作業ツリーでだけ通る) | `Config/AiBackends/AiRouterPart.tsx` (C5a) |
| `backendSource.ts` (Rust のファイルを読む試験の道具) が frontend-web・chat-ui・管理画面の 3 か所にあったのを、**ui-kit の試験用の出口 `@rag-system/ui-kit/testing/backendSource`** の 1 つにした。本番の束には入らない (どの部品からも import されない。`exports` の表の行だけが入り口)。`itemBody` (Rust の `enum` の中身を取る) は管理画面しか使わないので、管理画面の `src/api/itemBody.ts` に残した (ui-kit に置くと `unusedExports` が落ちる) | `apps/ui-kit/src/testing/backendSource.ts` |
| `backendSource` の**根を 1 つの設定にまとめた**: 既定は ui-kit の隣の `apps/backend-rs/`、ほかの場所なら環境変数 `RAG_BACKEND_SOURCE_DIR` 1 つ。D2 でリポジトリを分けたあと、Rust の読み先をどうするか (環境変数で渡す・Rust の側が型の一覧を JSON にして置く・試験を Rust の側に移す) は**決めていない。D2 に回す** | 同上 |
