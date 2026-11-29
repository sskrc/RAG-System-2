# チャットのブラウザの道具を増やす (2026-11-29)

利用者の指示 (2026-11-29):「おすすめの順で全部実装して」。比べた表は会話の中 (Codex・ChatGPT agent・DeepSeek Harness のプラグイン・Playwright MCP・agent-browser・Steel)。土台は browser-server-chromium-2026-11-29.md (done)。
表の 12 (複数のタブ) は、新しいウィンドウを会話のタブで開く設計を変えないので行わない。

## 決めたこと

| # | 決め |
| --- | --- |
| L1 | **引き継ぎ** `browser_handoff {reason}`: モデルが利用者に操作 (ログイン・CAPTCHA・支払い) を頼む。**確認カードで運ぶ** (`owner_only`: 確認を省く設定でも「常に許可」でも本人のクリックだけ)。ターンはカードで止まり、利用者はライブの画面で操作して、帯の「済んだ」(= カードの承認) か「やめる」(= 拒否) を押す。承認の後の実行は、その時のページ (URL・題) を返す。カードがある間は欄が自分でライブの画面を開き、帯に理由を出す。長く待つ処理は作らない (外側の時間切れに当たらない) |
| L2 | **キーと細かい操作**: `browser_press {key, ref_id?|selector?}` (Enter・Escape・Tab・矢印・Backspace・Delete・Home・End・PageUp・PageDown・Space、`Control+A` の形の組み合わせ)・`browser_select {ref_id|selector, value|label}`・`browser_hover {ref_id|selector}`・`browser_drag {from, to}`。press・select・drag はクリックと同じく毎回カード、hover はカードなし |
| L3 | **戻る・進む・待つ**: `browser_history {action: back|forward|reload}` (カードなし)・`browser_wait {text?|selector?, gone?, timeout_ms?}` (30 秒まで、カードなし) |
| L4 | **読み方** (番号は最初の snapshot で全部の要素に振り、続きの呼び出しでは振り直さない。覆われているかは枠の中の文書で見て、枠のずれは座標にだけ足す): snapshot の要素に役割 (明示の role か要素の暗黙の役割) と状態 (checked・selected・expanded・disabled・required) を付ける。同じオリジンの iframe と開いた shadow root の中も読む (番号は通しで、クリックは枠のずれを足す)。別オリジンの iframe は「中は読めない」と 1 行。本文と要素の続き (`text_offset`・`element_offset`) を読める |
| L5 | **ダウンロード**: 断るのをやめ、ブラウザのホームの下に受ける (`Browser.setDownloadBehavior allowAndName`、先に試作で確かめる)。済んだファイルは、その会話のタブの次の道具の結果で会話のファイルに入れ (`Done` の `files`)、受けた場所から消す (利用者がライブの画面で始めたものも次の道具で入る)。どの会話のタブのものかは `frameId`。256MiB を超えたら途中で `Browser.cancelDownload`。プレビュー中は断る。ブラウザを止める・起動するときに受けた場所を消す。ダウンロードになるアドレスへの navigate は、開けなかったでなく「ダウンロードした」と返す |
| L6 | **サイトごとの許可**: 操作の道具 (click・type・press・select・drag) の「常に許可」を、道具ごとでなく「道具とそのページのホスト」ごとにする (navigate はもうホストごと)。カードを出した時のホストを覚え、実行の時にページが別のホストへ移っていたら失敗にする。ホストが分からない (ブラウザが止まっている・ページが無い) ときはカードを出さずに失敗 (道具だけの鍵に落とさない)。evaluate は「常に許可」に入れない |
| L7 | **開発の道具**: `browser_console` (最近のコンソールの出力と例外)・`browser_network` (最近の要求: URL・状態・種類・失敗。ヘッダと本文は持たない)・`browser_evaluate {expression}` (毎回カード、**`owner_only`**、コードを見せる。ログイン済みのページで任意の JS が走るため)。出力はどれもサイトの文字として印 (`OUTSIDE`) と上限を付ける。記録はタブごとに 200 件。Runtime と Network の通知は、その道具を最初に使ったときとプレビューのときに有効にする (サイトから自動操作と見られる印を、普段のページに足さない) |
| L8 | **座標でのクリック**: `browser_click {x, y}` は、**直前の (表示範囲の) スクリーンショットの画素**で受ける。スクリーンショットは CSS ピクセルで、長い辺を 1536 までに縮めて撮り (モデルに渡る写しと同じ大きさ)、その倍率をタブに覚えて座標を戻す。全体のスクリーンショットの座標は使わない。画像を読めない行では座標を断る |
| L9 | **ページ全体とPDF**: `browser_screenshot {full_page}` (高さは 8000 CSS ピクセルまで)・`browser_pdf` (`Page.printToPDF`、会話のファイルへ) |
| L10 | **注釈**: ライブの画面の「印を付ける」で四角を描くと、その所に赤い枠を描いた画像を入力欄の添付に入れ、「ブラウザの <URL> の印を付けた所について:」を入力欄に足す |
| L11 | **操作の見直し**: ブラウザ欄の「記録」で、その会話のブラウザの道具の呼び出し (道具・引数の要約・URL・画像) を並べ、押すとその画面を出す。動画の録画はしない (重い) |
| L12 | 道具を最初から渡すのは navigate・snapshot・click・type・scroll・press・select・history・wait・handoff。ほかは `defer` |
| L13 | ブラウザで中身を返す道具はどれも `reads: true` (K15 と同じ)。中身を返さない道具 (hover・有無だけの wait) には付けない |
| L14 | 道具の名前を並べている所 (`chatTools.generated.ts`・`capabilityGuide.ts`・locales の説明と表示名・e2e・docs) を全部そろえる。操作ごとに本物の Chromium の試験を足す (drag は `draggable` と `drop` のページで) |

## 段と進捗

1 件直して検証が通るごとに ✅ を付ける (先書きしない)。

| 段 | 中身 | 状態 |
| --- | --- | --- |
| S1 | L1 引き継ぎ (道具・タブの待ち・ライブの帯と「済んだ」・欄の自動の開き) | |
| S2 | L2 キー・選択・ホバー・ドラッグ | ✅ 2026-11-29 (本物の Chromium の試験: Escape・Control+A・Backspace・1 文字・`<select>` を表示名で・ホバーで題が変わる・HTML の draggable を落とす (`Input.setInterceptDrags` と `dispatchDragEvent`)。キーが文書に届くよう `Emulation.setFocusEmulationEnabled` を足した。結果の題はページから読み直す) |
| S3 | L3 戻る・進む・再読み込み・待つ | ✅ 2026-11-29 (本物の Chromium の試験: 遅れて出る文字を待つ・無い要素は時間切れ・消えるのを待つ・戻る・進む・再読み込み) |
| S4 | L4 読み方 (役割と状態・iframe と shadow DOM・続き) | ✅ 2026-11-29 (本物の Chromium の試験: チェックの状態とラベル・枠の中と shadow DOM のボタンを押す・枠の文字・別サイトの枠の名前・続きを読んでも番号が同じで、2 つ目の部分の要素を押せる・本文の続き。番号は文書の順でなく、上の文書 → 枠 → shadow の順) |
| S5 | L5 ダウンロードを会話のファイルへ・L6 サイトごとの許可 | ✅ 2026-11-29 (本物の Chromium の試験: リンクのクリックで保存・ファイルのアドレスへの移動は「ダウンロードした」で返る・一度だけ取れる・ブラウザを止めると置き場が消える。会話へは `line.upload_file_path` (copy_to_chat と同じ道) で `files` に。カードの鍵は `browser:<道具>:<ホスト>`、ページが無ければカードを出さない。実行の時のホストの見直しは単体の試験 (覚えたホストの読み取り) だけで、通しは S11) |
| S6 | L7 コンソール・ネットワーク・JS の実行 | ✅ 2026-11-29 (本物の Chromium の試験: 最初の呼び出しで記録を始め、読み直しで console.log・warn・例外・通信 (状態と失敗、失敗だけの絞り込み) が見える・JS の値と例外・記録を消す。カードの試験: JS は owner_only でコードを見せる) |
| S7 | L8 座標でのクリック・CSS ピクセルのスクリーンショット | |
| S8 | L9 ページ全体のスクリーンショット・PDF | |
| S9 | L10 注釈 | |
| S10 | L11 操作の見直し | |
| S11 | dev に入れて通し (モデルで新しい道具を呼ぶ・引き継ぎ・ダウンロード・注釈) と文書 | |
