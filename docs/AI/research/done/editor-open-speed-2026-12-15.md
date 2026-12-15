# テキストエディターが開くのが遅い (2026-12-15)

利用者の言葉: 「テキストエディタ系が同期のせいか開くのが遅い　早くしてほしい　無理だったら無理には実装しなくていい」。

ここは事実だけ。直し方は `editor-open-speed-2026-12-15.md` (plan) に書く。

## 開くまでの順番 (コードから)

エクスプローラーでテキストのファイルを開くと、全画面プレビュー (`FullPreviewOverlay.tsx`) は次の順に待つ。

1. ファイルの頭 (64 KiB、`usePreviewHead`) を読む。`useRichMetadata` と並ぶ。
2. 頭がテキストなら本文 (`planPreviewBody` が `text`)。64 KiB を超えるファイルだけ残りを読む (`continuePreviewText`)。
3. `PreviewTextEditor` が描かれて、はじめて `React.lazy` の `TextEditor` (と Monaco) を読みに行く。1 と 2 のあいだ、エディターのコードは読まれていない。
4. Monaco が `defaultValue` に本文を入れて出る。ここで文字は見える。
5. `CollaborativeMonacoEditor` が付いてから共同編集の WebSocket を開く。最初の snapshot が来るまで「接続中」の帯が出る。打った文字は捨てられない (`rebaseDraft`)。

共同編集 (5) は文字が出るのを止めていない。サーバーの `editor_collab` に、わざと待つところは無い (`socket.rs`・`table.rs`)。

## 測ったこと

- **エディターのコード (dev):** ヘッドレス Chrome で dev のサイト (`http://100.89.33.65:28080`、Caddy 経由、HTTP/1.1) を開いた。ログインへの移動は CDP で止めた。そのページで `import('/src/lib/monacoLoader.ts')` と `TextEditor.tsx` を読んだ。
  - 頼みは **139 件**。うち約 100 件は Monaco の CSS で、vite の事前の束ね (`deps/monaco-editor.js`) から外れて 1 つずつ来る。
  - 空のキャッシュでは転送が 1.9 MB で **約 0.4 秒**。同じキャッシュでページを読み直しても約 0.3 秒で、139 件をもう一度頼む (304 で答える)。
  - 1 往復の遅れを 30 ms にすると (`Network.emulateNetworkConditions`)、空のキャッシュで **1.1 秒**、読み直しで 0.8 秒。
  - ページを読み込むたびに、最初の 1 回目に開いたときこれだけかかる。本番のビルドでは束になるので件数は少ないが、Monaco の束を読んで解釈する時間はかかる。
- **接続の数 (コードから。ログインが要るので測っていない):**
  - 素の HTTP の dev では、ブラウザーは 1 つのサーバーに 6 本までしかつながない。全部のタブで合わせて 6 本である。
  - 長く開いたままの SSE は 1 本ずつ持ち続ける。WebSocket は数に入らない。
  - エクスプローラーのタブは次の 2 本を開いたままにする。
    - `fs/events` (`useFsWatcher`)
    - `user/events` (`lib/userNews.ts`)
  - `user/events` は、`c45b18e7` (live-sync-tail) から全ページで開いたままになった。`UserJobsProvider` が `PrivateAppShell` で包むページ全部で、ほかの画面のジョブを知るために聞くためである。それまでは、チャット・写真・会話ファイルの画面を開いているときだけだった。
  - 写真の画面は `photos/events` も持つ。
  - エクスプローラーの `fs/events` は、もともとタブが隠れると閉じ (`useLiveInodeSync` の `enabled: page.visible`)、見えたら一覧を静かに読み直す (`page.resumes`)。
  - `user/events` と `photos/events` には、隠れたタブで手放す仕組みが無かった。
  - つまり見えているエクスプローラーが 2 本、隠れているタブはどれも 1 本以上を持つ (`c45b18e7` の前は、隠れたエクスプローラーのタブは 0 本だった)。
  - 例: 見えているエクスプローラー 1 つと隠れたタブ 4 つで、2 + 4 = 6 本。残りは 0 本になる。ほかの頼み (ファイルの頭・本文・139 件のモジュール) は、どれかの流れが閉じるまで並んで待つ。
  - 前の会話で直した A10 (live-sync-tail) は、ほかの画面のジョブごとに開く流れをやめた。しかし全ページで 1 本を常に増やしたことは見落としていた。
- **言語の推測:** `.txt`・`.log`・`.csv` などは、拡張子で言語が決まらない (`editorLanguages.ts` の `guess`)。
  - `TextEditor.tsx` は本文が変わるたびに (開いたとき、1 文字打つたび、ほかの人の編集が来るたび)、全文を `JSON.parse` し、`yaml.load` を 2 回かける。
  - node で測ると、1 MB のログで 1 回 **約 90 ms** かかった。上限の 8 MiB ではその 8 倍になる。
  - ふつうのログ (`... INFO worker_1: ...`) は YAML として通ってしまい、`yaml` で色が付く。

## 測っていないこと

- ログインした画面で、開いてから文字が出るまでの時間。dev のログインは OIDC で、ここからは入らない。
- 共同編集の snapshot が来るまでの時間。
