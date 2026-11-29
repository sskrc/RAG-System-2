# チャットのブラウザの道具を増やした (2026-11-29)

方針は browser-tools-more-2026-11-29.md (done)。土台は browser-server-chromium-2026-11-29.md。利用者の指示「おすすめの順で全部実装して」(ほかのハーネスと比べて足りないもの)。複数のタブは、新しいウィンドウを会話のタブで開く設計を変えないので行わない。

## 足したもの

| 段 | 中身 | コミット |
| --- | --- | --- |
| S1 | `browser_handoff`: 利用者に操作 (ログイン・CAPTCHA・支払い) を頼むカード (`owner_only`)。欄が自分でライブを開き、帯の「済んだ」「やめる」がカードの承認・却下 | `4a389e17` |
| S2 | `browser_press`・`browser_select`・`browser_hover`・`browser_drag`。キーが文書に届くよう focus のエミュレーション | `4a389e17` |
| S3 | `browser_history`・`browser_wait` | `4a389e17` |
| S4 | snapshot に役割と状態・同じオリジンの iframe と shadow DOM・本文と要素の続き | `1e9f69d0` |
| S5 | ダウンロードを会話のファイルへ・操作のカードの「常に許可」をサイトごとに | `f23bcf27` |
| S6 | `browser_console`・`browser_network`・`browser_evaluate` (`owner_only`) | `35838815` |
| S7・S8 | `browser_click {x, y}` (直前の表示範囲のスクリーンショットの画素)・CSS ピクセルのスクリーンショット (長い辺 1536 まで、スクロールと縮小表示を足す)・`full_page`・`browser_pdf` | `c2f25d03` |
| S9 | ライブの画面の「印を付ける」: 四角を描いて、枠を描いた画面と一行を入力欄へ | `3eb544ca` |
| S10 | ブラウザ欄の「記録」: 呼び出しの一覧から、その画面を出す | `78c34453` |

## dev で見つけて直したもの (S11)

- 道具の説明を全部 `rules` に足していて、ブラウザの道具が 18 になると 32 行の上限を超え、エンジンがターンを `invalid_app_prompt` で断っていた。`defer` の道具の行は道具の案内 (`tool_guides`) に置く (`7bdef25c`)。
- 確認カードを通る道具 (確認を省く設定で自動で通るものも) が渡したファイルは、モデルへの一言だけで画面にも会話にも入らなかった。エンジンの `with_handed_files` が `generated` の行をカードの結果に載せる (`b4abb4de`、`ai-harness`)。
- チャットのエンジンは、アプリのカードの「常に許可」の鍵をカード自身の鍵 (`ApprovalCard::approval_key`) から作る。ブラウザのカードは鍵を中身にだけ書いていたので、鍵が道具の名前だけになり、サイトごとの許可 (navigate のホストごとも) が効いていなかった。カードにも載せる (`b4abb4de`)。
- 利用者がカードを承認すると、カードは続くターンの初めにエンジンが走らせ (`run_approved`)、`OperationDone` しか出さないので、アプリの道具が渡したファイル (承認したクリックのダウンロード) は会話に入らなかった。`OperationDone` に `generated` を載せ、アプリが受けたときに会話に入れ、ファイルの行を画面に出す。
- 本人だけが走らせるカード (`owner_only`: 引き継ぎ・JS) に「常に許可」のボタンが出ていた (サーバーは押しても止めるが、効かない約束になる)。`alwaysAllowKey` が空を返す。
- 撮影の画面に URL と題が無く、最後の操作が撮影だとライブの画面が空のページで開いた。記録の引数の要約は、結果でなく呼び出しの始まりから取る (`0ce5e30d`)。

## 確かめたこと

- 本物の Chromium の試験 (`services::browser::tests`、29 件): 各操作・iframe と shadow DOM・ダウンロード・コンソールとネットワーク・座標のクリック (倍率 3 の電話・2000 幅・縮小表示)・ページ全体・PDF。
- fs の試験 1617 件・ai-harness 279 件・画面の試験 (vitest) が通る。画面の試験のうち `unusedExports` の 1 件は、ほかのコミットの書き出し (`joinGeneration`・`OUTLINE_GAP_MM`) で、この変更とは関係ない。
- dev で ask モードの往復 (承認の API と続くターン): example.com のクリックを「常に許可」の鍵で送ると次の example.com のクリックはカードなしで走り (`always`)、www.iana.org のクリックはカードになる。iana.org で出したカードを、ページを example.com へ移してから承認すると、走らずに「ページが変わっていた」とモデルに返る。承認したクリックのダウンロード (7z、1.7MB) が会話のファイルに入る。画像を読めない行 (JevK5) の座標のクリックは断られ、モデルは snapshot の番号で押し直した。
- dev で Qwen3.8 (27B) が新しい道具を `tool_search` で読み込んで呼んだ: 座標のクリック・ページ全体・PDF・コンソールとネットワーク・JS のカード・ダウンロードの zip (run_code で中を開けた)・ask モードのクリックのカードの鍵 `host_read:<行>:app:browser:browser_click:example.com`。実画面で印・記録・引き継ぎの帯。

## 残り

- 途中で 2 回、AI-Router が `502 upstream_error` を返した (PDF の後・tool_search の後)。AI-Router の記録に理由は無い。この行の文脈は 16384 で、プロンプトが 1 万〜1.4 万だったので、溢れの見込みだが確かめていない。

- dev の既定のモデル (Gemma4-E4B) は `tool_search` を呼ばず、後から読み込む道具 (PDF・コンソールなど) に届かない。頼まれると navigate を繰り返す。
- 読みを確かめる行では、中身を返すブラウザの道具が毎回カードになる (browser-server-chromium-remaining-2026-11-29.md の R6。2026-11-29 に利用者の判断で今のまま)。道具が増えた分、カードも増える。
