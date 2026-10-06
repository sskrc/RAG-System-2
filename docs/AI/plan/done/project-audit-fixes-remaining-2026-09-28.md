# 全体監査 (PA-n) の修正方針 — 残り (2026-09-28)

> **2026-10-06 に済んだ。** 進捗表は全部 ✅。最後の PA-303 の記録は [project-audit-user-docs-2026-09-30.md](../../prs/project-audit-user-docs-2026-09-30.md)。

調査: [project-audit-2026-09-25.md](../../research/done/project-audit-2026-09-25.md)。
項目番号 (PA-n) はそちらのもの。ここには**どう直すか・どの順で直すか**と進捗だけを書く。事実・再現・行番号は調査の側を見る。

[project-audit-fixes-2026-09-26.md](../done/project-audit-fixes-2026-09-26.md) のうち、まだ直していない段 4〜21 をここへ移した (2026-09-28)。
済んだ段 0〜3 と段 4 の 8 件は、元の文書に残っている。
移すときに、2026-09-28 の照合 ([open-plans-review-2026-09-28.md](../../research/done/open-plans-review-2026-09-28.md)) で分かった前提のずれを直し、
新しい 5 件 (PA-305〜PA-309) を段 6・13・14 に足した。同日の画像検索の実機評価で見つけた 3 件 (PA-310〜PA-312) と、動画の検索の実機検証で見つけた 1 件 (PA-313) も段 13 に足した。

未修正は 0 件 (2026-10-06 に最後の PA-303 を直した)。PA-316 は 2026-09-29 に足して、同じ日に直した (段 5)。PA-317 も 2026-09-29 に足して、同じ日に直した (段 9)。PA-318 も 2026-09-29 に足して、同じ日に直した (段 10)。PA-314 は 2026-09-29 に足した (段 18)。PA-306 は 2026-09-28 に直した。PA-33 は 2026-09-29 に段の外 (e6e9485) で直っていたことが分かった。どれも 2026-09-28 の時点で直っていないことを確かめてある。

## 進め方

- 1 件直して検証が通ったら、その行を `- [x] ✅` にし、調査の文書からその項目を消す (要約はコミットメッセージに残す)。直していない行に ✅ を先に付けない。
- 段の中の並びは依存の順。各段の「順序」に書いた前後は崩さない。
- 共通部品は、その段の最初の項目で作り、残りの項目はそれを使う。個別に直して済ませない (繰り返す型を止めるのがこの計画の目的)。
- 文書 (調査からの削除・この進捗表・prs) は、それが説明する修正と同じコミットに入れる。prs は段ごとに 1 ファイル (`prs/project-audit-<段の slug>-YYYY-MM-DD.md`)。
- DDL の変更 (PA-63 の AUTOINCREMENT、PA-137 の FTS 列) は 0001_init.sql を直接書き換え、dev の DB は作り直す。移行は書かない。
- 作業ツリーは他のセッションと共有している。コミットは自分のパスだけを add する。
- 各段に着手するときに、その段の項目を今のコードと照らし合わせる。段の外で入った修正で、記録されないまま直った項目や場所が動いた項目がある (2026-09-29 に PA-33・PA-107 で見つかった。[research-open-backlog-2026-09-29.md](../done/research-open-backlog-2026-09-29.md) の段 A)。

## 順番の理由

1. **段 4 の残り**。PA-38 は、他のユーザーのファイルをスクリプトの動く sandbox に埋め込める。段 17 の PA-189 と同じ PR にする。
2. **無言で文書を壊すもの (段 5)**。共同編集の PA-186 (critical) と、同じ保存経路の high。
3. **認可の抜け (段 6・7)**、**上書き・削除でのデータ消失 (段 8)**、**ワーカーが手動修正や索引を消すもの (段 9)**。
4. **プロセスの停止・ハング (段 10)**、**子プロセスと一時ファイル (段 11)**、**ストレージのバックエンド (段 12)**。
5. 段 13〜20 は互いにほぼ独立なので、段 5 以降と並行してよい。その中でも high を先に直す。段をまたぐ組は次の 3 つ:
   - 段 8 の PA-11 と段 15 の PA-242 は同じ日に出す (両方直らないと、同名アップロードの上書きダイアログが出ない)。
   - 段 10 の PA-202 は段 12 の PA-72 の後。
   - 段 4 の PA-38 と段 17 の PA-189 は同じ effect を触るので同じ PR。

## 決めること (着手の前に)

推奨を先に書いた。異論が無ければ推奨で進める。PA-4 と PA-153・PA-193 は決めて実施した (済んだ部分の文書の「決めたこと」)。

| 項目 | 選択肢 | 推奨 |
| --- | --- | --- |
| PA-16 の env の重ね方 | (a) backend.env には運用者が明示した値だけを書く / (b) Rust 側で空と既定値を重ねない | (a)。(b) だと、既定値と同じ値を明示して強制することができない |
| PA-34 の非 UTF-8 | 符号化を推定して同じ符号化で書き戻す / 共同編集を断って読み取り専用にする | まず断る (S)。推定と書き戻しは PA-186 の正規化の部品ができてから |
| SPA の CSP (`script-src 'self'`) | 入れる / 入れない | 入れる (段 4 の任意の項目)。ただし個別の修正の代わりにはしない。2026-10-05: 先にプレビューの作りを変える必要があり、[spa-csp-2026-10-05.md](../done/spa-csp-2026-10-05.md) に切り出した |
| 規模 L の 3 件 (PA-86・PA-194・PA-203) | この計画の中でやる / 別の plan に切り出す | 着手するときに別の plan に切り出し、ここには結果だけを書く |

## 検証

- Rust: `rag-system-dev` で `cargo test --lib`、release ビルド、サービス再起動。直した穴ごとに回帰テストを 1 本足す (認可は「別のユーザーで 403/404」、配信は「応答ヘッダに CSP sandbox」、ワーカーは「失敗の結果で既存のデータが残る」)。
- フロント: eslint・tsc はホスト、vitest はコンテナ。画面は、共有の dev に書き込まずに /api/* を CDP で模擬して確かめる。パーサの上限は、細工したファイルを vitest に入れる。
- 共有の dev にはリクエストで書き込まない。書き込みの要る確認 (公開ページの発行・共有の作成など) は、単体テストか使い捨ての dev でやる。
- 構築スクリプト: 使い捨ての LXD コンテナで、新規セットアップと再セットアップの 2 回を通す。
- モバイル: flutter test と、実機 (Android / iOS) で同期と自動削除を 1 回ずつ。

## 進捗

| 段 | 内容 | 件数 | 状態 |
| --- | --- | --- | --- |
| 4 | 信頼できない内容をアプリのオリジンで動かさない | 2 (+ 番号なし 2) | ✅ 2026-10-05 |
| 5 | 共同編集・保存で文書を壊さない | 13 | ✅ 2026-09-29 |
| 6 | ファイル操作の認可を 1 か所にまとめる | 10 | ✅ 2026-09-29 |
| 7 | 写真の人物・グループの認可 | 11 | ✅ 2026-09-29 |
| 8 | 上書きと削除でデータを失わない | 14 | ✅ 2026-09-29 |
| 9 | ワーカーの失敗・SKIP を空の成功にしない | 22 | ✅ 2026-09-29 |
| 10 | プロセスを止めない (panic・DoS・async 文脈の同期処理・設定) | 22 | ✅ 2026-09-30 |
| 11 | 子プロセスと一時ファイルの後始末 | 16 | ✅ 2026-10-05 |
| 12 | ストレージのバックエンド (gdrive・ミラー・複数バックエンド・VFS) | 12 | ✅ 2026-10-05 |
| 13 | 写真の検索と索引 (バックエンド) | 22 | ✅ 2026-10-05 |
| 14 | AI チャット | 15 | ✅ 2026-10-05 |
| 15 | フロントの共通の約束 (API クライアント・ジョブ表示・設定画面・キー) | 31 | ✅ 2026-10-05 |
| 16 | 写真 UI | 11 | ✅ 2026-09-30 |
| 17 | ビューア | 49 | ✅ 2026-10-05 |
| 18 | 構築スクリプトと公開面 | 20 | ✅ 2026-10-05 |
| 19 | モバイルアプリ | 9 | ✅ 2026-09-30 |
| 20 | 利用者向け文書 | 6 | ✅ 2026-10-06 |
| 21 | 記録 — research と plan を done へ | — | ✅ 2026-10-06 |

各行の括弧は (severity・規模)。規模は S = 1 か所・数十行、M = 数か所・テスト込み、L = 設計の変更。

---

## 段 4. 信頼できない内容をアプリのオリジンで動かさない

根: `allow-scripts allow-same-origin` の同一オリジン iframe と、サニタイズしない DOM への挿入。

**共通部品**: 段 4 の前半で作った (DOMPurify・`sanitizeSvgElement`・Netron のパッチ・`buildMailSrcDoc`)。

- [x] ✅ (PA-193 の残り) 本文 API がユーザーの .js / .mjs をスクリプトとして読める型で返す点を見直す。HTML プレビューの埋め込み (fetchInlineAsset は応答の型をそのまま data: URL に使う) と PA-38・PA-189 の作業の中で、互換を確かめてから決める。 **→ 2026-10-05**: アプリのオリジンの本文の経路 (本文・アーカイブ・WebDAV の GET) はスクリプトの型を text/plain で返す (nosniff で走らない)。公開ページはそのまま。HTML プレビューの埋め込みは `.js` / `.mjs` / `.cjs` を `data:text/javascript` で埋め直すので、プレビューの中では今までどおり走る ([project-audit-untrusted-content-2026-09-29.md](../../prs/project-audit-untrusted-content-2026-09-29.md))
- [x] ✅ **PA-38** (high・M) /relative の解決に「基準ファイルの所有者 (共有なら共有の作成者) からも見えること」を 2 人目の主体として課す。srcDoc の先頭に connect-src 'none' などの CSP meta を差す (PA-175 の `buildMailSrcDoc` と同じ作りでよい)。段 17 の PA-189 と同じ PR。 **→ 2026-09-29**: `resolve_relative_inode` は渡された全員 (閲覧者と、基準ファイルの所有者) から各段が見えることを求める。共有は作成者のまま (共有のルートに閉じている)。srcDoc の先頭 (doctype の直後) に CSP の meta を差し、connect / img / media / form をネットワークに出さない。作者と閲覧者が同じとき・フレームの移動は塞げないので PA-315 として残した ([project-audit-untrusted-content-2026-09-29.md](../../prs/project-audit-untrusted-content-2026-09-29.md))
- [x] ✅ **PA-315** (low・M) 閲覧者が自分で置いた HTML の埋め込み。スクリプトを含む文書では、`..` で基準のフォルダの外へ出る参照を埋め込まないか、スクリプトを既定で止めて「スクリプトを実行」を押したときだけ動かす (どちらにするかは着手のときに決める)。 **→ 2026-10-05**: スクリプトを既定で止める方にした。スクリプト (`<script>`・`on…=`・`javascript:`) のある文書は `allow-scripts` 無しの sandbox で描き、注意と「スクリプトを実行」を出し、押したときだけそのファイルの間 `allow-scripts` で描き直す。`..` を埋め込まない案は、スクリプトが動く間の同じフォルダのファイルを守れないので採らなかった ([project-audit-untrusted-content-2026-09-29.md](../../prs/project-audit-untrusted-content-2026-09-29.md))
- (任意・切り出した) SPA の応答に `script-src 'self'` の CSP を付ける。上の XSS を弱める長期の対策。foliate の blob: と Netron の srcdoc は CSP だけでは塞げないので、個別の修正の代わりにはならない。 **→ 2026-10-05**: 調べたところ、`srcdoc` は sandbox を付けても親の CSP を受け継ぐので、インラインのスクリプトに頼る 4 つのプレビュー (HTML の「スクリプトを実行」・TSX・X3D・EPUB のリンク) が `'unsafe-inline'` 無しでは動かず、先にプレビューの作りを変える必要がある (規模 L)。この計画では行わず、[spa-csp-2026-10-05.md](../done/spa-csp-2026-10-05.md) に切り出した (調査は [spa-csp-blockers-2026-10-05.md](../../research/done/spa-csp-blockers-2026-10-05.md))。そちらで 2026-10-05 に付けた (プレビューの作りを変え、音色はデータとして読む)。

## 段 5. 共同編集・保存で文書を壊さない

**共通部品**:

- サーバーでの本文の正規化 (editor_collab.rs): 符号化の判定 (encoding_rs)、BOM の除去、改行を Monaco と同じ「多数派 1 種」に揃える。元の書式 (BOM・改行・符号化) はセッションに持ち、save_document で書き戻す。
- セッションのエポック: snapshot に載せ、クライアントは違うエポックの snapshot をマージしない。
- 保存の約束: onSave は「保存できた本文」を返し、overlay はそれで dirty を判定する。

**順序**: PA-186 → PA-34 (正規化が前提) → PA-217 (エポックが無いまま手元の差分を送ると PA-33 を自分で起こす。エポックは PA-33 の修正の `session_id` で入った) → PA-40・PA-190 (保存の約束の上) → PA-79 (3-way マージは正規化した文字列が前提)。

- [x] ✅ **PA-186** (critical・M) 正規化をセッションの作成時に入れる。sync_disk_content の比較も正規化した文字列で行う。クライアントには、bind のときに model.getValue() と Y.Text が食い違ったら bind を拒否して読み取り専用に落とす番兵を足す。BOM 付き・改行混在の回帰テスト (y-monaco を node で動かす) を足す。 **→ 2026-09-29**: サーバーはセッションを作るときに、先頭の BOM を外し、改行を Monaco と同じ規則 (CR を含む改行が半分より多ければ CRLF、でなければ LF。単独の CR も改行) で揃える (`EditorText`)。BOM はセッションに持ち、保存で前に戻す。ディスクとの比較も正規化した文字列で行う。規則は 13 件の JSON をサーバーのテストと Monaco 自身の buffer builder のテストが両方読んで固定する。bind の後にモデルと Y.Text が違えば bind を捨てて読み取り専用にする。符号化の判定は PA-34 で ([project-audit-collab-2026-09-29.md](../../prs/project-audit-collab-2026-09-29.md))
- [x] ✅ **PA-34** (high・M) 非 UTF-8 の扱い (「決めること」)。 **→ 2026-09-29**: 推奨どおり「まず断る」。フロントは本文を読むときに fatal の TextDecoder で UTF-8 かを見て、違えば読み取り専用にして注意を出す (表示は Shift_JIS → EUC-JP の順に読めた方で、どちらも駄目なら UTF-8 の置換文字)。読み取り専用なので共同編集も PUT の保存も走らない。サーバーの共同編集のセッションも UTF-8 でないファイルを断る。推定した符号化での書き戻しはしない ([project-audit-collab-2026-09-29.md](../../prs/project-audit-collab-2026-09-29.md))
- [x] ✅ **PA-33** (high・M) エポックを入れる。違うエポックの snapshot を受けたら、手元の未保存の差分だけを退避して載せ直すか、読み直しを促す。 **→ 2026-09-29**: 段の外で e6e9485 が直していた。サーバーのセッションに `session_id` を振ってスナップショットに載せ、クライアントは違う `session_id` を受けたら `adoptServerDocument` で自分の要素を消してサーバーの系統に乗り換え、見えていた本文との差を 1 回の編集で載せ直す ([collab-edit-doubling-on-restart-2026-09-29.md](../../prs/collab-edit-doubling-on-restart-2026-09-29.md))
- [x] ✅ **PA-217** (medium・M) save() は、未送信の更新があるかソケットが開いていなければ、手元の差分を保存の要求に載せる (サーバーは適用してから書く) か、保存を断る。応答の本文と手元が違えば dirty のままにする。 **→ 2026-09-29**: 「手元の差分を保存の要求に載せる」ほう。save() は溜まった更新を先に送ってから、手元の状態全部と、それが育ったセッションの id を付けて保存する。サーバーは id が今のセッションと同じときだけ合流してから書き (違えば 409、呼び出し側は画面の本文の PUT に落ちる)、ほかの参加者には足りなかった分だけを配る。つながっていても、HTTP の保存が WebSocket の更新を追い越す窓も同じ仕組みで閉じる ([project-audit-collab-2026-09-29.md](../../prs/project-audit-collab-2026-09-29.md))
- [x] ✅ **PA-40** (high・S) 「保存して閉じる」は保存の成否を見て、失敗なら閉じない。保存中はボタンを無効にする。 **→ 2026-09-29**: 「保存して閉じる」は保存の成否を待ち、失敗ならプレビューもダイアログも閉じずに「保存できませんでした」を出す。保存中はダイアログの 3 つのボタン・背景のクリック・Esc で閉じない ([project-audit-collab-2026-09-29.md](../../prs/project-audit-collab-2026-09-29.md))
- [x] ✅ **PA-190** (high・M) .xml を拡張子だけで MusicXML に回さない (中身で score-partwise / score-timewise を見る)。MusicXmlViewer の CODE タブに、readOnly (共有) と dirty・保存の配線を足す。 **→ 2026-09-29**: 登録表に `acceptsText` (本文を見て自分の形式かを答える) を足し、MusicXML は `.xml` のとき `<score-partwise` / `<score-timewise` の要素があるものだけを取る。ほかの `.xml` はテキストエディタ (保存・共同編集つき) に行く。楽譜の CODE タブは、共有では読み取り専用、`.mxl` (zip) も読み取り専用、それ以外は dirty と保存 (共同編集 → PUT) をオーバーレイに繋いだ ([project-audit-collab-2026-09-29.md](../../prs/project-audit-collab-2026-09-29.md))
- [x] ✅ **PA-79** (medium・M) 外部の書き込みの取り込みを、saved_text を共通の祖先にした 3-way マージにする。重なる部分は disk 側を採って通知する。 **→ 2026-09-29**: `saved_text` (祖先)・ライブの文書・ディスクの行ベースの 3-way マージ (`editor_collab/text_merge.rs`)。ディスク側の変更だけをライブの文書への編集として当て、両側が同じ行か隣の行を変えたところはディスクを採って `notice` (external_conflict) を配る。差が大きすぎて diff しないときは前と同じ全体の差し替え + 通知 ([project-audit-collab-2026-09-29.md](../../prs/project-audit-collab-2026-09-29.md))
- [x] ✅ **PA-107** (medium・S) CollaborativeMonacoEditor は、接続前の value の反映 (model.setValue) の間の onChange を無視し、プログラムからの反映を下書きとして扱わない。前後送りの古い応答 (監査のときの前半) は e6f06a8 で消えた。 **→ 2026-09-29**: value の反映で model.setValue を呼ぶ間だけ印を立て、その間の onChange を下書きにしない。今の流れ (本文を読み終えてからエディタを載せ、defaultValue で渡す) ではこの経路を通るものは見つかっていないので、守りとして入れた。接続前に打った文字が接続後にサーバーへ入ることは dev の実機で確かめた ([project-audit-collab-2026-09-29.md](../../prs/project-audit-collab-2026-09-29.md))
- [x] ✅ **PA-212** (medium・S) MIDI の引き継ぎに fileId を持たせ、今のファイルと一致するときだけ渡す。 **→ 2026-09-29**: 引き継ぎ (`MidiHandoff`) に `fileUuid` を持たせ、書くときは今のファイルの uuid を付け、読むとき (MIDI・MusicXML の `initialTick` / `initialPlaying`) は今のファイルと同じときだけ渡す (`midiHandoffFor`) ([project-audit-collab-2026-09-29.md](../../prs/project-audit-collab-2026-09-29.md))
- [x] ✅ **PA-82** (medium・S) 共同編集は大きさの上限 (設定表に 1 行) を超えたら断り、フロントは従来の保存に落とす。snapshot の直列化の clone を減らす。 **→ 2026-09-29**: 設定表に `FS_EDITOR_COLLAB_MAX_BYTES` (既定 8 MiB = プレビューで編集できる上限) を足し、超えるファイルはセッションを作らない。断るときは upgrade してから理由を送り、close コード 4400 で閉じる (ブラウザは断られた upgrade の状態を読めず、15 秒ごとに繋ぎ直し続けていた)。クライアントは 4400 で繋ぎ直しをやめ、ひとりの編集として PUT で保存する。スナップショットは `serde_json::Value` を経ずに直列化する ([project-audit-collab-2026-09-29.md](../../prs/project-audit-collab-2026-09-29.md))
- [x] ✅ **PA-133** (low・S) 接続数の加算を WebSocket のアップグレードの後に移す (PA-82 と同じ関数)。 **→ 2026-09-29**: upgrade の前はセッションを開くだけ (`open_session`) にし、接続として数えるのは socket ができてから。誰も入らなかったセッションも猶予の後に消す (`schedule_idle_cleanup`) ([project-audit-collab-2026-09-29.md](../../prs/project-audit-collab-2026-09-29.md))
- [x] ✅ **PA-316** (low・M) 接続前に打った下書きを、接続時に「開いたときの本文との差」として Y.Text に当てる (クライアント側の 3-way。PA-79 の `text_merge` と同じ考え方)。丸ごと置き換えると、その間の他の参加者の未保存の編集が消える。 **→ 2026-09-29**: `rebaseDraft(base, draft, remote)` で、下書きの変更 (開いたときの本文 → 画面) を、セッションの今の本文への 1 つの編集にする。他の参加者の変更と重ならなければ位置をずらして当て、重なれば今までどおり下書きが勝つ ([project-audit-collab-2026-09-29.md](../../prs/project-audit-collab-2026-09-29.md))
- [x] ✅ **PA-81** (medium・M) 共有の WOPI トークンに対象の file_uuid をクレームで持たせ、識別子を `share_<token>_<file_uuid>` にする。 **→ 2026-09-29**: 共有の WOPI 識別子を `share_<token>_<file_uuid>` にし、共有の WOPI トークンは `?uuid=` のファイルが共有の中にあることを確かめてから、その識別子に対して出す。解決も識別子の uuid を共有の中で引く (トークンは識別子ごとなので、別のファイルには使えない)。共有でない側と PutFile (共有は読み取り専用) は変えていない ([project-audit-collab-2026-09-29.md](../../prs/project-audit-collab-2026-09-29.md))

WOPI の更新競合 (PA-80) は、PA-30 と同じ PutFile の経路なので段 8 で直す。

## 段 6. ファイル操作の認可を 1 か所にまとめる

**共通部品**:

- `authorize_unlink(state, parent, target, uid)` — 名前を外す操作の認可。親の Write、sticky bit (親か対象の所有者か管理者)、対象が見えること、ディレクトリなら配下の各ディレクトリの Write (と sticky) を、消す前に全部確かめる。
- `can_change_acl` / `can_change_owner` — FUSE と Web で共有する。

入口 (全部これを使う): delete_file、create_directory と upload の overwrite、WebDAV の DELETE と MOVE、rename_file、batch_move、AI チャットの削除と移動、FUSE の unlink / rmdir / rename。

- [x] ✅ **PA-8** (high・M) `authorize_unlink` を作り、上の入口に入れる。AI チャットの execute_delete_file も親を確かめる (調査の補足)。 **→ 2026-09-29**: `api/util.rs` の `authorize_unlink(state, parent, target, uid, with_contents)` (対象が見える・親の Write・sticky は親か対象の所有者か管理者・with_contents なら配下の全部について同じことを消す前に確かめる)。Web の削除・mkdir の上書き・アップロードの上書き (通常・分割・公開共有)・WebDAV の DELETE と COPY / MOVE の上書き・AI チャットの削除に入れた。rename / batch_move / AI の移動は PA-42・PA-307、FUSE は PA-67 ([project-audit-authz-2026-09-29.md](../../prs/project-audit-authz-2026-09-29.md))
- [x] ✅ **PA-42** (medium・S) rename_file と batch_move_files (移動元の親) も `authorize_unlink` を通す。rename は対象ではなく親の Write を要求する。 **→ 2026-09-29**: rename_file と batch_move_files は、対象自身の Write ではなく、元の親への `authorize_unlink(…, false)` (親の Write と sticky、対象が見えること) を求める。([project-audit-authz-2026-09-29.md](../../prs/project-audit-authz-2026-09-29.md))
- [x] ✅ **PA-307** (medium・S) AI チャットの execute_move_file も `authorize_unlink` を通す (移動元の親の Write と sticky)。PA-42 と同じ直し方で、同じ PR にする。 **→ 2026-09-29**: AI チャットの execute_move_file も同じ (PA-42 と同じコミット)。([project-audit-authz-2026-09-29.md](../../prs/project-audit-authz-2026-09-29.md))
- [x] ✅ **PA-67** (medium・S) ディレクトリでは ACL の Read を Execute とみなす (Inode::check_acl に 1 条件)。FUSE の名前を外す系も `authorize_unlink` を使う。 **→ 2026-09-29**: `Inode::check_acl` で、ディレクトリの ACL (本人と `*`) の Read は Execute も満たす (所有者は今までどおり mode)。FUSE の unlink / rmdir / rename (元と、置き換えられる名前) は `VirtualFS::authorize_unlink` 1 か所で、対象が見えること・親の Write と Execute・sticky を確かめる ([project-audit-authz-2026-09-29.md](../../prs/project-audit-authz-2026-09-29.md))
- [x] ✅ **PA-132** (low・S) ユーザーによって可視性が分かれる inode は、entry / attr の TTL を 0 で返す。 **→ 2026-09-29**: `util::ttl_for`: ACL で `*` に Read の無い inode は TTL 0 (inode だけで決め、問い合わせは足さない)。実測で非公開の木の lstat が 4〜60 倍遅くなったので、無認証の構成 (見る人が全員管理者) はキャッシュを残し、マウントを 1 人で使う構成向けに `FS_ATTR_CACHE_PRIVATE` を足した ([project-audit-authz-2026-09-29.md](../../prs/project-audit-authz-2026-09-29.md))
- [x] ✅ **PA-6** (high・M) 再帰 ACL での所有者の書き換えは、値が実際に変わるときだけにし、配下へ広げるのは明示フラグがあるときだけにする。非管理者の再帰は、配下ごとに `can_change_acl` を確かめる。フロントは所有者欄が変わったときだけ owner を送る。 **→ 2026-09-29**: サーバーは今の値と同じ owner_uid / owner_gid を無視し、変わるときは `can_change_owner` で確かめる。配下の所有者を変えるのは `recursive_owner: true` のときだけ (配下ごとに `can_change_owner`)。再帰の ACL は配下ごとに `can_change_acl` を確かめ、変えられないものは飛ばして件数 (`skipped`) を返す。AclEditor は所有者欄が変わったときだけ送り、配下にも広げる切り替えを足した。AclEditor の管理者判定が `uid === 0` で、root 以外の管理者に所有者欄が出ていなかったのも `is_admin` に直した ([project-audit-authz-2026-09-29.md](../../prs/project-audit-authz-2026-09-29.md))
- [x] ✅ **PA-27** (high・S) removexattr("system.acl") で `can_change_acl` を呼ぶ。user.* などの set / remove は所有者か Write を要求する。 **→ 2026-09-29**: `Inode::can_change_acl` (管理者・所有者・ACL の Admin) を FUSE の setxattr / removexattr と Web の update_acl で共有し、FUSE の removexattr("system.acl") にも入れた。user.* など ACL 以外の set / remove は所有者か Write (`can_change_xattrs`)。([project-audit-authz-2026-09-29.md](../../prs/project-audit-authz-2026-09-29.md))
- [x] ✅ **PA-68** (medium・S) FUSE の chown で uid を変えられるのは root と管理者だけにし、所有者には gid の変更だけを (所属を確かめて) 許す。判定は `can_change_owner`。 **→ 2026-09-29**: `Inode::can_change_owner`: uid を変えられるのは root と管理者だけ。所有者は、自分が属する group にだけ gid を変えられる (属しているかは admin_groups と同じく group の項目で確かめる)。FUSE の chown に入れた。([project-audit-authz-2026-09-29.md](../../prs/project-audit-authz-2026-09-29.md))
- [x] ✅ **PA-130** (low・S) 所有者には mode に関係なくエントリと属性を見せ、中身の読み取りだけを mode / ACL で判定する。 **→ 2026-09-29**: `Inode::is_visible_by_owner_or_acl` (所有者は mode に関係なく見える・ACL の Read) を FUSE の `is_visible` と Web の `check_visible` が共有する。FUSE の open は今までどおり mode で断る。Web には見えることと別の中身の確認が無いので、Web では所有者は中身も読める (mode は所有者しか縛らず、所有者はいつでも戻せる)。写真の一覧の SQL と検索の索引の「読める人」も同じ規則にした ([project-audit-authz-2026-09-29.md](../../prs/project-audit-authz-2026-09-29.md))
- [x] ✅ **PA-48** (medium・S) WebDAV の PUT / MKCOL / MOVE / COPY で作る名前に validate_component_name を通す。 **→ 2026-09-29**: 作る名前だけが通る `resolve_parent` (新しいファイルの PUT・MKCOL・COPY / MOVE の宛先) で `validate_component_name` を通し、違えば 400 ([project-audit-authz-2026-09-29.md](../../prs/project-audit-authz-2026-09-29.md))

## 段 7. 写真の人物・グループの認可

**共通部品**:

- store に `person_ids_with_visible_assets(visibility, index_uid, ids)` と `cluster_ids_with_visible_assets(...)`。既にある `append_asset_visibility_filter` を使い、EXISTS 1 本で判定する (foreign バックエンドの分だけ Rust で補う)。
- visibility.rs に `require_person_visible` / `require_person_group_visible` / `require_similarity_group_visible` / `require_asset_writable`。Result<_, Response> を返し、ハンドラの先頭で呼ぶ。
- ai_chat/rag_search.rs の複製 (photo_person_has_visible_assets) も上に置き換える。

**順序**: PA-58 → PA-18・PA-55 → 各ハンドラ → PA-59。

- [x] ✅ **PA-58** (medium・M) 上の SQL の判定を作り、visibility.rs の 2 関数と ai_chat の複製を置き換える (先頭 24 件で判定するのをやめる)。 **→ 2026-09-29**: store に `clusters_with_visible_assets` / `people_with_visible_assets` (id の一覧を 1 本の SQL で判定し、別のバックエンドの写真だけを返して API 側で `check_visible`)。visibility.rs の判定・一覧の絞り込み (人物・人物グループ・顔クラスタ)・ai_chat の複製をこれに置き換えた ([project-audit-photo-authz-2026-09-29.md](../../prs/project-audit-photo-authz-2026-09-29.md))
- [x] ✅ **PA-18** (high・M) AI の photo_people と photo_search の人物の解決を、見える人物の中だけで行う。 **→ 2026-09-29**: `resolve_photo_people` と `photo_people_impl` は `visible_people` で絞った人物の中だけで照合する ([project-audit-photo-authz-2026-09-29.md](../../prs/project-audit-photo-authz-2026-09-29.md))
- [x] ✅ **PA-55** (medium・S) 写真検索の resolve_people_from_query も、見える人物の中だけで照合する (LIKE のフォールバックも)。 **→ 2026-09-29**: `resolve_people_from_query(state, query, uid)`。全員の一覧と LIKE のフォールバックの両方を `visible_people` で絞る。統合検索では索引の持ち主 (本人、共有なら作成者) として解決する ([project-audit-photo-authz-2026-09-29.md](../../prs/project-audit-photo-authz-2026-09-29.md))
- [x] ✅ **PA-22** (high・S) patch_person の先頭で `require_person_visible`、primary_cluster_id にも clusters_visible。 **→ 2026-09-29**: そのとおり。merge_person も同じ関数にした。見える人物でも、他人の写真にあるクラスタは `cluster_ids` で外されずに残る ([project-audit-photo-authz-2026-09-29.md](../../prs/project-audit-photo-authz-2026-09-29.md))
- [x] ✅ **PA-56** (medium・S) assign_cluster_to_person で、payload.person_id に `require_person_visible`。 **→ 2026-09-29**: そのとおり ([project-audit-photo-authz-2026-09-29.md](../../prs/project-audit-photo-authz-2026-09-29.md))
- [x] ✅ **PA-57** (medium・S) patch_similarity_group は、更新の前に `require_similarity_group_visible` (1 件だけ読む関数を新設)。 **→ 2026-09-29**: `get_similarity_group` (1 件だけ読む) を足し、更新の前に確かめる。更新のあとの読み直しもこれにした (PA-25 の後半) ([project-audit-photo-authz-2026-09-29.md](../../prs/project-audit-photo-authz-2026-09-29.md))
- [x] ✅ **PA-60** (medium・S) patch_person_group とメンバーの移動の先頭で `require_person_group_visible`。list_person_groups も、見える人物のいないグループを返さない (調査の補足)。 **→ 2026-09-29**: 変更 (改名・メンバーの移動・削除) は、メンバー全員が見えるグループだけ。一覧は、見えるメンバーが 1 人でもいるか、メンバーのいないグループだけを出す ([project-audit-photo-authz-2026-09-29.md](../../prs/project-audit-photo-authz-2026-09-29.md))
- [x] ✅ **PA-59** (medium・M) list_face_clusters は LIMIT の前に SQL で可視性を絞り、has_more / next_offset を返す。list_similarity_groups も同じ形にする (調査の補足)。フロントは続きを読む。 **→ 2026-09-29**: SQL で先に絞るかわりに、`search_assets` と同じ「足りるまで次の行を読み、読んだ行数で next_offset を返す」`fill_page` にした (可視性はバッチごとに SQL 1 本、別のバックエンドの写真も同じ判定で扱える)。顔クラスタと類似グループの一覧を、本人用も公開共有用も `{clusters|groups, next_offset, has_more}` にした。フロントは顔クラスタを最後のページまで読む ([project-audit-photo-authz-2026-09-29.md](../../prs/project-audit-photo-authz-2026-09-29.md))
- [x] ✅ **PA-204** (medium・S) プレビューの再生成と再索引は `require_asset_writable` (書き込み権か所有者か管理者)。 **→ 2026-09-29**: そのとおり (見えなければ 404、書けなければ 403)。フロントは 403 のとき写真のプレビューを「失敗」にせず元のまま理由だけ出す ([project-audit-photo-authz-2026-09-29.md](../../prs/project-audit-photo-authz-2026-09-29.md))
- [x] ✅ **PA-25** (high・M) 類似グループの一覧 (GET) から prune / backfill を外して photo_similarity_worker に移し、GET は reader で SELECT だけにする。PATCH の後の読み直しも 1 件だけ読む関数にする。 **→ 2026-09-29**: `maintain_similarity_groups` を photo_similarity_worker が起動時と 10 分ごとに呼ぶ (写真 1 枚ごとに writer を取り直し、グループにならなかった写真は覚えて次から飛ばす)。GET は reader で読むだけで、写真が 1 枚しか残っていないグループは出さない。PATCH の後の読み直しは PA-57 と同じコミットで 1 件読みにした ([project-audit-photo-authz-2026-09-29.md](../../prs/project-audit-photo-authz-2026-09-29.md))
- [x] ✅ **PA-122** (low・S) 空の人物グループの削除は、今回の操作でメンバーが減ったグループだけにする。 **→ 2026-09-29**: `delete_emptied_person_groups`: 今回人を外したグループのうち空になったものと、それで子を失って空になった親だけを消す ([project-audit-photo-authz-2026-09-29.md](../../prs/project-audit-photo-authz-2026-09-29.md))

## 段 8. 上書きと削除でデータを失わない

**共通部品**:

- `durable_copy` / `durable_write` — コピーの後にファイルと親ディレクトリを fsync する。
- blob の copy-on-write 置き換え — 新しい blob (新しい uuid) に書いて fsync し、inode の file_uuid・size・mtime の差し替えを 1 トランザクションでコミットしてから、古い blob を消す。ハードリンクは inode を共有するので、全部の名前に効く。
- `remove_name_and_maybe_inode` — 名前 (parent, name) を外し、nlink を読み直して 0 になった inode だけを消す。開いているハンドルがあれば、最後の release まで遅らせる。
- `create_linked_inode` — save_inode と link_child を 1 トランザクションで行う。

**順序**: 置き換えの部品 (PA-77 → PA-30) → それを使う入口 (PA-45・PA-44・PA-80) → 削除の部品 (PA-7 → PA-26・PA-69) → rename と MOVE の順序 (PA-66・PA-10・PA-111・PA-112) → **最後に PA-11**。PA-11 を先に直すと Web の上書きが実際に動き出し、ハードリンクを考えない削除 (PA-7) と先に消す上書き (PA-44) の経路に入ってしまう。段 6 の `authorize_unlink` を先に入れておく。

- [x] ✅ **PA-77** (medium・S) import_file を `durable_copy` にする。 **→ 2026-09-29**: `storage/durable.rs` の `durable_copy` (コピー・ファイルの fsync・親ディレクトリの fsync)。object storage と local FS の import_file、mirror の修復 (rebuild_worker) も使う ([project-audit-storage-2026-09-29.md](../../prs/project-audit-storage-2026-09-29.md))
- [x] ✅ **PA-30** (high・M) replace_file_contents を copy-on-write の置き換えにする。trait の既定 (fs・gdrive) は隣に一時ファイルを書いて rename する。 **→ 2026-09-29**: 新しい uuid の blob にするのはやめ、**uuid はそのまま**、mirror ごとに隣へ書いて fsync し、全部そろってから rename する (`durable::replace_all`)。uuid はリンク・共有・索引・共同編集が指すファイルの身元なので、保存のたびに変えられない。local FS は mode と所有者を保ったまま同じことをし、ほかにハードリンクがあればその場で書いて fsync する (`replace_user_file`)。gdrive は既定のまま (リモートは sync のあとの全体のアップロードでしか置き換わらない。手元のキャッシュが途中で切れることは残る) ([project-audit-storage-2026-09-29.md](../../prs/project-audit-storage-2026-09-29.md))
- [x] ✅ **PA-45** (medium・M) WebDAV PUT の上書きは PA-30 で直る。回帰テストで確かめる。 **→ 2026-09-29**: PA-30 で直った。回帰テスト (object storage の replace_file_contents: 両方の mirror が新しい内容・uuid はそのまま・残りの一時ファイル無し) と、dev の WebDAV PUT で確かめた ([project-audit-storage-2026-09-29.md](../../prs/project-audit-storage-2026-09-29.md))
- [x] ✅ **PA-44** (medium・M) upload_file・upload_finish・公開共有のアップロードの上書きを、「取り込み終えてから blob を差し替える」順にする (PA-30 の部品)。 **→ 2026-09-29**: 同じフォルダの隠れた仮の名前 (`.upload-<uuid>`) に取り込み、取り込めてから古いものを消して名前を付け替える (`plan_upload_target` → `import_name` → `commit_upload_target`)。上書きは今までどおり新しい inode になる ([project-audit-storage-2026-09-29.md](../../prs/project-audit-storage-2026-09-29.md))
- [x] ✅ **PA-80** (medium・S) WOPI の CheckFileInfo に LastModifiedTime を返し、PutFile で X-COOL-WOPI-Timestamp が合わなければ 409 (COOLStatusCode 1010) を返す。成功時は新しい LastModifiedTime を返す (返さないと 2 回目からの保存が必ず 409 になる)。 **→ 2026-09-29**: そのとおり。時刻の比較はミリ秒 (返した値と同じ精度)。ヘッダが無い保存 (利用者が上書きを選んだとき) は通す ([project-audit-storage-2026-09-29.md](../../prs/project-audit-storage-2026-09-29.md))
- [x] ✅ **PA-78** (medium・S) import_file・create_directory・VFS の create / mknod / symlink を `create_linked_inode` にする。起動時に dir_entries を持たない inode を掃除する (PA-69 と共用)。 **→ 2026-09-29**: `MetadataStore::create_linked_inode` (SQLite は 1 トランザクション、既定は順に行って失敗なら保存を戻す)。import_file は失敗したら blob も消す。FUSE の 4 か所は競合を EEXIST で返す。起動時の掃除は、開いたまま消えたファイル (PA-69) と同じ仕組みで行うので PA-69 に回した ([project-audit-storage-2026-09-29.md](../../prs/project-audit-storage-2026-09-29.md))
- [x] ✅ **PA-7** (high・M) delete_recursive を `remove_name_and_maybe_inode` の組み合わせに作り直す。 **→ 2026-09-29**: `delete_name(parent, name)`: ディレクトリなら中の名前を先に外し、名前を外してから、それが最後の名前 (nlink は dir_entries から数える) のときだけ inode と blob を消す。Web の削除・mkdir と アップロードの上書き・WebDAV の DELETE と COPY / MOVE の上書き・AI チャットの削除が使う。ほかの名前が残るなら FileDeleted に uuid を付けない ([project-audit-storage-2026-09-29.md](../../prs/project-audit-storage-2026-09-29.md))
- [x] ✅ **PA-26** (high・S) photo_event_worker は FileDeleted{file_uuid: None} を削除ではなく Upsert にする。Delete の前に、inode がまだ生きていないかも確かめる。 **→ 2026-09-29**: そのとおり (Upsert は残った名前へパスを付け直す) ([project-audit-storage-2026-09-29.md](../../prs/project-audit-storage-2026-09-29.md))
- [x] ✅ **PA-69** (medium・M) 最後の名前が消えても開いているハンドルがあれば、データの削除を最後の release まで遅らせる (VirtualFS に orphan の集合を持つ)。 起動時に dir_entries を持たない inode を掃除する (PA-78 から回した)。 **→ 2026-09-29**: `VirtualFS::remove_unnamed_inode` (開いているハンドルがあれば orphans に入れて残す) と `settle_orphan` (release で最後のハンドルが閉じたら消す)。FUSE の unlink と rename の置き換えが使う。起動時は、API と FUSE を始める前に `remove_nameless_inodes` (名前の無い inode を blob ごと消す)。写真の削除の確認 (PA-26) は、名前が残っているか (`parent_id`) で見るようにした ([project-audit-storage-2026-09-29.md](../../prs/project-audit-storage-2026-09-29.md))
- [x] ✅ **PA-66** (medium・S) rename の最初 (宛先を消す前) に、2 つの ino が同じバックエンドかを確かめ、違えば EXDEV を返す。Web の移動と WebDAV MOVE も同じ事前判定。 **→ 2026-09-29**: `MetadataStore::can_rename_between` (ルーティングは同じバックエンドか)。FUSE の rename は宛先を消す前に EXDEV、WebDAV の MOVE は 502。Web の移動は上書きせず (宛先の名前があれば飛ばす)、rename_entry が断るだけなので失うものは無く、そのままにした ([project-audit-storage-2026-09-29.md](../../prs/project-audit-storage-2026-09-29.md))
- [x] ✅ **PA-10** (high・M) WebDAV の MOVE / COPY で、上書き対象が Source の祖先か同じなら拒否する。上書きは「移動・複製を先に成功させてから古い宛先を消す」順にする。 **→ 2026-09-29**: 上書き対象が Source を含むなら 409。古い宛先はまず隠れた仮の名前 (`.dav-replaced-<uuid>`) へ退け、移動・複製が成功したら消し、失敗したら元の名前に戻す ([project-audit-storage-2026-09-29.md](../../prs/project-audit-storage-2026-09-29.md))
- [x] ✅ **PA-111** (low・S) WebDAV の COPY は見えない子を飛ばし、失敗したら作った分を巻き戻す (PA-10 と同じ部品)。 **→ 2026-09-29**: そのとおり (失敗したら作りかけのコピーを `delete_name` で消す) ([project-audit-storage-2026-09-29.md](../../prs/project-audit-storage-2026-09-29.md))
- [x] ✅ **PA-112** (low・S) REST と WebDAV の削除の後処理 (unlink・可視性の再計算・イベント・監査) を 1 関数にまとめる。 **→ 2026-09-29**: `files::delete_and_announce` (名前を外す・親のゴースト可視性・ディレクトリのイベント・監査)。REST・WebDAV・AI チャットの削除が使う ([project-audit-storage-2026-09-29.md](../../prs/project-audit-storage-2026-09-29.md))
- [x] ✅ **PA-11** (high・S) Web のアップロードで、overwrite と path を file より前に append する (FormData の組み立てを `buildUploadForm` 1 つに)。サーバーは file より後に来た制御フィールドをエラーにする。段 15 の PA-242 と同じ日に出す。 **→ 2026-09-29**: `lib/api/uploadForm.ts` の `buildUploadForm` (通常のアップロード・新規ファイル・公開共有のアップロード)。サーバーは file の次に来た parent_id / parent_uuid / path / overwrite を 400 にする。PA-242 と同じコミット ([project-audit-storage-2026-09-29.md](../../prs/project-audit-storage-2026-09-29.md))

## 段 9. ワーカーの失敗・SKIP を空の成功にしない

**共通部品**:

- 子タスクの結果の型で、成功 / SKIP (機能が無効・対象外) / 一時的な失敗を区別する。Phase 2 は成功した段だけを適用する。
- ack の status (ok / skipped / partial) を rag_index_state に記録し、list_rag_stale_inos が ok 以外も拾うようにする。**indexed=None で complete しても、record_rag_index_state は今の指紋で ok を刻む**ので、「指紋を渡さない」だけでは直らない。
- 設定を実行時に読む: 起動時の bool を渡すのをやめ、config_store (か watch チャンネル) をイベントごと・パスごとに読む。

**順序**:

- PA-85 を最初に。今は子の失敗で親が永久に waiting になるので、他の「失敗を失敗として返す」修正が親を止めてしまう。
- PA-24 と PA-61・PA-62・PA-63・PA-121 は、同じ apply_index_result を触るので一緒に。
- PA-36・PA-71・PA-140 は同時に。イベント経路が起動時の bool のままだと、無効の間も enqueue し続ける。
- PA-35 → PA-97 → PA-93 → PA-138。PA-93 の Phase 1 の SKIP を PA-35 より先に入れると、PA-35 が誤って刻んだ ok がそのまま Phase 1 の SKIP を起こし、悪くなる。
- PA-37 は PA-91 と同時か先に。上限を入れても、大きな PDF では PA-37 に当たる。

- [x] ✅ **PA-85** (medium・S) リース切れの回収では、親のある子を complete_child にエラーの結果で流し、親の無いものだけ failed にする。子が 1 件も残っていない waiting の親を pending に戻す掃除を足す。 **→ 2026-09-29**: そのとおり (回収と同じ、キューが空のときの 1 トランザクション)。dev には取り残された親は 0 件だった ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-24** (high・M) PhotoIndexResult の faces と clip を Option にし、Some の段だけを適用する。skipped / error の結果は status と last_error だけを更新する。ai-worker の顔検出 OFF は、空の成功ではなく skip で返す。顔検出を OFF にして再索引しても顔が残る回帰テストを足す (調査の補足)。 **→ 2026-09-29**: `faces: Option<Vec<_>>` と `clip_analyzed: Option<bool>` (HTTP の呼び手が省いたときは出力があれば「走った」)。apply_index_result は走った段の列だけを書く (顔の置き換えは `replace_asset_faces` に分けた)。ai-worker は顔検出 OFF のとき `faces_skipped` を返し、Phase 2 はそれを SKIP として顔に触れない ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-61** (medium・M) 手動の顔修正の付け直しを、配列の添字ではなく、埋め込みのコサイン類似度での 1 対 1 の対応にする。 **→ 2026-09-29**: `match_manual_faces`: 同じフレームの中で、埋め込みが両方あればコサイン類似度 (0.6 以上)、無ければ箱の IoU (0.5 以上) の高い順に 1 対 1 ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-62** (medium・S) Phase 2 待ちの親に再投入が来たら、task_results を消して Phase 1 からやり直す。子の結果に、解析した時点の size / mtime / file_uuid を入れる。 **→ 2026-09-29**: pending の行への enqueue は task_results を消す。子の結果に `analyzed` (file_uuid・size・modified_at) を刻み、Phase 2 は今の payload と違えば適用せずに Phase 1 へ戻る ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-63** (medium・S) 再索引のたびに、その資産の顔の切り抜きのディレクトリを消してから作り直す。photo_asset_faces を AUTOINCREMENT にする (0001_init.sql)。 **→ 2026-09-29**: そのとおり (顔を置き換えたときだけ消す。0001_init.sql の変更は新しい DB から効き、今の dev の DB は消してから作り直す方で守る) ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-121** (low・S) 資産の削除をトランザクションにし、関係するクラスタを再計算する。切り抜きも消す。 **→ 2026-09-29**: そのとおり (切り抜きは blob が消えた後でも全プールから消す) ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-170** (medium・M) OCR の例外では、Python 側が 500 (か明示の error) を返し、Rust 側は transcription を POST せずに fail(requeue) する。 **→ 2026-09-29**: Python は例外を握らず上げる (エンドポイントが 500)。読めない画像 (cv2) は今までどおり警告。Rust の yomitoku の子は、失敗なら transcription を POST せず `fail_task(requeue)` (使い切ったら PA-85 のとおりエラーの結果で親へ)。子を使わない単体の経路 (`build_image_units`) の失敗は PA-95 で扱う ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-95** (medium・M) 子の結果に「一時的な失敗」の印を持たせ、1 つでもあれば finalize を fail(requeue) か status=partial にする。 **→ 2026-09-29**: status=partial の方。子の結果の `error` とキャプションの `caption_failed` を Phase 2 が集め、ack に `status: "partial"`。`rag_index_state` に `partial` を足し (dev の DB に届くよう採番の `0003` で表を作り直した。行はそのまま)、reconcile は 6 時間休ませてから拾い直す。子を使わない単体の経路 (`build_image_units` の中の失敗) はまだ ok で記録する ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-94** (medium・S) Phase 2 から whisper を実行する分岐を消し、whisper の子の失敗は「文字起こし無し + 警告」で finalize する。 **→ 2026-09-29**: `PrecomputedMedia.from_children` が立っていれば (Phase 2)、字幕も文字起こしも無くても whisper をその場で走らせず、警告の索引イベントを出して文字起こし無しで仕上げる。失敗は PA-95 のとおり partial ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-36** (high・S) AI 処理が無効のときの SKIP は complete せず、遅延を付けて release する (または status=skipped で記録し、reconcile が拾う)。 **→ 2026-09-29**: `status: "skipped"` で ack し、バックエンドは何も記録しない (記録が無いか指紋が違うので、有効に戻した後の reconcile が拾う)。SKIP の判定は `coordinate_or_finalize` の先頭に移した ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-71** (medium・M) rag_event_worker・reconcile・ApiState が ai_processing_enabled を実行時に読む。reconcile は無効でも return せずに待つ。 **→ 2026-09-29**: `ConfigStore::ai_processing_enabled()` (キャッシュ付き) をイベントごと・パスごとに読む。ApiState の起動時の値は消した ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-140** (low・S) whisper を無効にしたら、キュー済みの whisper の子は {"disabled": true} で完了する。 **→ 2026-09-29**: そのとおり (保存済みの文字起こしが使えるときはそれを返す。失敗ではないので partial にしない) ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-35** (high・M) Phase 1 で取った (size, mtime_ns) を子と親の payload に載せ、ack と RDB への保存 (post_transcription など) にその値を使う。live の値と違えば ok を刻まず、子を出し直す。 **→ 2026-09-29**: Phase 1 の指紋を子の payload に載せ (`analyzed_fingerprint`)、子は結果に写して返す (`complete_child_for`)。Phase 2 は今の指紋と違えば何も保存も ack もせず、Phase 1 として子を出し直す。合っていれば今までどおり (その時点の指紋で保存しても内容と一致する) ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-97** (medium・S) failed になった親の task_results を、fail()・復活・prune_failed でも消す。指紋が live と違う結果は捨てる。 **→ 2026-09-29**: そのとおり (指紋の照合は PA-35 の Phase 2 で) ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-93** (medium・M) Phase 1 で鮮度の SKIP をする。ollama と yomitoku の子でも、保存済みのキャプション・OCR を再利用できるか見る (whisper の子と同じ形)。 **→ 2026-09-29**: Phase 1 で `is_indexed_and_current` かつ force でなければ子を出さず、process_ingestion の SKIP に任せる。ollama の子は保存済みの静止画キャプション・フレームキャプションを先に見て、あればモデルを呼ばずに `caption_reused` 付きで返す (Phase 2 は書き戻さない)。OCR は指紋つきの保存先が無いので再利用しない (Phase 1 の SKIP で、内容が同じ ok のファイルでは走らなくなる) ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-138** (medium・S) 拡張子が変わる rename では force を立てる (rag_index_state に拡張子を持たせる案もある)。 **→ 2026-09-29**: force の方。rag_event_worker の rag_index の payload に `force` を必ず入れ、拡張子が変わる rename だけ true ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-37** (high・S) Qdrant への upsert を 256 点程度に分けて送る。先に全部を消さず、新しい点を upsert してから、今回の id の集合に無い点だけを消す。 **→ 2026-09-29**: そのとおり (`replace_points_for_uuid`: 256 点ずつ upsert → uuid が同じで今回の id に無い点を `must_not has_id` で消す) ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-91** (medium・S) テキストの索引に、大きさとチャンク数の上限を入れる。超えた分は切り、truncated を記録する。 **→ 2026-09-29**: テキストは先頭 4 MiB だけ読み (途中で切れた UTF-8 の文字は落とす)、1 ファイルのチャンクは 2000 まで (文書も)。切ったことはユニットの extraction_warnings と CHUNK のイベントに残す。上限は定数で、設定にはしていない ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-92** (medium・M) whisper の子で、ダウンロードの直後に字幕を先に試す。whisper が off でも、動画なら字幕だけは読む。 **→ 2026-09-29**: ダウンロードの直後ではなく、その前に。バックエンドの `GET …/files/:uuid/subtitles` が保存されている blob から字幕を読む (無ければ 204)。whisper の子は動画ならまずこれを聞き、あれば whisper を回さない。Phase 1 は whisper が off でも動画には whisper の子を出し、子は字幕が無ければ `disabled` で終わる (ダウンロードしない) ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-257** (low・S) 空ファイルの完了イベントにも summary を入れる。push_summary_event は 2xx 以外を warn に出す。 **→ 2026-09-29**: そのとおり (`summary: ""`) ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-143** (medium・S) メディアメタデータのデバウンスに最大の待ち時間を入れる (または inode ごとのデバウンスにする)。 **→ 2026-09-29**: 最大の待ち時間の方 (最初のイベントから 10 秒) ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))
- [x] ✅ **PA-169** (medium・S) fp32 を指定されたらモデルを捨てて読み直し、fp32 に落ちたことを覚えておく。 **→ 2026-09-29**: そのとおり (覚えるのはプロセスの間だけ) ([project-audit-workers-2026-09-29.md](../../prs/project-audit-workers-2026-09-29.md))

## 段 10. プロセスを止めない

**共通部品**:

- async 文脈から重い同期処理を外に出す helper (`import_file_blocking` など。spawn_blocking に包む)。
- common に Range の解析 `parse_byte_range(header, size)`。webdav.rs の parse_range が suffix 指定と逆順を正しく扱えているので、それを移す。
- ユーザー由来の SQLite を時間予算つきで開く helper (spawn_blocking と progress_handler)。

**順序**: panic を止める S の修正 (PA-28・PA-131) を最初に。PA-16 の方針を PA-15 より先に決める (逆にすると、backend.env に自動で書かれる既定値と衝突する)。PA-13 はルートごとの上限 (PA-46) と同時に入れる (全体の上限だけを先に下げると WebDAV の PUT が壊れる)。PA-202 は段 12 の PA-72 の後。

- [x] ✅ **PA-28** (high・M) create / mknod の unwrap を EIO に替える (VirtualFS 全体の unwrap も洗う)。LocalFS に作成の経路を持たせる本対応は後でよい。 **→ 2026-09-29**: 読み直しは `read_back_created` (無い・読めないは EIO)。VirtualFS の本番コードの unwrap はこの 2 つだけだった。LocalFS の `next_inode` は 0 ではなくエラーを返すので、fs バックエンドの下の FUSE の create / mknod / symlink / mkdir は何も保存する前に EIO になる (作成の経路を持たせる本対応はまだ) ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-131** (low・S) mknod の通常ファイルにも inline_pattern を入れる。 **→ 2026-09-29**: そのとおり ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-12** (high・S) SQLite のプレビューを helper に通す (2 秒で中断)。テーブル名は sqlite_master の type='table' と照合する。 **→ 2026-09-29**: helper は `with_user_database` (spawn_blocking + 2 秒後に InterruptHandle で中断、中断は 422)。rusqlite に hooks の feature が無いので progress_handler ではなく interrupt にした。表に無い名前 (ビュー) は 404 ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-13** (high・M) 全体の本文の上限を小さく (1〜16 MiB) し、大きい本文が要るルートだけ上げる。公開ルーターは小さい上限にする。Caddy にも request_body max_size を入れる。 **→ 2026-09-29**: 全体 16 MiB・公開 1 MiB・チャットとチャンク 64 MiB・ファイルの中身 1 GiB (`BODY_LIMIT_*`)。Caddy は未認証の入口 (/api/v1/public (共有へのアップロードを除く)・/pages・/api/auth・cool.html) に 1MB。/api/fs は Caddy では絞らない (チャットの動画は 2 GiB まで。バックエンドがルートごとに持つ)。dev の Caddy は次の setup で入る ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-46** (medium・M) WebDAV の PUT を別のハンドラにし、本文をストリームで一時ファイルへ書く。同じ FS なら rename で取り込む。 **→ 2026-09-29**: PUT は本文をストリームで一時ファイルへ (`StagedBody`)、ほかのメソッドは XML を 1 MiB まで。上書きは `replace_file_contents_from_file` (ファイルから各ミラーの隣へコピー → rename、uuid はそのまま)。rename での取り込みは PA-201 に回す ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-32** (high・M) gdrive の初期化に失敗しても exit せず、同じ位置にオフラインのスタブを入れる (位置を詰めると、他のバックエンドの大域 ino がずれる)。 **→ 2026-09-29**: 届かないときは GoogleDriveBackend 自身がオフラインで始まり、使われたときに 30 秒おきに root を取り直す (`RootState`)。設定の誤り (資格情報が無い・root がフォルダでない) は `GoogleDriveBackend::unavailable` を同じ位置に入れる。別の型のスタブは作らなかった ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-253** (low・S) API サーバーが起動に失敗したら (スレッドの panic も) プロセスを終了し、systemd の再起動に任せる。 **→ 2026-09-29**: そのとおり (catch_unwind で panic も拾い、ランタイムは shutdown_background で待たずに exit(1)) ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-16** (high・M) env の重ね方を 1 つに決めて入れる (「決めること」)。UI の保存値を env が上書きしたときは WARN を出す。 **→ 2026-09-29**: (a) の形で、ただし既定値を書かないのではなく「既定値で埋めた名前」を backend.env に `FS_ENV_DEFAULTED` として添える (書かないと、env を直接読むコードが setup の既定値を失う)。バックエンドは既定値を設定 DB に無いところだけに使い、運用者が書いた値は今までどおり勝ち、保存値と違えば WARN。古い backend.env (FS_ENV_DEFAULTED 無し) は全部を明示として扱う (今までと同じ) ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-15** (high・M) 真偽値をすべて common/env.rs の厳格な解析に通し、FS_AUTH_ENABLED が解釈できなければ起動を止める。async-setup.sh の cb の行にも検証を入れる。 **→ 2026-09-29**: `env::parse_bool` (true/false・1/0・yes/no・on/off、大文字小文字を問わない)。FS_AUTH_ENABLED が読めなければ起動を止める (env が読めないときの空の設定 = 無認証への逃げ道も消した)。ほかの真偽値は WARN を出して未設定扱い。setup は FS_AUTH_ENABLED だけを検証する ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-115** (low・S) AI エンドポイントの表は行ごとに読み、型の違う行だけを WARN 付きで捨てる。 **→ 2026-09-29**: そのとおり ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-84** (medium・S) queue_status の読み取りを reader に移し、2 秒ごとの結果は watch チャンネルで配る。 **→ 2026-09-29**: reader へ移し、期限切れのスロットは消さずに読み飛ばす (消すのは既に writer 側がしている)。配り方は watch ではなく、1.5 秒のキャッシュ (見ている人数に関係なく 1 回、spawn_blocking で) ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-87** (medium・M) MediaMetadataStore::search の q と dir_prefix を SQL に寄せ、OFFSET をキーセットに替え、spawn_blocking に出す。 **→ 2026-09-30**: キーセットではなく、OFFSET の繰り返しそのものをやめて 1 回の並べ替えを読み進め、足りたら止める。フォルダの範囲は再帰 CTE の部分木、q は ASCII の 1 語なら名前 (祖先を含む) と文字の列の LIKE で先に絞る (パスは inode の木から作るので、厳密な判定は Rust のまま)。ハンドラは spawn_blocking ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-47** (medium・S) PROPFIND の Depth: infinity を 403 (propfind-finite-depth) で拒否し、走査は spawn_blocking に出す。 **→ 2026-09-29**: そのとおり (Depth の無い要求も infinity なので同じく 403) ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-43** (medium・S) batch-copy を spawn_blocking に出す。 **→ 2026-09-29**: そのとおり ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-201** (medium・S) アップロード系の 4 入口 (と WebDAV の COPY・AI チャット) の import_file を同じ helper に通す。同じ FS なら rename で取り込む。 **→ 2026-09-29**: `upload::import_uploaded_file` (spawn_blocking で `import_temp_file`。オブジェクトストレージは同じ FS なら rename、違えば今までどおりコピー)。WebDAV の COPY は複製の再帰ごと spawn_blocking。AI チャットの write_file も helper を通し、消していなかった一時ファイルを消すようにした。dev の既定の一時ディレクトリは tmpfs なので rename は効かず、PA-103 で置き場を移すまではコピー ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-202** (medium・M) ZIP の収集を spawn_blocking に移し、list_descendant_files と一括の可視性照合にする。件数と総量の上限を付ける。 **→ 2026-09-30**: そのとおり (`collect_zip_entries` 1 つにし、3 つのハンドラが spawn_blocking で呼ぶ。フォルダの下は `list_descendant_files` と 512 件ずつの `get_inodes`、問い合わせの無いバックエンドは同じ上限で辿る)。上限は 50,000 ファイル・64 GiB で、超えたら 413 ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-102** (medium・S) 画像アップスケールのデコード・リサイズ・保存を spawn_blocking に出す。magick は段 11 のランナーに。 **→ 2026-09-30**: 入力の正規化 (`prepare_upscale_input`) と出力の仕上げ (`finish_upscale_output`) を関数に分けて spawn_blocking で走らせる。起動時のベンチマークも同じ。magick のランナー化は段 11 のまま ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-116** (low・S) ネイティブバイナリの解決結果を OnceLock でキャッシュし、起動時に温めておく。 **→ 2026-09-30**: そのとおり (種類と CPU 限定の組ごと。API の起動時に spawn_blocking で温める) ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-49** (medium・S) return_to を URL として解釈し、同じオリジンの path + query + fragment だけを残す。制御文字とバックスラッシュを弾く。Redirect の前に HeaderValue で検査し、失敗なら "/" にする。 **→ 2026-09-29**: そのとおり ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-50** (medium・S) SSE の受信をバイト列のまま行で区切ってから UTF-8 にする (common に `ByteLineBuffer`。ollama.rs でも使う)。 **→ 2026-09-29**: そのとおり (`common/byte_lines.rs`。モデルの pull は元から行で切っていた) ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-110** (low・S) files.rs の Range の解析を `parse_byte_range` に替える。 **→ 2026-09-29**: `common::http::parse_byte_range` (webdav の実装を RFC 9110 に合わせて移した。逆順・複数・読めない範囲は無視して 200) ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))
- [x] ✅ **PA-120** (low・S) 写真のプレビュー・AI チャット・system.rs の Range の解析も同じ関数に替える。 **→ 2026-09-29**: そのとおり (プレビューの `resolve_preview_range` / `PreviewRange` は共通の関数と型の別名にした) ([project-audit-process-2026-09-29.md](../../prs/project-audit-process-2026-09-29.md))

## 段 11. 子プロセスと一時ファイルの後始末

**共通部品**:

- `run_media_command(cmd, timeout, class)` (async) — kill_on_drop(true) と timeout を付け、media_jobs の permit を子の wait が終わるまで持つ。ゲートはトレイトで受け取る形にしておく (PA-203 で実装を差し替える)。
- blocking 版 — rag worker の run_extraction_command (documents.rs) を common に上げる。
- `ScratchPath` (Drop で消すガード) — 今は同じ役目の型が 4 つある (code_sandbox の TempRoot、media.rs の ScratchFile、photo_index_worker の ScratchDirectory、rag_index_worker の TempWorkspace)。これに寄せる。
- 作業ディレクトリ `work_dir(kind)` = RAG_DATA_DIR/tmp/<kind>。`std::env::temp_dir()` の直使用を置き換える。

**順序**: ランナーとガードを先に作る。PA-203 (L) は最後 (ランナーがゲートのトレイトを受け取る形になっていれば、実装の差し替えだけで済む)。

- [x] ✅ **PA-99** (medium・S) ffmpeg の変換をランナーに通す。キャンセルでは子を kill して wait してから枠を返し、出力も消す。 **→ 2026-09-30**: 変換は進捗を stdout から読むので汎用のランナーには通さず、同じ性質 (kill_on_drop・キャンセルで kill して wait) を変換の側に入れた。キャンセルは abort ではなく CancellationToken で、枠待ちの間でも効く。ffprobe は共通のランナー (60 秒)。共通部品 (`common::process`・`common::scratch`) もこのコミットで入れた ([project-audit-subprocesses-2026-09-30.md](../../prs/project-audit-subprocesses-2026-09-30.md))
- [x] ✅ **PA-139** (low・S) 字幕抽出の ffmpeg / ffprobe をランナーに通す (Index のゲート)。 **→ 2026-09-30**: ゲートのクラスは呼び手が渡す (索引は Index、チャットは ConvertMedia)。バックエンドの字幕の API が外で取っていた枠は中へ移した (二重に取らない) ([project-audit-subprocesses-2026-09-30.md](../../prs/project-audit-subprocesses-2026-09-30.md))
- [x] ✅ **PA-249** (low・S) media_probe.rs の ffprobe とフレーム抽出をランナーに通す (permit は子が終わるまで)。 **→ 2026-09-30**: そのとおり ([project-audit-subprocesses-2026-09-30.md](../../prs/project-audit-subprocesses-2026-09-30.md))
- [x] ✅ **PA-254** (low・S) 写真索引の顔検出用の動画フレーム抽出をランナーに通す (Index のゲートと timeout)。 **→ 2026-09-30**: 写真索引の ffmpeg / ffprobe は全部 (顔検出のフレーム・キーフレームの 1 パス・等間隔の予備・長さと映像の有無の ffprobe) ([project-audit-subprocesses-2026-09-30.md](../../prs/project-audit-subprocesses-2026-09-30.md))
- [x] ✅ **PA-159** (medium・M) thumbnail.rs の ImageMagick を blocking 版のランナーに通す。`-limit time` と `-limit memory` も付ける (段 18 の PA-154 と一緒に)。 **→ 2026-09-30**: ImageMagick (`-limit memory 1GiB -limit map 2GiB -limit time 90`)・JxrDecApp・heif-thumbnailer を `run_blocking` (120 秒) に通した。files.rs のサムネイルの ffmpeg・ffprobe・ImageMagick も同じ。policy.xml の硬化 (PA-154) は段 18 のまま ([project-audit-subprocesses-2026-09-30.md](../../prs/project-audit-subprocesses-2026-09-30.md))
- [x] ✅ **PA-263** (low・S) (1) env.rs の検査に var_os を足す。(2) 出力名に validate_component_name を通す。(3) decode_with_imagemagick をランナーに通す。(4) コメントの文書のパスを、ファイル名だけに直す。 **→ 2026-09-30**: (1)〜(3) はそのとおり ((2) は yt-dlp の出力名、(3) はゲート付きの blocking 版 `run_media_command_blocking`)。(4) は今のコードにパスで文書を指すコメントが残っていなかった ([project-audit-subprocesses-2026-09-30.md](../../prs/project-audit-subprocesses-2026-09-30.md))
- [x] ✅ **PA-104** (medium・S) whisper サービスが受け取ったメディアを `ScratchPath` に置く。子プロセスに kill_on_drop を付ける。 **→ 2026-09-30**: そのとおり (whisper.cpp の CLI と音声の正規化の ffmpeg も) ([project-audit-subprocesses-2026-09-30.md](../../prs/project-audit-subprocesses-2026-09-30.md))
- [x] ✅ **PA-96** (medium・S) download_to_temp を `ScratchPath` で返す。全体の timeout を無通信時間の timeout に替え、Content-Length で空きを先に確かめる。 **→ 2026-09-30**: そのとおり ([project-audit-subprocesses-2026-09-30.md](../../prs/project-audit-subprocesses-2026-09-30.md))
- [x] ✅ **PA-103** (medium・M) 変換出力・アップスケール・whisper の置き場を `work_dir(kind)` に移し、起動時に掃除する。 アップロードの一時ディレクトリ (`FS_UPLOAD_TEMP_DIR` の既定 `/tmp/rag-system-uploads`) もプールと同じ FS に移す (PA-201 の rename が効くように)。 **→ 2026-09-30**: conversions・upscale (バックエンド)・whisper (whisper サービス)・index (索引ワーカーのダウンロードと文書の作業場) を `$RAG_DATA_DIR/tmp/<kind>` にし、それぞれの持ち主の起動時に掃除する。アップロードは表の既定を `$RAG_CONTAINER_DATA_DIR/tmp/uploads` に、Rust の既定も `work_dir("uploads")` に。dev の backend.env は前の setup が書いた `/tmp/rag-system-uploads` のままなので、次の setup で移る ([project-audit-subprocesses-2026-09-30.md](../../prs/project-audit-subprocesses-2026-09-30.md))
- [x] ✅ **PA-53** (medium・S) yt-dlp の出力先と write_file の一時ファイルを `ScratchPath` にする。 **→ 2026-09-30**: そのとおり (置き場は `$RAG_DATA_DIR/tmp/chat`、起動時に掃除。yt-dlp の取り込みは `import_uploaded_file` で rename) ([project-audit-subprocesses-2026-09-30.md](../../prs/project-audit-subprocesses-2026-09-30.md))
- [x] ✅ **PA-199** (medium・S) チャット用アップロードの仮置きを、1 時間ごとに全 uid で掃除する。受信中の .part も `ScratchPath` にする。 **→ 2026-09-30**: そのとおり ([project-audit-subprocesses-2026-09-30.md](../../prs/project-audit-subprocesses-2026-09-30.md))
- [x] ✅ **PA-252** (low・S) 確認待ち操作の実行本体を tokio::spawn に出す (要求が切れても最後まで走り、失敗時の戻しも通る)。yt-dlp に kill_on_drop を付ける。 **→ 2026-09-30**: そのとおり ([project-audit-subprocesses-2026-09-30.md](../../prs/project-audit-subprocesses-2026-09-30.md))
- [x] ✅ **PA-251** (low・S) ChatGpuPriorityGuard に Drop を付ける。 **→ 2026-09-30**: そのとおり (finish は drop するだけになった) ([project-audit-subprocesses-2026-09-30.md](../../prs/project-audit-subprocesses-2026-09-30.md))
- [x] ✅ **PA-141** (low・S) whisper.cpp の CLI のログを 1 ファイルに追記し、大きさで切る。 **→ 2026-09-30**: そのとおり (10 MiB で `.1` に 1 世代だけ残す) ([project-audit-subprocesses-2026-09-30.md](../../prs/project-audit-subprocesses-2026-09-30.md))
- [x] ✅ **PA-134** (low・S) メディア派生物の upsert は、生きた inode が無ければ行を作らない。孤児は起動時に掃除する。 **→ 2026-09-30**: そのとおり (EXIF・文字起こし・フレームと静止画のキャプションの 4 表) ([project-audit-subprocesses-2026-09-30.md](../../prs/project-audit-subprocesses-2026-09-30.md))
- [x] ✅ **PA-203** (medium・L) media_jobs のゲートをプロセス間で共有する (バックエンドの内部 API に acquire / release / heartbeat を足し、queue_slots と同じ lease 方式にする)。 **→ 2026-09-30**: 規模 L なので [media-job-gate-shared-2026-09-30.md](../done/media-job-gate-shared-2026-09-30.md) に切り出した。そのとおり (バックエンドのゲートの枠を `/api/v1/internal/media-jobs/{acquire,heartbeat,release}` で期限 30 秒の lease として貸し、索引ワーカーは起動時に借りる方にする。`media_jobs::acquire` がプロセスの設定で選ぶので呼び出し側は変えていない)。lease はメモリで持つ (ゲート自身がメモリなので)。待つのをやめた呼び手が次の解放まで列に残っていたのも直した ([project-audit-subprocesses-2026-09-30.md](../../prs/project-audit-subprocesses-2026-09-30.md))
- [x] ✅ **PA-330** (low・S) WhisperRuntime の一時ディレクトリを、動いているプロセスのもの (索引ワーカーは index、Whisper のサービスは whisper) にする。 **→ 2026-10-05**: そのとおり (WhisperRuntime::from_env に呼び手の一時ディレクトリの種類を渡す。サービスは whisper、索引ワーカーは index) ([project-audit-subprocesses-2026-09-30.md](../../prs/project-audit-subprocesses-2026-09-30.md))

## 段 12. ストレージのバックエンド

**順序**: PA-76 (high) は独立していて最初に直せる。gdrive の PA-73・PA-74・PA-75 は、キャッシュの鮮度判定 1 つで一緒に直す。ミラーは段 8 で書き込みの経路を変えた後 (PA-31 → PA-100 → PA-98)。PA-86 (L) は最後。

- [x] ✅ **PA-76** (high・M) gdrive の get_inode_by_uuid は、parents を root_folder_id まで辿り、配下でなければ None を返す (`root` の別名も)。全許可の既定の ACL を設定で変えられるようにする。 **→ 2026-09-30**: そのとおり。親を 1 段ずつ尋ねてマウントしたフォルダに着くものだけを返す (`walk_up_to_root`。親の無いマイドライブの root・外・循環・読めない親・64 段超は返さない。中と分かったフォルダは 60 秒覚える)。マウントしたフォルダの inode は `parent_id` を 0 にし、Drive 上の親を登録しない (`..` で外に出られた)。所有者と ACL はバックエンドの定義の `google_owner_uid` / `google_owner_gid` / `google_acl` で決め、書かなければ前と同じ全許可、読めない ACL ならバックエンドは空で起動する ([project-audit-storage-backends-2026-09-30.md](../../prs/project-audit-storage-backends-2026-09-30.md))
- [x] ✅ **PA-73** (medium・M) キャッシュに Drive の modifiedTime と size を記録し、open のときに違えば取り直す。 **→ 2026-09-30**: キャッシュの隣に写した内容の版 (Drive の size と md5、md5 が無ければ modifiedTime) を置き、open・API の読み出し・materialize・truncate は Drive の版と同じときだけ写しを使う (`cached_copy`) ([project-audit-storage-backends-2026-09-30.md](../../prs/project-audit-storage-backends-2026-09-30.md))
- [x] ✅ **PA-74** (medium・M) get_local_path は鮮度が合えば取り直さない。書き込み中のハンドルがあれば、キャッシュを差し替えない。アップロードは自分の fd から送る。 **→ 2026-09-30**: そのとおり。写しは版が合えば取り直さない。書き込みのハンドルは Drive の id ごとの数を持ち、ほかの書き手がいる写しは差し替えない。アップロードはハンドル自身のファイルから `read_at` で送り、パスがまだ自分のファイルのときだけ新しい版を書く ([project-audit-storage-backends-2026-09-30.md](../../prs/project-audit-storage-backends-2026-09-30.md))
- [x] ✅ **PA-75** (medium・S) truncate の前に、キャッシュが無い (または古い) なら取ってから set_len する。 **→ 2026-09-30**: そのとおり (`cached_copy` で今の内容を用意してから `set_len`) ([project-audit-storage-backends-2026-09-30.md](../../prs/project-audit-storage-backends-2026-09-30.md))
- [x] ✅ **PA-31** (high・M) ミラーの同期元を、mtime ではなく「最後に書いたプール」の記録で決める。truncate は書き込み先のプールだけにする。 **→ 2026-09-30**: 記録はプールの `.mirror-pending/<uuid>` (書き込みのハンドルが最初の書き込みの前と、書いて閉じるときに付ける)。同期は記録のあるコピーを同期元にし、始めた時点までの記録を消す。truncate と書き込みは記録のあるコピー (無ければ先頭) だけに行き、読み出しもそこから読む ([project-audit-storage-backends-2026-09-30.md](../../prs/project-audit-storage-backends-2026-09-30.md))
- [x] ✅ **PA-100** (medium・S) API の書き込みは、書いた時点で同期済みと記録し、イベント側の再コピーを省く (同じ記録を使う)。 **→ 2026-09-30**: API の書き込みには記録を付けず (replace は前の記録を消す)、記録が無いときは無い・大きさが違う・2 秒より古いミラーだけを直す。イベント側と見回りで同じ規則にした ([project-audit-storage-backends-2026-09-30.md](../../prs/project-audit-storage-backends-2026-09-30.md))
- [x] ✅ **PA-98** (medium・M) プールごとに識別ファイルを置き、それが無いプール (マウントされていない) をオフラインとして書き込み先から外す。 **→ 2026-09-30**: そのとおり (`.rag-pool-id`。id はバックエンドの DB に覚え、覚えているのに無いか違う id ならオフライン、初めてのプールには作る)。オフラインのプールは書き込み先・読み出し・ミラー・派生物・ベンチマークから外し、5 秒ごとに見直す。同期は写す直前にも確かめる ([project-audit-storage-backends-2026-09-30.md](../../prs/project-audit-storage-backends-2026-09-30.md))
- [x] ✅ **PA-72** (medium・M) RoutingMetadataStore の list_* で、引数をローカルに、戻り値を大域に変換する。複数バックエンドのテストを足す。 **→ 2026-09-30**: そのとおり。`list_file_inos_after` は大域の ino の順にバックエンドをまたいで続きと上限を扱い、`list_rag_stale_inos` は全部のバックエンドから、`list_descendant_files` は ino とパス (マウントの位置を前に付ける) を大域にして返す。2 つのバックエンドのテストを足した ([project-audit-storage-backends-2026-09-30.md](../../prs/project-audit-storage-backends-2026-09-30.md))
- [x] ✅ **PA-70** (medium・S) FUSE の flush から sync_all を外す (耐久性は fsync と段 8 の PA-77 で担保する)。 **→ 2026-09-30**: そのとおり。`BackendFile::flush_on_close` (既定は何もしない) を足し、FUSE の flush はサイズの記録とそれだけにした。Google Drive のハンドルはそこでアップロードする (閉じたときに届き、失敗は close(2) が返す) ([project-audit-storage-backends-2026-09-30.md](../../prs/project-audit-storage-backends-2026-09-30.md))
- [x] ✅ **PA-128** (low・S) インラインのまま開いた読み取りハンドルは、実体化されたら実ファイルを開き直して読む。 **→ 2026-09-30**: そのとおり (読み取りで inode がもうインラインでなければ、そのハンドルに実ファイルを開いて付け、以後は普通のハンドルとして読む) ([project-audit-storage-backends-2026-09-30.md](../../prs/project-audit-storage-backends-2026-09-30.md))
- [x] ✅ **PA-129** (low・S) 開いたままのハンドルの大きさを、周期タイマで行に書く (または、文書の記述を「FUSE の stat か close まで」に直す)。 **→ 2026-09-30**: 周期のほう。0.5 秒ごとの見回りが、1 秒以上書いていない開いたハンドルの大きさを `update_inode` (大きさと時刻だけ) で書く。行へ大きさを書く 3 か所は 1 つのロックで順に書く。dev で、開いたまま止めたハンドルの大きさが 1.5 秒で一覧に出た ([project-audit-storage-backends-2026-09-30.md](../../prs/project-audit-storage-backends-2026-09-30.md))
- [x] ✅ **PA-86** (medium・L) MetadataStore に列ごとの更新 (set_content_meta / set_acl / set_mode / set_owner / set_xattr / set_times) を足し、update_content_metadata・replace_file_contents・apply_acl_update・xattr 系から移す。save_inode は新規作成の専用にしていく (呼び出しは 66 か所)。 **→ 2026-09-30**: 規模 L なので [inode-column-updates-2026-09-30.md](../done/inode-column-updates-2026-09-30.md) に切り出した。 **→ 2026-09-30**: 6 つの関数ではなく、変える列だけを持つ `InodeUpdate` を 1 つのトランザクションで当てる `update_inode` にした。VFS (書き込みの記録・chmod・chown・utimens・setattr・link・xattr) と API とバックエンド (ACL の更新・回転・PROPPATCH・中身の置き換え・実体化) を移し、`save_inode` は作る所 (と WebDAV の COPY) だけに残して、ソースを読むテストで増やさない ([project-audit-storage-backends-2026-09-30.md](../../prs/project-audit-storage-backends-2026-09-30.md))
- [x] ✅ **PA-323** (low・S) FUSE のマウントの計測を起動時に呼ぶか、使われない計測と `fuse_performance` を消す。 **→ 2026-10-05**: 呼ぶ方にした (マウントの前に立てたスレッドが statfs でマウントが FUSE になるのを 60 秒まで待ち、1 回計測する)。dev でダッシュボードの値が入った ([project-audit-storage-backends-2026-09-30.md](../../prs/project-audit-storage-backends-2026-09-30.md))

## 段 13. 写真の検索と索引 (バックエンド)

- [x] ✅ **PA-19** (high・S) AI の photo_search で検索語が空なら、SQL の経路 (paged_sql_search) を使う。 **→ 2026-09-30**: そのとおり。ギャラリーと同じ `filtered_newest_first` (フィルタだけで新しい順、`paged_sql_search` の包み) を通す ([project-audit-photo-search-2026-09-30.md](../../prs/project-audit-photo-search-2026-09-30.md))
- [x] ✅ **PA-20** (high・S) SearchPhotosRequest に person_id_groups を足し、人物の AND 条件を通す (PA-19 と同じ変更)。 **→ 2026-09-30**: そのとおり (古い検索 `search_assets` も同じ欄を渡す) ([project-audit-photo-search-2026-09-30.md](../../prs/project-audit-photo-search-2026-09-30.md))
- [x] ✅ **PA-88** (medium・S) テキストの retriever の足切りを take_while から filter にする (または best_score の順に並べ直す)。 **→ 2026-09-29**: filter にした (並びは retriever のまま)。デバッグ出力は候補ごとに `kept` を返す。dev の 20 クエリで、同じ応答に古い足切りを当て直した値と比べて P@10 0.765 → 0.785、recall@10 0.573 → 0.584 ([photo-search-text-cut-2026-09-29.md](../../prs/photo-search-text-cut-2026-09-29.md))
- [x] ✅ **PA-89** (medium・S) 写真検索の RAG への問い合わせの候補数を有界にし、payload を必要なフィールドだけに絞る。 **→ 2026-09-30**: そのとおり。写真の経路のプロフィールで候補数を `top_k * 2` (1,000) にし、Qdrant には採点が読む 18 個のキーだけを頼む。dev で 1 回 12.2 MB → 3.3〜6.6 MB、足切りを越えるファイルは全部 1,000 位の内側 ([project-audit-photo-search-2026-09-30.md](../../prs/project-audit-photo-search-2026-09-30.md))
- [x] ✅ **PA-64** (medium・M) イベントバスの Lagged を受けたら、差分スキャンを 1 回走らせる (rag_event_worker・thumbnail_worker と共通の部品にする)。期限切れの処理で受信を止めない。 **→ 2026-09-30**: そのとおり。共通部品は `workers/catch_up.rs` の `CatchUp` (Lagged で pass を頼み、バスが静かになってから 1 回起こす)。写真は取り直しの pass (inode と資産の突き合わせ) をイベントと同じキューに入れ、期限の来た ino は処理の担当に渡すだけにした。サムネイルは溢れたら木を 1 回全部なめ、RAG は reconcile の pass を前倒しする ([project-audit-photo-search-2026-09-30.md](../../prs/project-audit-photo-search-2026-09-30.md))
- [x] ✅ **PA-101** (medium・S) サムネイルワーカーが Renamed も見る。拡張子で判定する他のワーカーも確かめる。 **→ 2026-10-05**: そのとおり (拡張子が変わる `Renamed` だけ)。拡張子で判定する他のワーカー (写真・メディアのメタデータ・RAG) は `Renamed` を見ていた ([project-audit-photo-search-2026-09-30.md](../../prs/project-audit-photo-search-2026-09-30.md))
- [x] ✅ **PA-142** (low・S) サムネイルの回収のカーソルを DB に保存する。 **→ 2026-10-05**: そのとおり (`system_kv` の `thumbnail_reconcile_cursor`) ([project-audit-photo-search-2026-09-30.md](../../prs/project-audit-photo-search-2026-09-30.md))
- [x] ✅ **PA-144** (low・S) サムネイルは生成してから rename で差し替える (先に消さない)。 **→ 2026-10-05**: そのとおり。一時名で書いて rename で差し替え、起動時の一時ファイルの掃除に `thumbnails` も入れた ([project-audit-photo-search-2026-09-30.md](../../prs/project-audit-photo-search-2026-09-30.md))
- [x] ✅ **PA-65** (medium・M) AclUpdated / AttributesChanged を受けたら、Qdrant の可視性の payload だけを書き換えるジョブを足す。 **→ 2026-10-05**: `AclUpdated` だけで `Visibility` のジョブを積み、公開済みの資産の点の `owner_uid` / `acl_principals` を `set_payload` で直す。`AttributesChanged` は時刻・xattr・サムネイルの完成で、読める人を変えない (chmod・chown も `AclUpdated` で来る) ので見ない ([project-audit-photo-search-2026-09-30.md](../../prs/project-audit-photo-search-2026-09-30.md))
- [x] ✅ **PA-127** (low・S) モデルが同じなら CLIP のベクトルを送り直さない。送り直すときは、先に公開済みの印を戻す。 **→ 2026-10-05**: そのとおり。印は送ったベクトルがまだ保存されているものと同じときだけ付ける。送り直しが消えたコレクションを埋め戻していた分は、起動時にコレクションが無ければ印を全部消すことで残した ([project-audit-photo-search-2026-09-30.md](../../prs/project-audit-photo-search-2026-09-30.md))
- [x] ✅ **PA-125** (low・S) asset_id の無い PeopleChanged では、クラスタと人物から資産を引いて字句索引を作り直す。 **→ 2026-10-05**: そのとおり。人物かクラスタの id を持つ `PeopleChanged` を 1 つのジョブ (`TextIn`) にし、ワーカーが該当する資産を 500 件ずつ辿って作り直す ([project-audit-photo-search-2026-09-30.md](../../prs/project-audit-photo-search-2026-09-30.md))
- [x] ✅ **PA-126** (low・S) パスの接頭辞での資産の列挙をページングにする。 **→ 2026-10-05**: そのとおり。同じ `TextIn` のジョブで、配下を ino の順のページで最後まで辿る (イベントの側でジョブを件数ぶん積まない) ([project-audit-photo-search-2026-09-30.md](../../prs/project-audit-photo-search-2026-09-30.md))
- [x] ✅ **PA-305** (medium・S) 静止画の clip の子の条件を、動画と同じ `similarity_enabled || semantic_search_enabled` にする。子を作る条件と `embedding_is_stale` の条件を 1 つの関数にまとめ、片方だけが変わらないようにする。類似検出を OFF・意味検索を ON にして再起動しても再索引に回らないことの回帰テストを足す。 **→ 2026-09-29**: 子を作る条件・投入の入口 2 か所・`embedding_is_stale` を `photo_index_work` 1 つにまとめた。静止画も意味検索だけで clip の子を作る。回帰テストを足した ([photo-index-unindexable-2026-09-29.md](../../prs/photo-index-unindexable-2026-09-29.md))
- [x] ✅ **PA-306** (low・S) 逆ジオ解決で `upsert_geocode_metadata` を書いたら、その地点の資産に Text ジョブを投げる (PA-125 と同じく、資産を引いて字句索引を作り直す)。 **→ 2026-09-28**: 画像検索の計画の 3-C (逆ジオ解決を Text ジョブの投入点にする) として直した。逆ジオの定期実行を ApiState ができた後に起動するようにし、解決できたら `inos_with_geocode_key` で引いた資産に Text ジョブを投げる。dev で東京の 5 地点を解決し直し、6 枚の字句索引に「東京」が入ったことを確かめた
- [x] ✅ **PA-309** (low・S) `rag_search_photo_files` で人物名の展開を埋め込みの入力に混ぜず、元のクエリだけで引く。人物の絞り込みは SQL の person の条件 (PA-20 の person_id_groups) に任せる。 **→ 2026-09-30**: そのとおり (search_rag のツールの展開はそのまま) ([project-audit-photo-search-2026-09-30.md](../../prs/project-audit-photo-search-2026-09-30.md))
- [x] ✅ **PA-310** (medium・S) 写真の索引で、ffprobe で映像ストリームが無いと分かったファイルには clip と顔の子を作らず、ベクトルが無いことを陳腐化と見なさない (PA-305 の判定の関数に入れる)。 **→ 2026-09-29**: コーディネータが ffprobe で映像ストリーム (カバー画像を除く) を確かめ、無ければ `skipped` (「no video stream」) にする。dev の ino 8 が skipped になり、再起動で再投入されない ([photo-index-unindexable-2026-09-29.md](../../prs/photo-index-unindexable-2026-09-29.md))
- [x] ✅ **PA-311** (low・S) キーフレームの抽出が失敗したら、一様な間隔の抽出に落として少なくとも数枚のベクトルを作る。 **→ 2026-09-29**: キーフレームの 1 パスが失敗したら、シークで均等な間隔の最大 60 枚に落とす。dev の ino 7 は PA-313 の変更で 1 パスが通るようになり、187 点が付いた ([photo-index-unindexable-2026-09-29.md](../../prs/photo-index-unindexable-2026-09-29.md))
- [x] ✅ **PA-312** (low・S) ラスタ化に失敗する画像は、失敗の結果を記録して再試行し続けない (PA-310 と同じ「作れないものは作れないと記録する」形)。 **→ 2026-09-29**: 入力を作れない失敗は `input unavailable:` を付けて再試行し、使い切ったら、全部の子が読めなければ `skipped`、他の子が成功していれば今のモデルで解析済み (ベクトル無し) として記録する。dev の ino 880 が skipped になった ([photo-index-unindexable-2026-09-29.md](../../prs/photo-index-unindexable-2026-09-29.md))
- [x] ✅ **PA-313** (low・S) キーフレームの時刻を、ffprobe で数えた数との突き合わせではなく、デコードした側から取る (`showinfo` の `pts_time` など)。`-skip_frame` が効かない VP9 は `select` でキーフレームに絞る。均等割りに落とす経路は、時刻が本当に取れないときだけにする (PA-311 と同じ関数の変更)。 **→ 2026-09-29**: `select=key,showinfo` にし、時刻は showinfo の `pts_time` から取る。dev の ino 6 の時刻が ffprobe のキーフレームの時刻と一致した ([photo-index-unindexable-2026-09-29.md](../../prs/photo-index-unindexable-2026-09-29.md))
- [x] ✅ **PA-124** (low・S) GLOB をやめて substr の比較にする。 **→ 2026-10-05**: substr ではなく、写真の絞り込みのフォルダの条件と同じ `inode_paths` の主キーの範囲 (`>= '<フォルダ>/' AND < '<フォルダ>0'`) にした。意味は同じで、索引が効く ([project-audit-photo-search-2026-09-30.md](../../prs/project-audit-photo-search-2026-09-30.md))
- [x] ✅ **PA-123** (low・S) LIKE に ESCAPE '\' を付ける (media_metadata.rs の like_pattern も寄せる)。 **→ 2026-10-05**: そのとおり。写真のストアの `LIKE` 3 か所に `ESCAPE` を付け、パターンはメディアのメタデータのストアの `escaped_like_pattern` 1 つにした (メディアのメタデータの `like_pattern` はエスケープしていなかったので消した) ([project-audit-photo-search-2026-09-30.md](../../prs/project-audit-photo-search-2026-09-30.md))
- [x] ✅ **PA-137** (low・S) 写真の FTS に漢字 1 文字の列を足す (0001_init.sql)。 **→ 2026-10-05**: そのとおり (`fts5(grams, kanji, ...)`。漢字 1 文字の語だけ `kanji` の列で引き、ほかの語は `grams` の列)。チャットの履歴の検索の式は変えていない。dev の DB は `photo_search_fts` だけを作り直す必要がある (手順は prs。起動時の照合が文書を作り直す) ([project-audit-photo-search-2026-09-30.md](../../prs/project-audit-photo-search-2026-09-30.md))
- [x] ✅ **PA-256** (low・S) 共有ギャラリーの検索の応答に match_frame_ms を足す。 **→ 2026-10-05**: そのとおり (バックエンドだけ。フロントは持ち主のギャラリーと同じ部品で、欄が来れば使う) ([project-audit-photo-search-2026-09-30.md](../../prs/project-audit-photo-search-2026-09-30.md))
- [x] ✅ **PA-329** (low・M) 写真のプレビュー・メディアの EXIF・写真の検索索引の購読も、取り残されたら CatchUp で見回りを頼む。 **→ 2026-10-05**: そのとおり (3 つとも CatchUp を使い、静かになってから見回る。プレビューは頭から歩き直し、EXIF は行が古いファイルを積み、検索索引は全部の字句文書と見える人を作り直す) ([project-audit-photo-search-2026-09-30.md](../../prs/project-audit-photo-search-2026-09-30.md))

## 段 14. AI チャット

**共通部品**:

- 1 ターン分の状態 (会話 ID・AbortController・世代・流している本文 `answerRef` の StreamedAnswer) を 1 つの ref にまとめた「ターンコントローラ」。`answerRef` は 69d89e2 で増えた。調査の PA-195 にある `fullContentRef` は今は `answerRef`。
- 中断の判定 `isAbortLike(err)` (ApiError の kind='canceled' も含む。段 15 と共用)。
- 行の分け方を 1 関数にまとめ、read_file の番号付け・grep・edit_file_lines・text_diff・edit_match.rs の file_lines (`\n` だけで切る。PA-117) で共有する。

**順序**: PA-284 → PA-195 → PA-194 (L。バックエンドの停止 API が要る)。

- [x] ✅ **PA-284** (low・S) handleSend の catch を `isAbortLike` にする。 **→ 2026-10-05**: そのとおり ([project-audit-ai-chat-2026-09-30.md](../../prs/project-audit-ai-chat-2026-09-30.md))
- [x] ✅ **PA-195** (high・M) 承認カードの実行は、クリックした時点の会話 ID と世代を控え、await の後に違っていたら画面を触らない。trace は添字ではなく id で探す。handleSend は activeSessionIdRef を黙って書き換えない。 **→ 2026-10-05**: そのとおり (ターンコントローラは `components/AIChat/turnController.ts`。カードは `operation_id` で探す。続きは押した会話に送り、この画面がその会話でターンを読んでいる間は終わりを待つ。画面がほかの会話に移っていれば、描かずに送って最後まで読む) ([project-audit-ai-chat-2026-09-30.md](../../prs/project-audit-ai-chat-2026-09-30.md))
- [x] ✅ **PA-194** (high・L) バックエンドの active_turns を「会話 ID → CancellationToken」の表にし、停止の API (所有者を検査する) を足す。フロントは停止・生成中の編集・アンマウントでこれを呼ぶ。409 を区別して専用の文言を出し、送った文と添付を入力欄に戻す。69d89e2 から、ツールが有効でも各ステップの本文が draft_token として画面に流れる。一方サーバーの `final_reply` は、ツール呼び出しの無いステップが終わったときにしか決まらない。そのため途中で止めると「画面には途中の本文があるのに、保存される行は空」になる。止めた時点の下書きを本文として保存するか、エラーの経路と同じく `take_back_draft` で取り消すかを決める。プロバイダのストリームの読み取り (ollama_chat_once / openai_chat_once) でも止めるかも決める。 **→ 2026-09-30**: 規模 L なので [chat-turn-stop-2026-09-30.md](../done/chat-turn-stop-2026-09-30.md) に切り出した (段 1 のサーバー側は済み)。 **→ 2026-10-05**: 段 2 の画面の側も済んだ ([chat-turn-stop-2026-09-30.md](../done/chat-turn-stop-2026-09-30.md))。停止と生成中の編集は先にサーバーのターンを止め、次の送信は止めたターンが終わるまで待つ。行の番号が来る前の編集は、ターンが終わってから会話を読み直して truncate する。409 `turn_in_progress` は吹き出しを消し、文と添付を入力欄に戻して理由を出す。アンマウントでは止めない (戻れば入り直せるため) ([project-audit-ai-chat-2026-09-30.md](../../prs/project-audit-ai-chat-2026-09-30.md))
- [x] ✅ **PA-246** (medium・S) テキスト添付付きの質問の編集で、本文を truncate より先に取り直す (失敗なら truncated=true)。 **→ 2026-10-05**: そのとおり (読み込んだテキスト添付は preview が保存のバイト数より短ければ印を付け、編集のときに `GET /ai/chat/attachments/:id` で全文を取る。truncate は画像・文書も含めた取り直しが済んでから送る) ([project-audit-ai-chat-2026-09-30.md](../../prs/project-audit-ai-chat-2026-09-30.md))
- [x] ✅ **PA-287** (low・S) 追跡していない変換ジョブは、Pending ではなく最終状態を描く (段 15 の PA-196・PA-245 と同じ片付け方の上で直す)。 **→ 2026-10-05**: そのとおり (`components/AIChat/useConversionJobRows.ts`。ウィジェットで終わったジョブの状態を覚え、開き直した会話のジョブは 1 回だけサーバーに問う。走っていればウィジェットに渡し、404・403 は「サーバーに記録がありません」と描く。終わったものはウィジェットに戻さない) ([project-audit-ai-chat-2026-09-30.md](../../prs/project-audit-ai-chat-2026-09-30.md))
- [x] ✅ **PA-198** (medium・S) read_file / open_original_file は、拡張子ではなく probe の結果 (音声・動画のストリームがあるか) で音声・動画と決める。 **→ 2026-10-05**: そのとおり (拡張子が音声・動画のときは ffprobe で映像か音声の流れを確かめ、無ければテキストとして読む) ([project-audit-ai-chat-2026-09-30.md](../../prs/project-audit-ai-chat-2026-09-30.md))
- [x] ✅ **PA-200** (medium・M) 長いファイルの区間ごとの文字起こしをキャッシュし、区間を固定の境界に揃える。 **→ 2026-10-05**: そのとおり (区間は上限の倍数に揃え、ファイルの中身を鍵に 6 時間・最大 32 区間をメモリに持つ。区間が頼まれた範囲より手前で終わるときは続きの start を添える) ([project-audit-ai-chat-2026-09-30.md](../../prs/project-audit-ai-chat-2026-09-30.md))
- [x] ✅ **PA-250** (low・S) 長さが取れないときは、抽出の段に -t max_seconds を付ける。 **→ 2026-10-05**: そのとおり (長さが不明なら最初の区間として上限まで取り出し、取り出した長さが上限より短ければ全体として保存する)。文字起こし用の音声の取り出しも共通のランナーに通した ([project-audit-ai-chat-2026-09-30.md](../../prs/project-audit-ai-chat-2026-09-30.md))
- [x] ✅ **PA-117** (low・S) 編集の曖昧一致で、SEARCH と REPLACE が改行で終わるときに空行が増えるのを直す。 **→ 2026-09-30**: そのとおり (曖昧一致の当たりは改行の手前までなので、SEARCH が改行で終わるとき REPLACE の末尾の改行を 1 つ外す) ([project-audit-ai-chat-2026-09-30.md](../../prs/project-audit-ai-chat-2026-09-30.md))
- [x] ✅ **PA-118** (low・S) 単独の CR を改行として数えない (行の分け方を 1 関数にする)。 **→ 2026-09-30**: 行の切り方を `ai_chat/lines.rs` の 1 つにし (`\n` で切り、単独の `\r` は行の中)、read_file の番号・grep・edit_file_lines・編集の一致・差分が使う ([project-audit-ai-chat-2026-09-30.md](../../prs/project-audit-ai-chat-2026-09-30.md))
- [x] ✅ **PA-119** (low・S) write_file の content を trim しない。最終行を置き換えるときに末尾の改行を保つ。差分に末尾の改行の違いを出す。 **→ 2026-09-30**: そのとおり (write_file の本文は提案と実行のどちらでも trim しない、置き換えた範囲の最後の行の改行は最終行でも残す、差分は git と同じく `\ No newline at end of file` を出す) ([project-audit-ai-chat-2026-09-30.md](../../prs/project-audit-ai-chat-2026-09-30.md))
- [x] ✅ **PA-308** (low・S) photo_search のツール説明から、撤去したラベルの絞り込みを消す。 **→ 2026-09-29**: 説明の「ラベル」を「種類 (画像・動画)」に替え、同じ絞り込みの別名 11 個をスキーマから外した (ハンドラは別名も読む) ([chat-prompt-fixed-overhead-2026-09-29.md](../../prs/chat-prompt-fixed-overhead-2026-09-29.md))
- [x] ✅ **PA-90** (medium・S) 起動時のベンチの待機を、部品ごとにする。 **→ 2026-10-05**: そのとおり (`WorkerPart`: OCR は OCR、顔は顔、写真の埋め込みはワーカーの応答だけを待つ) ([project-audit-ai-chat-2026-09-30.md](../../prs/project-audit-ai-chat-2026-09-30.md))
- [x] ✅ **PA-135** (low・S) OCR と顔のベンチの接続先を DB のエンドポイントの表から決め、URL を署名に入れる。 **→ 2026-10-05**: そのとおり (OCR・顔・CLIP の接続先は設定の表から引き、3 つの URL を再利用の署名に入れた) ([project-audit-ai-chat-2026-09-30.md](../../prs/project-audit-ai-chat-2026-09-30.md))
- [x] ✅ **PA-136** (low・S) 失敗を含むベンチの結果は保存しない (再利用しない)。 **→ 2026-10-05**: そのとおり (有効な項目に失敗があれば表示だけして保存しない) ([project-audit-ai-chat-2026-09-30.md](../../prs/project-audit-ai-chat-2026-09-30.md))
- [x] ✅ **PA-321** (low・S) yt-dlp のダウンロードは `urls` / `queries` の全部を承認待ちの操作に入れる (または、2 つ目以降を断ってモデルに伝える)。 **→ 2026-10-05**: 2 つ目以降を断ってモデルに伝える方にした (1 回の呼び出しに 2 件以上あれば、全部を名指しして 1 件ずつ呼び直すようエラーで返す。承認のカードも 1 件ずつになる) ([project-audit-ai-chat-2026-09-30.md](../../prs/project-audit-ai-chat-2026-09-30.md))
- [x] ✅ **PA-328** (low・S) 会話の検索の索引にも漢字 1 文字の列を足し、1 文字の語はそこで引く (PA-137 と同じ。0001_init.sql)。 **→ 2026-10-05**: そのとおり (ai_chat_messages_fts に kanji の列を足し、1 文字の語はそこで引く。dev の表は作り直す) ([project-audit-ai-chat-2026-09-30.md](../../prs/project-audit-ai-chat-2026-09-30.md))

## 段 15. フロントの共通の約束

**共通部品**:

- `errorStatus(e)` / `errorMessage(e)` / `isAbortLike(e)` と、`.response` の参照を禁じる ESLint のルール (no-restricted-syntax)。ステータスで分岐する 4 か所 (FileUploadProvider.tsx:186・configService.ts:66・SharedView.tsx:275 / 296) と、`e.response?.data` をメッセージに使う 13 か所を一度に置き換える。
- `isImeComposing(e)` (nativeEvent.isComposing か keyCode 229)。
- `copyTextToClipboard` だけを使う (navigator.clipboard の直呼びを lint で禁止する)。
- `useReconnectingEventSource` (LogViewer の再接続の実装を共通にする)。

**順序**: API クライアントの束 (PA-242 ほか) → ジョブの表示 (PA-196・PA-245・PA-285) → 設定画面 (PA-197・PA-106 の後に PA-244)。PA-293 (1 行) を早めに入れると、他のキー系の修正の確認が楽になる。PA-242 は段 8 の PA-11 と同じ日に出す。

- [x] ✅ **PA-242** (high・S) 409 の判定を `errorStatus(err) === 409` に、取り消しの判定を `isAbortLike` にする (upload と delete の両方)。 **→ 2026-09-29**: そのとおり (`lib/api/errors.ts` に 2 つとも新設)。PA-11 と同じコミット ([project-audit-storage-2026-09-29.md](../../prs/project-audit-storage-2026-09-29.md))
- [x] ✅ **PA-286** (low・S) checkSetupStatus を ApiError の status / kind で分ける。 **→ 2026-09-30**: そのとおり (404 はセットアップ済み、応答なしと 5xx は API 停止。PrivateAppShell と同じ分け方)。共通部品の `errorMessage` と `.response` を禁じる lint を同じコミットで入れ、`e.response` を読んでいた 15 か所を全部置き換えた ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-288** (low・S) SharedView の 401 の分岐を直し、表示には e.message を使う。 **→ 2026-09-30**: そのとおり (401 の判定は `errorStatus`、表示は `errorMessage`) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-258** (low・S) 共有リンクのアップロードをファイルごとに catch し、最後に 1 回だけ通知する。 **→ 2026-09-30**: そのとおり (ファイルごとに続け、失敗したファイルの名前と理由を最後に 1 回の alert で出す) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-196** (high・M) 転送ウィジェットで失敗の数を数え、1 件でもあれば警告色の見出しにして、自動では消さない (各 Provider に成功分だけを消す clearSucceeded を足す)。 **→ 2026-09-30**: そのとおり (失敗があれば警告色の「N 件のタスクが失敗しました」にし、3 秒後の片付けは成功分だけ。展開した一覧の失敗の行に理由を出す) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-245** (medium・S) 変換ジョブのポーリングで 404 / 403 を終わり (Failed) として扱い、network / server の失敗では間隔を延ばす。 **→ 2026-09-30**: そのとおり (404・403 は Failed にして終わる。それ以外は 2 秒から 30 秒まで倍々に延ばし、応答待ちの間は重ねて問わない) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-285** (low・S) ConversionProvider に cancelAllJobs を足し、「すべてキャンセル」から呼ぶ。 **→ 2026-09-30**: そのとおり ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-197** (high・M) 設定画面は、管理者のときだけ GET /config を呼ぶ。非管理者には個人設定の節を描く。 **→ 2026-09-30**: そのとおり (「画像に対する設定」のボタンはシェルの設定で出す。管理者で読み込みに失敗したときも、エラーは管理者の節だけにした) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-106** (medium・S) tasks/pending の呼び出しを消す (結果が使われていない)。失敗の種類によって一時停止を分ける。 **→ 2026-09-30**: そのとおり (止めるのは応答なしか 5xx のときだけで、60 秒で再開する。403・404 はそのファイルだけ) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-244** (medium・S) SMB 有効化の誤パスワードを 400 と error:'invalid_credentials' にする。資格情報を確かめる呼び出しは skipAuthRedirect で外せるようにする。 **→ 2026-09-30**: そのとおり (`skipAuthRedirect` は SMB の有効化に付け、まだ 401 を返す古いバックエンドでも誤りの表示になる) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-293** (low・S) ShortcutProvider の dispatch の先頭で、`isImeComposing` なら return する。 **→ 2026-09-30**: そのとおり (`utils/ime.ts` の `isImeComposing` を新設。DOM と React の両方のイベントを受ける) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-282** (low・S) Enter で確定する入力 (アルバム名・人物名・グループ名と AI チャットの入力欄) に `isImeComposing` を入れる。アルバムの二重作成も止める。 **→ 2026-09-30**: そのとおり (グループ名の欄とフォルダを閉じる Escape も変換中は使わない。人物名の保存も、応答の前の 2 回目の Enter で 2 回送らない) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-262** (low・S) プレビューの中のポップオーバーを開いている間は ShortcutModalScope を描く。SelectMenu の Escape も同じ仕組みに揃える (調査の補足)。 **→ 2026-09-30**: そのとおり (動画の速度・音量のメニュー・プレビュー元のメニュー・SelectMenu の 3 つ。document の keydown と SelectMenu の onKeyDown の Escape は消した) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-261** (low・S) ComicViewer の window のリスナーをやめ、shortcuts の registry に登録する。 **→ 2026-09-30**: そのとおり (2 つ目の preview スコープで `preview.prev` / `preview.next` を引き受ける。サイドバーでは登録しない) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-41** (high・M) MoveToModal を、children API で開いたときに子を取る木に作り替える。GET /files (list_files) は他で使われていないので消す。 **→ 2026-09-30**: そのとおり (開いた階層だけを children API で最後のページまで読む。隠しフォルダは「隠しファイルを表示」に従う。`list_inodes` はストアのトレイトに残した) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-105** (medium・S) フォルダの行・タイルへのドロップは、内部のドラッグのときだけ止める。OS からのファイルは、そのフォルダへのアップロードにする (FileList と FileGrid を共通のフックにする)。 **→ 2026-09-30**: そのとおり (共通のフックは `utils/useFolderDropTargets.ts`。OS のファイルの読み取りは `utils/droppedFiles.ts` に切り出した) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-108** (medium・S) `<ShareSection key={selectedFile.id}>` にし、古い応答を捨てる。 **→ 2026-09-30**: そのとおり (作成・削除の後の取り直しが重なるときのために、最新の要求の応答だけを使う) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-146** (low・S) URL からの復元に世代を持たせる。 **→ 2026-09-30**: そのとおり (手でフォルダを移ったときも世代を進める) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-109** (medium・M) ズーム中のホイールとタッチを passive:false で addEventListener する (useGalleryZoom.ts と同じ形)。 **→ 2026-10-05**: そのとおり (wheel は capture、touchstart / touchmove と一緒に要素へ passive: false で付ける。効いていなかった長押しの touchstart の preventDefault は、タップの click を消すので外した) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-243** (medium・S) 静かな再読込では途中経過で setFiles せず、終わってから 1 回だけ置き換える。 **→ 2026-10-05**: そのとおり (途中で切れたときは届いた分を使わずに JSON の一覧を取り直し、それも失敗したら今の一覧を残す) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-145** (low・S) 空のパスワードは保存しない (写真アルバムの共有と揃える)。 **→ 2026-09-30**: Web の画面で、欄が空なら password を null で送る (placeholder の「空で無効化」のとおり)。ファイルの共有の API は空のパスワードを今もそのまま保存する (この段の Rust の範囲の外) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md)) サーバー側 (ファイルの共有の作成) も 2026-10-05 に空のパスワードを捨てるようにした ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md) の PA-327 の節)。
- [x] ✅ **PA-147** (low・S) ConfirmDialog に、onConfirm の Promise が解決するまでの busy の状態を足す。 **→ 2026-10-05**: そのとおり (待ちの間は取り消しと背景のクリックも効かない。削除の確認の 3 つの包みとも Promise を返せる) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-259** (low・S) slug を [A-Za-z0-9._-] に絞る。フロントの URL の組み立てを 1 つの builder にし、encodeURIComponent する。 **→ 2026-10-05**: そのとおり (サーバーは新しい slug を 1〜128 文字の `[A-Za-z0-9._-]` に絞る。フロントは `lib/api/paths.ts` の `publishedPagePath` / `publishedPageUrl` / `api.page` でエンコードし、公開の前に同じ検査をする) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-260** (low・S) コピーの 4 か所を copyTextToClipboard に置き換え、失敗したら失敗と出す。 **→ 2026-10-05**: そのとおり (5 か所に加えて、写真のアルバムの共有と Vensim の CSV のコピーも置き換え、`.clipboard` を ESLint で禁じた) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-289** (low・S) ショートカット一覧の ←/→ の誤った行を消す (根本は SHORTCUT_DEFINITIONS から生成する)。 **→ 2026-10-05**: 根本の方で直した: 設定画面のボタンは `?` と同じ、SHORTCUT_DEFINITIONS から作る一覧を開き、手書きの ShortcutsDialog を消した。漫画のページ送りの注記は ←/→ の行の文に足した ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-290** (low・S) ダッシュボードのタスク SSE を `useReconnectingEventSource` にする。 **→ 2026-10-05**: そのとおり (監査ログのビューアの再接続を `hooks/useReconnectingEventSource.ts` に切り出して両方で使う。待ちは倍々で最大 30 秒) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-291** (low・S) 外部サービスの設定は、入力中は trim せず、保存のときに 1 回だけ trim する。 **→ 2026-10-05**: そのとおり (`normalizeExternalServices` に `trim: false` を足して欄はそれで読み、保存のときに `externalServicesForSave` で 1 回だけ trim する) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-148** (low・S) 回転を始めた時点の向きを固定しておき、サーバーが反映したら手元の回転を足さない。 **→ 2026-10-05**: そのとおり (最初の回転の時点の向きを控え、情報欄は手元の回転をそれに足す。計算は `utils/photoOrientation.ts`) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-149** (low・S) 回転の isRotating のガードを rotateBy に移す。サーバー側も uuid ごとに直列にする。 **→ 2026-10-05**: そのとおり (`rotateBy` は進行中なら断って false を返し、ピンチは 0 度に戻る。サーバーは uuid ごとの順番を取ってから EXIF を読んで書く) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-150** (low・S) 2 本目の rich metadata の取得 effect を消す。 **→ 2026-10-05**: そのとおり ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-151** (low・S) どこにも繋がっていない rAF のループを消す。 **→ 2026-10-05**: そのとおり (書き込み先の ref もどこにも付いていなかったので一緒に消した) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))
- [x] ✅ **PA-327** (low・S) 共有の選択の削除を 1 件ずつ catch し、最後に 1 回だけ知らせる (PA-258 と同じ)。 **→ 2026-10-05**: そのとおり (選択の削除を 1 件ずつ catch し、全部を試してから一覧を読み直し、失敗があれば 1 回だけ知らせる) ([project-audit-frontend-common-2026-09-30.md](../../prs/project-audit-frontend-common-2026-09-30.md))

## 段 16. 写真 UI

**共通部品**: `usePagedPhotoQuery` (要求の世代・next_offset・has_more を持ち、0 件のページは上限付きで続けて取り、読み込み済みの件数ぶんを取り直せる)。IME を考慮したデバウンスのフック (段 15 の `isImeComposing` を使う)。

**順序**: フックを先に作り、PA-238・PA-240・PA-277・PA-281 → PA-278 → PA-239 → PA-241。

- [x] ✅ **PA-238** (medium・M) 人物・クラスタの詳細を `usePagedPhotoQuery` にし、無限スクロールを付ける。 **→ 2026-09-30**: そのとおり (共通部品の `usePagedPhotoQuery` をこのコミットで作った。キーは `person:<id>` / `cluster:<id>` で、キーが変わったらすぐに空にする) ([project-audit-photo-ui-2026-09-30.md](../../prs/project-audit-photo-ui-2026-09-30.md))
- [x] ✅ **PA-240** (medium・S) has_more の間は「写真がありません」を出さず、0 件のページでも続けて取る。センチネルは要求の回数で張り直す。 **→ 2026-09-30**: そのとおり (タイムラインと検索の一覧を `usePagedPhotoQuery` にした。隠れている間の SSE の再取得は、次に出たときの読み直しにした) ([project-audit-photo-ui-2026-09-30.md](../../prs/project-audit-photo-ui-2026-09-30.md))
- [x] ✅ **PA-277** (low・S) 人物・クラスタの写真の取得で、古い応答を捨てる (フックの世代)。 **→ 2026-09-30**: そのとおり (PA-238 と同じコミット。前のキーの要求は abort し、遅れて着いた応答は世代で捨てる) ([project-audit-photo-ui-2026-09-30.md](../../prs/project-audit-photo-ui-2026-09-30.md))
- [x] ✅ **PA-281** (low・S) アルバム詳細のページングをフックにする (削除した分のずれ・古い応答・重複)。 **→ 2026-09-30**: そのとおり (外した写真は `changed_count` の分だけ `shiftNextOffset` で次のページを前にずらす。アルバム自体は最初のページの meta で持つ) ([project-audit-photo-ui-2026-09-30.md](../../prs/project-audit-photo-ui-2026-09-30.md))
- [x] ✅ **PA-278** (low・S) handlePhotoEvents を useEffectEvent にし、EventSource の依存を apiBasePath と photoEventQuery だけにする。 **→ 2026-09-30**: そのとおり ([project-audit-photo-ui-2026-09-30.md](../../prs/project-audit-photo-ui-2026-09-30.md))
- [x] ✅ **PA-239** (medium・M) SSE での再取得は、読み込み済みの件数ぶんを取り直し、スクロールの位置を保つ。 **→ 2026-09-30**: そのとおり (`reload({ keepLoaded: true, silent: true })`。重複削除の後と人物の詳細の再取得も同じ) ([project-audit-photo-ui-2026-09-30.md](../../prs/project-audit-photo-ui-2026-09-30.md))
- [x] ✅ **PA-241** (medium・M) 検索欄をデバウンスし、変換中は反映しない。前の要求を AbortController で止める。 **→ 2026-09-30**: そのとおり (共通部品の `useImeAwareDebouncedInput` をこのコミットで作り、カメラ欄にも使った。取り消しは `usePagedPhotoQuery` の AbortController) ([project-audit-photo-ui-2026-09-30.md](../../prs/project-audit-photo-ui-2026-09-30.md))
- [x] ✅ **PA-279** (low・M) 人物エントリの履歴に、開く前のタブを持たせる。戻ったらそのタブに戻す。 **→ 2026-09-30**: そのとおり (人物のエントリの `returnTab`。プレビューの顔から開いたときの replaceState にも入れる) ([project-audit-photo-ui-2026-09-30.md](../../prs/project-audit-photo-ui-2026-09-30.md))
- [x] ✅ **PA-280** (low・S) 場所の選択が同じなら、取り直さない。 **→ 2026-09-30**: そのとおり (取得の effect を、サーバーに渡す絞り込みの JSON で張る) ([project-audit-photo-ui-2026-09-30.md](../../prs/project-audit-photo-ui-2026-09-30.md))
- [x] ✅ **PA-283** (low・S) 人物グループのフォルダを、履歴から開いた状態で描き直す。 **→ 2026-09-30**: そのとおり (フォルダの state を履歴の目印から始める。タブを押したときは目印を消し、PeopleWorkspace を作り直す) ([project-audit-photo-ui-2026-09-30.md](../../prs/project-audit-photo-ui-2026-09-30.md))
- [x] ✅ **PA-255** (low・S) 共有ギャラリーでは、人物グループの UI と再生成のボタンを出さない。 **→ 2026-09-30**: そのとおり (PeopleWorkspace の `groupsAvailable`。失敗した写真の再生成のボタンも出さない) ([project-audit-photo-ui-2026-09-30.md](../../prs/project-audit-photo-ui-2026-09-30.md))

## 段 17. ビューア

**共通部品** (Viewers/Common か utils に置く):

- `boundedCount(value, available, hardMax)` — ファイルに書かれた数を、実際の語数と上限の小さい方に切る。
- 目盛りと浮動小数のループ — `niceTicks` をインデックス方式にし、回数の上限と前進の確認を付ける。
- 展開の予算 — 訪問数の上限と祖先のスタック。GDS・DXF・3MF・Gerber の SR で使う。
- `arrayMax` / `arrayMin` — スプレッドで Math.max に渡さない。同じ型の HarPreview・VectorPlotPreview・FitsPreview・SequencePreview・MusicXmlPlaybackService も置き換える。
- `fetchHead(url, maxBytes)` と、Range で読む AsyncBuffer (lib/rangeBuffer.ts)。
- `disposeThreeScene(scene, renderer, controls)` — テクスチャ・geometry・material の解放と forceContextLoss まで。ThreeD・Vox・VectorPlot・GCode・MMD・Cad を置き換える。
- `useOwnedAudioContext` — AudioContext を作って close し、init を取り消せる。
- 外部のパーサに渡す前の事前検証 — 3DS のチャンクの木、Gerber の %SR の積。

**順序**: high の 5 件 (PA-192・PA-191・PA-188・PA-189・PA-221) を先に。PA-236 は展開の予算と同時か後 (visited を祖先のスタックに変えるだけだと、2 分岐 × 30 段で 2^30 回の展開の穴が開く)。PA-274 で `disposeThreeScene` を作ってから PA-232・PA-272。PA-267 は PA-221 とテスト用のファイルを共有する。

high:

- [x] ✅ **PA-192** (high・S) project() で緯度を ±85.05112878 に丸める。タイルのループに、有限かの確認と枚数の上限を入れる。 **→ 2026-09-30**: そのとおり。投影とタイルの一覧を geomap/mercator.ts に出し、タイルはインデックスで数えて行を世界の内側に切り、枚数は 2048 で打ち切る ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-191** (high・M) G-code のレイヤーを「押出しを伴う移動で Z が変わったとき」に切る (;LAYER: のコメントがあれば優先)。描画は 1 本の BufferGeometry と setDrawRange にする。 **→ 2026-09-30**: そのとおり。コメントは `;LAYER:`・`;LAYER_CHANGE`・`; CHANGE_LAYER`・Simplify3D の `; layer n,` を見る。パーサは gcode/parseGCode.ts に出し、頂点は 2 本の Float32Array に積む ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-188** (high・S) Parquet は、Range で読む AsyncBuffer を hyparquet に渡す。 **→ 2026-09-30**: そのとおり。AsyncBuffer は lib/rangeBuffer.ts の `openRangeBuffer` (共通部品、`fetchHead` と同じファイル) を hyparquet の `cachedAsyncBuffer` で包んで渡す。バックエンドは本文の Range に対応済みで変更なし ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-189** (high・M) HTML の埋め込みはプレビュー / 分割のときだけ走らせ、取得の前に予算を判定する。前の取得を止め、結果を URL でキャッシュする (段 4 の PA-38 と同じ PR)。 **→ 2026-09-29**: PA-38 と同じ PR。プレート / 分割のときだけ走らせ、`fetchAsset` に残りの予算を渡して `Content-Length` (無ければ読みながら) で超えたら本体を読まない。前の回は AbortController で止め、取得した資産は開いている間 URL でキャッシュする ([project-audit-untrusted-content-2026-09-29.md](../../prs/project-audit-untrusted-content-2026-09-29.md))
- [x] ✅ **PA-221** (high・M) PSD のクリッピングを直下の非クリッピングに付け、ベースとクリッピング群を別のキャンバスで合成してから重ねる。 **→ 2026-09-30**: そのとおり。木の組み立てと合成を Image/psdComposite.ts に出した。ベースの不透明度はグループ全体に掛け、下にベースの無いクリッピングは普通のレイヤーとして出す。描画モードは前と同じく扱わない ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-267** (low・S) XCF で、UI から表示にしたレイヤーも描く。 **→ 2026-09-30**: そのとおり。xcfreader は番号で絞った後もファイルの VISIBLE を見るので、Image/xcfRender.ts が呼び出しの間だけ isVisible を被せる。テストは PA-221 と同じ layeredImages.test.ts ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))

件数・ループの上限:

- [x] ✅ **PA-187** (medium・S) PDB の CONECT を、表示するモデルの分だけ解決する (SDF と同じ load 方式)。CONECT の行をモデルごとに振り分ける (二重に数えるのも直る)。 **→ 2026-09-30**: そのとおり。モデルの中 (MODEL〜ENDMDL) の CONECT はそのモデルに、外のものは全モデルに当てる ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-205** (medium・S) FITS の strideFor を閉じた式にし、軸の大きさを上限で弾く。 **→ 2026-09-30**: 閉じた式の代わりに二分探索 (50 回ほど、結果は前と同じ) にした。細い画像では平方根の見積もりが外れるため。軸の上限は 2^31 − 1 で、超える HDU はヘッダーだけにする ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-206** (medium・S) Touchstone の niceTicks を共通の目盛りにする。 **→ 2026-09-30**: そのとおり。共通の目盛りは Viewers/Common/ticks.ts (`tickValues`・`niceStep`・`niceTicks`) で、この項目で作った ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-229** (medium・S) Vensim の niceTicks を共通の目盛りにする。 **→ 2026-09-30**: そのとおり。丸めは前と同じ (最も近い 1-2-5) で、vensimDraw の niceTicks は共通の niceTicks の薄い包みにした ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-235** (medium・S) VCD の 3 つのループを回数のループにする。 **→ 2026-09-30**: そのとおり。3 つとも共通の tickValues で回し、主目盛りの一覧はグリッドとルーラーで共有する ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-207** (medium・S) Touchstone の [Number of Ports] を 64 で弾き、Grow の初期容量を抑える。 **→ 2026-09-30**: そのとおり。64 を超える [Number of Ports] は `TOO_MANY_PORTS` で断り、画面に上限を出す (i18n の `preview.touchstone.tooManyPorts`)。Grow はファイルにある値の数から見積もった点数で確保する ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-208** (medium・S) 分子の結合推定に比較回数の予算を入れる。 **→ 2026-09-30**: そのとおり。予算は 100 万 + 1 原子あたり平均 1000 回 (`LIMITS.bondChecksPerAtom`) で、使い切ったら capped (画面の既存の注記) ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-209** (medium・S) CIF の対称操作を 192 で打ち切り、重複の判定を丸めた座標のキーにする。 **→ 2026-09-30**: そのとおり。丸めた座標のキーは、どの方向にも 0.5 Å 以上の幅の格子 (`cellGrid`) の升で、同じか隣の升だけを前と同じ距離で比べる (結果は前の総当たりと同じ) ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-210** (medium・S) FASTQ の品質タブを arrayMax にする。 **→ 2026-09-30**: そのとおり。arrayMax / arrayMin は utils/arrayExtent.ts (services からも使うため)。同じ型の HarPreview・FitsPreview・MusicXmlPlaybackService も置き換えた。VectorPlotPreview は PA-274 の作業が済んでから置き換えた (ebf4fe9) ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-213** (medium・S) MIDI の曲の長さを arrayMax にする (またはループの中で数える)。 **→ 2026-10-05**: そのとおり (arrayMax)。15 万ノートの MIDI で曲の長さが出ることを実画面で確かめた ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-211** (medium・M) pcap・FASTQ・NIfTI・EDF・Touchstone・分子を fetchHead にする。NIfTI の gzip はストリームで展開し、上限で止める。 **→ 2026-10-05**: そのとおり。pcap・EDF・配列は先頭 256 MB、Touchstone と分子は前からの上限で fetchHead。NIfTI はストリームで読み、ヘッダーが言う大きさで止める (nifti/fetchNifti.ts)。先頭だけを読んだときは「先頭だけを読んだ」と表示する (i18n のキー 2 つは別の作業のコミット dbc72ec に先に入った) ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-214** (medium・S) VocaloidPreview を useOwnedAudioContext にし、合成のキューを世代で止める。 **→ 2026-10-05**: そのとおり。世代は数ではなく、ファイルごとの印のオブジェクト (`synthRunRef`) にした (クリーンアップで ref を読むと hooks の lint が止めるため)。WorldSynth などはマウントごとに作り直す ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-215** (medium・S) 歌声合成のノートの長さに上限を入れる。 **→ 2026-10-05**: そのとおり。上限は 10 秒 (`MAX_NOTE_MS`、1 秒あたり約 3.3 MB)。それより長いノートは 10 秒歌って休む ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-216** (medium・S) MusicXML の duration と deltaTime を VLQ の上限で切る。notes.push(...) のスプレッドもループにする。 **→ 2026-10-05**: そのとおり。上限は 0x0FFFFFFF (4 バイトの VLQ の最大) ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-218** (medium・S) バイナリ plist のオフセットの表と参照の大きさをファイルと照合し、循環と生成するノード数に上限を入れる。 **→ 2026-09-30**: そのとおり。解析を binaryPlist.ts に出し、trailer の大きさ・表の位置・トップの番号を照らして外れたら断る。コンテナの長さは boundedCount で表の手前までに切り、参照は ExpansionBudget (20 万ノード・深さ 64) の祖先のスタックで展開して、循環は (cycle)、使い切ったら (truncated) を置く ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-219** (medium・S) Netpbm と XBM の描画を、canvas がマウントされてからの effect に移す。 **→ 2026-09-30**: そのとおり。解析した画像を state に置き、描画と初期のズーム合わせを canvas がマウントされた後の effect でする。取得には cancelled を付けた ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-220** (medium・S) XPM の色数と高さを行数で頭打ちにする。 **→ 2026-09-30**: そのとおり。解析を xpmParse.ts に出し、色数・高さ・幅 (いちばん長い行 ÷ cpp) を boundedCount で実在する文字列の数に切る。cpp は 1〜16、幅か高さが 0 なら断る ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-223** (medium・S) KiCad 旧形式の P / B の点数を boundedCount にする。 **→ 2026-09-30**: そのとおり。P / B の点数を行にある座標の組と 10 万に boundedCount で切る ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-224** (medium・S) KiCad シンボルのユニット数を、実在するユニットと上限 256 に合わせる。 **→ 2026-09-30**: そのとおり。書かれた数・図形とピンが属する最大のユニット・256 の小さい方にする (旧形式と S 式の両方) ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-226** (medium・S) xschem の P 行の頂点数を boundedCount にする。 **→ 2026-09-30**: そのとおり。P の頂点数を行にある座標の組 (末尾の {…} を除く) と 10 万に boundedCount で切る ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-225** (medium・S) GDS の平坦化に展開の予算を入れる。図形を持たないセルへの参照は先に飛ばす。 **→ 2026-09-30**: そのとおり。ExpansionBudget (500 万・深さ 25) で回し、見た要素を 1 つずつ数える。図形を持たないセルはメモ付きで判定して展開の前に飛ばす。打ち切ったらレイアウトに preview.ic.clipped を出す ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-230** (medium・S) DXF の INSERT に、深さ・展開数・祖先のスタックを入れる。 **→ 2026-09-30**: そのとおり。走査を walkDxfEntities (dxfWalk.ts) に出し、INSERT を ExpansionBudget (展開したエンティティ 50 万・深さ 32) で展開する。最上位のエンティティは数えない。切れたら左上に preview.dxf.blocksLimited を出す ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-236** (medium・S) 3MF の visited を祖先のスタックにし、展開の予算と objectid ごとのメモ化を入れる。 **→ 2026-09-30**: そのとおり。組立を assemble3mf (threeMfAssembly.ts) に出し、オブジェクトは ExpansionBudget (5 万ノード・深さ 32) の祖先のスタックで 1 回だけ組んでメモする。最初の使用はその木、2 回目からは clone (geometry と material は共有) で大きさの分を予算から引く。切れたら preview.specialized.assemblyLimited を出す ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-227** (medium・S) Gerber の %SR の積を渡す前に数え、上限を超えるレイヤーは除いて警告する。 **→ 2026-09-30**: そのとおり。stepRepeatFits (gerberStack.ts) がレイヤーごとに x × y の合計を ExpansionBudget (2 万) で数え、超えるレイヤーは pcbStackup に渡さず、サイドパネルに名前を出す (全部なら同じ文言のエラー) ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-237** (medium・S) 3DS のチャンクの木を、TDSLoader に渡す前に検証する。 **→ 2026-09-30**: そのとおり。checkTdsChunkTree (tdsChunkTree.ts) が TDSLoader の回すチャンクだけを同じ順にたどり、大きさ 6 未満を断る。.3ds は自分で取得して確かめてから loader.parse に渡す ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-228** (medium・S) Vensim の runSim に経過時間の見張りを入れる。 **→ 2026-09-30**: そのとおり。16 ステップごとに時計を読み、2 秒 (SIM_TIME_BUDGET_MS) を過ぎたらそこまでの結果を残して止め、止まった時刻をエラーに出す ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))

資源とその他:

- [x] ✅ **PA-274** (low・M) `disposeThreeScene` を作り、ThreeDPreview・Vox・VectorPlot を置き換える。 **→ 2026-09-30**: そのとおり。Common/disposeThreeScene.ts に disposeThreeScene と disposeObject3D (テクスチャ・skeleton・インスタンスのバッファまで) を作り、ThreeDPreview・Vox・VectorPlot に加えて GCodeViewer も置き換えた。OrbitControls は import が返ったときに閉じていたら作らない ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-232** (medium・S) MMD の resize のリスナーを外し、音声を止め、disposeThreeScene を使う。 **→ 2026-10-05**: そのとおり。リスナーを外す関数を setup の外に置いて後始末で呼び、音声は stop してノードを切り離し、シーンは disposeThreeScene で解放する。閉じた後に読み終わった音声は再生しない。Ammo の物理のワールドは解放していない ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-272** (low・S) CadPreview の rAF を止め、disposeThreeScene を使う (StepPreview に任せることも考える)。 **→ 2026-10-05**: そのとおり。フレームの id を持って後始末で cancelAnimationFrame し、シーンとコンテキストは disposeThreeScene で返す。StepPreview に任せるのは、CadPreview がエディタの文字列から描く作りなので見送った ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-233** (medium・S) OBJ は、取得済みの本文を loader.parse に渡す。 **→ 2026-10-05**: そのとおり。読んだ文字列から mtllib を探して MTL を読んだ後、同じ文字列を loader.parse に渡す。取得の失敗は取り直さずにエラーの表示にする ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-176** (medium・S) /libs/tsx-preview/* にだけ Access-Control-Allow-Origin: * を付ける (Caddy と vite に 1 行ずつ)。 **→ 2026-09-30**: そのとおり。Caddy の行は次のセットアップから、dev は Vite が付けるので今もう効いている ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-247** (medium・S) TSX の sucrase に imports の変換を足し、require の shim を置く (PA-176 と両方を直さないと動かない)。 **→ 2026-09-30**: そのとおり。変換と require の shim は tsxPreviewModule.ts に置き、require は import map にある 3 つだけを渡す (ほかを import したファイルには使える名前を挙げたエラー)。ヘッドレス Chrome で PA-176 と両方が要ることを確かめた ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-264** (low・S) pcapng のブロックの最小長を確かめ、例外ならそこまでで打ち切る。 **→ 2026-09-30**: そのとおり (固定の欄を読むブロックごとの最小の長さの表。短いブロックが途中にあっても、次のブロックを欄として読まない) ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-265** (low・S) 音声の可視化と歌声のピアノロールは、再生中と変化の直後だけ描く。 **→ 2026-09-30**: そのとおり (音声の可視化は、止めた後もメーターが下限に落ちるまでは描く。ピアノロールは state・スクロール・大きさの変化で 1 フレームにまとめて描く。実機のモジュールを CDP で数えて、止まっている間は 0 回) ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-266** (low・S) WorldSynth の読み込みを 1 本の Promise にし、ポーリングをやめる。失敗を表示する。 **→ 2026-09-30**: そのとおり (world.js はページで 1 本の Promise。失敗は残ったタグを消して忘れ、次のプレビューが読み直す。ファイルの失敗はエラーの画面、合成エンジンの失敗は音符を出したまま再生を止めてバーに出す) ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-268** (low・S) LaTeX の数式の区間を退避してから \\ を置き換える。 **→ 2026-09-30**: そのとおり (変換を latexToHtml.ts に移して vitest を足した。数式の中の本文向けの置き換えも止まった。auto-render の区切りを退避と同じ表にし、星付きの環境も組むようにした) ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-269** (low・S) CSV と推定するのは plaintext のときだけ、しかも複数行で列の数が揃うときだけにする。 **→ 2026-09-30**: そのとおり (ほかのプレビューが名乗らない plaintext だけ。判定の looksLikeCsv は先頭 64 KiB・50 レコードまでを見て、引用符の中のカンマと改行はフィールドの中に数える。表のための分割はプレビューが出ている間だけにした) ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-270** (low・S) .meta は中身で振り分け、Unity の YAML はテキストに回す (Registry のテストを 1 件足す)。 **→ 2026-09-30**: そのとおり (.meta だけのエントリを Netron の前に置き、acceptsText で %YAML / fileFormatVersion: を断る。オーバーレイはモデルのファイルの本文を読まないので、acceptsText を持つビューアのときだけ先頭を読むようにした。Registry のテストは 3 件) ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-271** (low・M) 64bit PE の逆アセンブルで、上位 32bit を分けておき、表示と分岐先に足す。 **→ 2026-09-30**: そのとおり (アドレスは bigint。下位 32bit だけを Capstone に渡し、上位を表示と直接の分岐の飛び先に足す。4 GiB の境目をまたぐ塊では上位に 1 を足す。PE の解析とループを peDisasm.ts に移し、本物の capstone で vitest を足した) ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-273** (low・S) xschem の参照シンボルを元のパスで解決する。 **→ 2026-09-30**: そのとおり (ライブラリの鍵も basename から参照のパスにした。別のフォルダの同名のシンボルが互いの代わりにならない。書かれたパスで見つからなければ、同じフォルダの basename を試す) ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-275** (low・S) UI ツリーの子に depth+1 を渡す。 **→ 2026-09-30**: そのとおり (いつも 0 だった marginLeft: depth * 16 は、CSS の字下げと二重にならないように消した) ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-276** (low・S) Gaussian cube の作り物の表示を消す (本対応はスライスの表示)。 **→ 2026-09-30**: そのとおり (ヘッダーから分かること (タイトル・コメント・格子・原子の数) だけを出す。解析を cubeHeader.ts に分けて整数と 0 でない軸を確かめ、3D LUT は解析の失敗にした。スライスの表示は残り) ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-292** (low・S) MIDI のポリフォニー分割で元の EOT を外し、メタイベントでランニングステータスを更新しない。 **→ 2026-09-30**: そのとおり (EOT は書き出しで並べ替えから外し、最後に 1 つ、元の EOT の時刻で書く。sysex もランニングステータスを更新しない) ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-319** (medium・S) プレビューの動画のページへの振り分けを、登録表がその拡張子を持たないときだけにする (`ts` は本文で MPEG-TS かを見る)。 **→ 2026-10-05**: そのとおり。「専用のビューアが無い」は、一致したのが汎用の `video-native` か何も無いとき。`.ts` は先頭 612 バイトで 188 / 192 / 204 バイトおきの 0x47 を見る (utils/mpegTsSniff.ts) ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-320** (low・S) 「Web に公開」を .tsx に出さない (公開ページが描けるものだけ)。 **→ 2026-10-05**: そのとおり。`isWebPublishable` は html・htm とフォルダだけ ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-322** (low・S) フォントのプレビューの 36px / 48px の行をその大きさで描く。 **→ 2026-10-05**: そのとおり。行は大きさの一覧から作り、ラベルと描く大きさを同じ値にした (寸法の段の検査には `off-scale:` の理由を付けた) ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-325** (low・S) Vensim の式の解析と変換で、平らな和・積を繰り返しで扱い、深い入れ子だけに再帰を使う。 **→ 2026-10-05**: そのとおり。構文解析はもともとループで、あふれていたのは写し (JSON の往復)・lower・walk・comp だった。和・積・AND・OR の連なりはループで変換・評価し、括弧の深い入れ子だけが再帰 ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))
- [x] ✅ **PA-326** (low・M) 大きな MIDI の note-on / note-off の突き合わせを線形にする (ライブラリの前に自前で解析するか、ライブラリに修正を当てる)。 **→ 2026-10-05**: ライブラリの前に自前で解析する方 (parseMidiLinear.ts)。ライブラリの Header・Track をそのまま使い、音の対だけを音高ごとの列で作る。ライブラリと同じ結果になることを比較のテストで見る。15 万音で 15.7 秒 → 0.21 秒 ([project-audit-viewers-2026-09-30.md](../../prs/project-audit-viewers-2026-09-30.md))

## 段 18. 構築スクリプトと公開面

**共通部品**:

- 設定表の列の誤りを直してから、docs/settings-reference.toml を作り直す (`./async-setup.sh settings --toml`)。再発を防ぐため、Rust / Python の env 名と文書に出てくる env 名を、設定表の書き込み先と突き合わせる検査スクリプトを CI に置く (PA-248・PA-295・PA-299 の型を止める)。
- 秘密の扱いを 1 つにする: ノードの役割を見て生成し、ホストのサイドカーに加えてコンテナ側にも 0600 で保存し、ホストに無ければ読み戻す。
- Caddy のバックエンド行きの経路を 1 つの配列からループで作り、vite.config.ts の表と突き合わせる。

**順序**: PA-168 は PA-178 より先か同じ PR (ユニットの ExecStart のパスが変わる)。PA-162 と PA-294 は同じコミット。PA-164 を直しても Caddy からバックエンドへのピアは loopback のままなので、Collabora の遮断 (PA-156) は別に要る。

- [x] ✅ **PA-154** (high・M) ImageMagick の policy.xml を硬くする (コーダは既定で none にし、使う形式だけを許す。TEXT / MSL / MVG / EPHEMERAL / URL / @* は none。資源の上限も付ける)。呼び出し側はコーダを明示する (heic: / svg:)。 (2026-10-05: policy.xml は済み。コーダは既定で none、呼び手が読む形式と PNG / WebP だけを許し、TEXT・MSL・MVG・SVG・EPHEMERAL・URL 系は none。SVG は内部で MVG を通るので描けなくなる。残りは Rust の呼び手で形式を明示すること (heic: / psd: / eps: …) と、SVG のサムネイル・プレビューを ImageMagick 以外の描き手に移すこと ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))) **→ 2026-10-05**: 呼び手の側も済み (common/imagemagick.rs が拡張子から形式を決めて入力に明示し、表とポリシーの突き合わせをテストが見る。SVG は rsvg-convert が標準入力から描き、librsvg2-bin をセットアップに足した) ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))
- [x] ✅ **PA-156** (high・M) Collabora の domain を WOPI のホストだけに絞る。Caddy で /cool/convert-to・extract・adminws・/browser/dist/admin を 403 にし、残る /browser・/cool は forward_auth でアプリのセッションを要求する。 **→ 2026-09-30**: domain をやめ aliasgroup1 に FS_WOPI_CALLBACK_URL の origin だけを書く (今の coolwsd は domain を読まず、最初に来たホストを信頼していた)。convert-to・extract・transform-document-structure・render-search-result・adminws・getMetrics・/browser/dist/admin を Caddy で 403。forward_auth はしない: 共有の閲覧者もログインせずに Collabora で Office を開く (PA-81) ので、WOPI のホストを絞ってトークンの検証に任せた ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))
- [x] ✅ **PA-297** (low・S) QDRANT_API_KEY を秘密として生成し、compose の qdrant に渡す (PA-156 の内部への到達の対策にもなる)。 **→ 2026-09-30**: そのとおり。キーは段 18 の秘密の手順 (resolve_setup_secrets) で作り、コンテナにも写しを置く。サービス監視の /healthz はキー無しで通ることを確かめた ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))
- [x] ✅ **PA-164** (medium・M) LXD proxy に proxy_protocol=true を、Caddy に listener_wrappers { proxy_protocol } を足し、実際のクライアント IP を受ける。internal_caller_check の前提を見直す。 **→ 2026-10-05**: そのとおり。ただし Ubuntu 26.04 の caddy (2.6.2) には proxy_protocol の listener wrapper が無いので、Caddy の apt リポジトリ (鍵は主鍵の指紋で確かめる) から入れる。wrapper は 127.0.0.1 からだけヘッダを受け (任意)、LXD のデバイスに proxy_protocol を付けるのはコンテナの Caddyfile が読めるようになってから (SMB は付けない)。internal_caller_check は見直して変更無し ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))
- [x] ✅ **PA-163** (medium・S) Caddy に /api/google-drive* を足す (経路の配列化で)。 **→ 2026-09-30**: そのとおり。経路の表 (CADDY_PROXY_ROUTES) と vite.config.ts の server.proxy は scripts/check-proxy-routes.sh が CI で突き合わせる ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))
- [x] ✅ **PA-168** (medium・M) ビルドの成果物と状態 (cargo の target・venv・dist) を /opt/rag-system の外に出し、展開はステージングにしてから入れ替える。 **→ 2026-10-05**: そのとおり。置き場所は /var/lib/rag-system の backend-target・ai-worker-venv・ai-worker-runtime・frontend (bundle と site、Caddy の root は frontend/current を 1 回の rename で付け替える)。バックエンドの /share が読む木の dist は current へのリンク。展開は /opt/rag-system.unpack から入れ替え、native-stack は manifest が同じなら今の木から移す。/opt/rag-system がマウントポイントなら止める ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))
- [x] ✅ **PA-178** (low・M) AI サービスの 3 種・whisper・埋め込みサーバー・index worker を、専用のユーザーで動かす (User= と StateDirectory)。 **→ 2026-10-05**: StateDirectory= ではなく、HOME (/var/lib/rag-ai) を持つシステム利用者 rag-ai にした (6 つのユニットが同じモデルのキャッシュと作業ディレクトリを使うため)。root のモデルのキャッシュは 1 回だけ移し、tmp/index・tmp/whisper・logs/native と /run/rag-system/native-backends を rag-ai のものにする。GPU デバイスは mode=0666 で足す (LXD の既定では /dev/dri が root 専用)。rag-backend は root のまま ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))
- [x] ✅ **PA-165** (medium・S) env ファイルの書き出しを、systemd と bash のどちらでも同じ意味になる quote の関数に通す。 **→ 2026-09-30**: そのとおり。env_quote は二重引用符と 4 つのエスケープ (`\\`・`\"`・`\$`・`` \` ``) だけを使う (systemd と bash がどちらもこれだけを読む)。bash だけが読むファイルは今のまま ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))
- [x] ✅ **PA-162** (medium・S) AI ノードでは FS_INTERNAL_API_TOKEN を生成も保存もしない。既に書かれたものは警告して空にする。 **→ 2026-09-30**: そのとおり。AI ノードは FS_AI_INTERNAL_API_TOKEN 以外の秘密を作らず、FS_INTERNAL_API_TOKEN に限らず写してきた秘密 (FS_COOKIE_KEY など) も空にして警告する。止めるのはトークンが設定にもコンテナの写しにも無いときだけ ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))
- [x] ✅ **PA-294** (low・S) rag-deploy.toml.example の AI ノードの手順を FS_AI_INTERNAL_API_TOKEN に直す。 **→ 2026-09-30**: そのとおり。ほかの秘密は写さないことも書いた。setup.md の「置くと止まる」も直した ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))
- [x] ✅ **PA-166** (high・M) 生成した秘密をコンテナ側にも保存し、読み戻せるようにする。完了メッセージを「秘密のファイルは保管が必要」に直す。.env から .toml に切り替えても秘密を引き継ぐ。 **→ 2026-09-30**: そのとおり。写しは $RAG_CONTAINER_DATA_DIR/system/setup-secrets.env (0600、値は base64。ホスト側は source せずに読む)。.env→.toml は同じ名前の .env から引き継ぐ。設定ファイル本体に書いた秘密はサイドカーに写さないようにした ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))
- [x] ✅ **PA-167** (medium・S) 既存のデータのマウントを外したり差し替えたりするのは、明示のフラグがあるときだけにする。rag-deploy.toml と .env が両方あれば止める。 **→ 2026-10-05**: フラグは設定表の ALLOW_DATA_MOUNT_CHANGE (h、既定 false)。止めるときは今のマウント元と書くべき RAG_DATA_DIR を示す。X.toml と X.env が両方あれば、.env の自動生成の秘密をサイドカーへ移してから止める (PA-166 の .env からの引き継ぎはここに移した) ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))
- [x] ✅ **PA-179** (low・S) tar の除外に rag-*.toml と *.secrets.env を足し、compose と settings.yml を 0600 にする。git で管理されている SearXNG の secret_key を外し、作り直す。 (2026-10-05: アーカイブの除外・compose と settings.yml の 0600・SearXNG の設定を木の外 (/etc/rag-system/searxng) へ、は済み。残りはコミットされた deploy/support-services/searxng/core-config/settings.yml を git rm --cached で外すことだけ ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))) **→ 2026-10-05**: 残りも済み (生成された settings.yml を git rm --cached で外した。ファイルは dev の SearXNG が読むので残す。コミットされた鍵は dev の SEARXNG_SECRET と別の値で、次のセットアップから使われない) ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))
- [x] ✅ **PA-180** (low・S) native-stack-dist.sh の fetch は一時ディレクトリに展開してから差し替え、完了のマーカーでスキップを判定する。 **→ 2026-09-30**: そのとおり。印は native-stack/.dist-complete/<木> (中身はタグ)。印の無い既存の木 (印より前の版で取ったもの・pack する側の手元の木) は前と同じく使い、fetch --force を案内する (今の版は途中で止まっても木を残さない) ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))
- [x] ✅ **PA-181** (low・S) realesrgan の zip の sha256 を固定値で検証する。 **→ 2026-09-30**: そのとおり。固定値は v0.2.5.0 の ubuntu の zip。中のバイナリが dev に以前から入っているものと同じことも確かめた ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))
- [x] ✅ **PA-296** (low・S) 設定ファイルの無い新しいクローンでは、TOML のテンプレートのコピーに進む (--dev も)。 **→ 2026-09-30**: そのとおり。既定を TOML にし、.env はそれしか無いときだけ選ぶ。dev の rag-dev.toml は rag-deploy.toml (無ければテンプレート) に dev 用の値を set_toml_keys.py で書いて作る ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))
- [x] ✅ **PA-248** (medium・S) INTERNAL_BACKEND_API_URL の既定を FS_API_PORT から組み立て、書き込み先に b を足す。Rust と ai-worker の既定も同じにする。 **→ 2026-09-30**: そのとおり。INTERNAL_BACKEND_API_URL は cba で既定は http://127.0.0.1:${FS_API_PORT}/api/v1/internal。索引ワーカーの既定 (default_internal_api_url) と ai-worker の既定も FS_API_PORT から作る。FS_API_PORT は cba ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))
- [x] ✅ **PA-295** (low・S) 5 つの設定の書き込み先を直し、上の検査スクリプトを置く。 **→ 2026-09-30**: そのとおり。4 件は ca → cb、LLAMA_CPP_LIBRARY_PATH は c → cb。検査は scripts/check-settings-registry.sh に (e) 読む側の env ファイルに書かれるか・(f) 文書の設定名 を足した (CI の registry ジョブで落ちる)。(e) で同じ型の APP_PUBLIC_URL も見つけて cb にした ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))
- [x] ✅ **PA-302** (low・S) FS_OIDC_ADMIN_ROLES の既定を $OIDC_ADMIN_GROUP にする。 **→ 2026-09-30**: そのとおり。説明に「別名にするなら両方を書く」を足した ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))
- [x] ✅ **PA-314** (medium・S) `install_rust` は、cargo があっても rustup で入れた toolchain なら `rustup update stable` する。Cargo.toml に `rust-version` を書き、足りない toolchain では最初に分かる形で止める (clippy もこの値より新しい API を提案しなくなる)。 **→ 2026-10-05**: そのとおり。rust-version は 1.93 (ロックした依存の最大、sevenz-rust2 0.22.2)。1.93 で check --lib --bins が通り、1.92 は cargo が最初に fs@0.1.0 の名前で止めることを確かめた。install_rust は更新の後に rustc を rust-version と比べ、足りなければビルドの前に止める ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))
- [x] ✅ **PA-324** (low・S) `AI_WORKER_MODEL_IDLE_TIMEOUT` をバックエンドが ai-worker に送る設定に入れる (設定表に 1 行)。使われない `DEFAULT_AI_GPU_CONCURRENCY` を消す。 **→ 2026-10-05**: 設定表に 1 行 (ca、既定 120) 足し、ai-worker は既定値の表 (DEFAULT_REMOTE_CONFIG) に env の値を入れる。バックエンドの worker-config には足していない (このキーを送らないので、env の値がそのまま使われる)。DEFAULT_AI_GPU_CONCURRENCY は消した ([project-audit-setup-2026-09-30.md](../../prs/project-audit-setup-2026-09-30.md))

## 段 19. モバイルアプリ

根は 3 つ (同期の記録・セッションの Cookie・一時ファイル)。同期の記録の形式が変わるので、PA-157・PA-173・PA-174 は 1 つの変更で直す。

- [x] ✅ **PA-157** (high・M) 同期済みの記録を「サーバーの識別子・inode・size・日時」を持つ検証済みの記録に変え、同期の skip と自動削除の候補の両方がこれを使うようにする。409 のときは既存のファイルと大きさを比べ、違えば改名して送る。記録の保存は一時ファイルと rename で行う。 **→ 2026-09-30**: そのとおり。409 を待たず、月のフォルダの一覧 (1 回の実行で 1 回) で先に同じ名前を探し、同じ大きさなら送らずに記録、違えば `名前 (n).拡張子` で送る (409 は一覧を読み直して選び直す)。記録は version 2 にし、前の形式は読まずに捨てる (次の同期で全部をサーバーと照らし直す)。自動削除は、削除の直前にサーバーの inode が記録の大きさのファイルであることも確かめる ([project-audit-mobile-2026-09-30.md](../../prs/project-audit-mobile-2026-09-30.md))
- [x] ✅ **PA-173** (medium・M) 同期先と記録をサーバーの識別子に紐づけ、接続先が変わったら同期先を未設定に戻す。 **→ 2026-09-30**: そのとおり。サーバーに id が無いので、識別子は uid と VFS のルートの作成日時 (DB と一緒に 1 回だけ決まる。アドレスを変えても同じサーバーなら同じ) にした。起動・接続・ログインのたびと、同期の最初 (バックグラウンドも) に照らす。どのサーバーで選んだか記録の無い前の設定の同期先も未設定に戻す ([project-audit-mobile-2026-09-30.md](../../prs/project-audit-mobile-2026-09-30.md))
- [x] ✅ **PA-174** (medium・M) 記録を (assetId, size, 作成日時) で照合する。sync_state.json をバックアップの対象から外す。 **→ 2026-09-30**: 照合はそのとおり (大きさは `AssetEntity.fileSize` で、作成日時まで合う記録のあるものにだけ聞く)。Android はアプリのデータを自動バックアップと端末間の移行から全部外した (`allowBackup="false"` と `dataExtractionRules`、setup.sh が書く)。iOS の iCloud バックアップからは外していない (ネイティブのコードが要る)。戻った記録は照合と削除の前のサーバーの確認で別の写真に当たらない ([project-audit-mobile-2026-09-30.md](../../prs/project-audit-mobile-2026-09-30.md))
- [x] ✅ **PA-158** (high・S) ApiClient のインターセプタは、送り先の origin がサーバーと同じときだけ Cookie を付ける。WebView のダウンロードは origin を比べ、外部のものは外部のブラウザに渡す。 **→ 2026-09-30**: そのとおり。外部の http(s) のダウンロードはシステムのブラウザで開き、ApiClient の `downloadToDirectory` もサーバーの外の URL を断る。宛先を見ずに Cookie を渡す `imageHeaders` (使われていなかった) は消した ([project-audit-mobile-2026-09-30.md](../../prs/project-audit-mobile-2026-09-30.md))
- [x] ✅ **PA-171** (medium・S) WebView に入れる Cookie に HttpOnly・Secure・SameSite=Lax を付ける。 **→ 2026-09-30**: そのとおり。Secure はサーバーが https のときだけ (http のサーバーに付けると WebView が送らない) ([project-audit-mobile-2026-09-30.md](../../prs/project-audit-mobile-2026-09-30.md))
- [x] ✅ **PA-183** (low・S) セッションを flutter_secure_storage に移し、Android の自動バックアップから外す (setup.sh のマニフェストの生成も)。 **→ 2026-09-30**: そのとおり (flutter_secure_storage 10.3.4。iOS は Keychain の first_unlock_this_device で、ロック中のバックグラウンド同期でも読め、ほかの端末へは移らない)。前の版が SharedPreferences に残したものは最初に読んだときに移して消す。Android のバックアップからは PA-174 でアプリのデータを全部外した (setup.sh のマニフェストの生成もそこで入れた) ([project-audit-mobile-2026-09-30.md](../../prs/project-audit-mobile-2026-09-30.md))
- [x] ✅ **PA-172** (medium・S) iOS では、originFile で得たコピーを使い終わったら消す。自動削除のサイズの計り方も別の方法に替える。 **→ 2026-09-30**: そのとおり。空き容量モードの大きさは、PA-157 の記録の `localSize` (`AssetEntity.fileSize`、コピーを作らない) で数える ([project-audit-mobile-2026-09-30.md](../../prs/project-audit-mobile-2026-09-30.md))
- [x] ✅ **PA-184** (low・S) iOS の space モードで、「最近削除した項目」に残る分を空き容量の計算に足す (または、iOS では age モードだけにする)。 **→ 2026-09-30**: 足すほうにした。iOS ではアプリが消した大きさを日時と一緒に prefs に覚え、40 日以内の分を空いたものとして数える (利用者が先に空にすると消す量が減るだけ) ([project-audit-mobile-2026-09-30.md](../../prs/project-audit-mobile-2026-09-30.md))
- [x] ✅ **PA-182** (low・S) isAuthError を 401 だけにし、403 は「同期先に書き込み権限が無い」として止める。サーバーの 500 も 403 に揃える。 **→ 2026-09-30**: そのとおり。バックエンドは、アップロードの途中のフォルダ作り (`resolve_upload_parent` / `create_dir_if_not_exists`) が失敗を状態付きで返す (書き込み不可 403・親が無い 404・名前が不正 400・ファイルがある 409)。バックグラウンドの同期は 403 で再試行しない ([project-audit-mobile-2026-09-30.md](../../prs/project-audit-mobile-2026-09-30.md))

## 段 20. 利用者向け文書

1 つの文書の PR でまとめて直す。PA-294・PA-297 は段 18 で直す。

- [x] ✅ **PA-298** (low・S) ai-features.md の「複数エンドポイント」を、エンドポイントの表とグループの説明に書き換える。 **→ 2026-10-05**: そのとおり (節を「複数のエンドポイント」にし、表の行とグループで、チャット・索引のステージ・写真索引がどの行を選ぶかを書いた。同じ文書のバッチの説明も、ステージごとにグループのスロットを取る形に直した) ([project-audit-user-docs-2026-09-30.md](../../prs/project-audit-user-docs-2026-09-30.md))
- [x] ✅ **PA-299** (low・S) AI_Chat.md から、実装に無い設定を消す (段 18 の検査スクリプトの対象にも入れる)。 **→ 2026-10-05**: そのとおり (8 つの名前を消し、実際の振る舞い (常に native tool calling・固定の 24,000 文字・AI_READ_TOOL_MAX_FILE_BYTES・yt-dlp に時間の上限が無い など) を書いた。同じ箇所の、1 応答で 1 件しか実行しないという誤りなども直した。検査の許可リストの @doc-stale の行も消した) ([project-audit-user-docs-2026-09-30.md](../../prs/project-audit-user-docs-2026-09-30.md))
- [x] ✅ **PA-300** (low・S) setup.md の systemd ユニットの表を、実際のユニットに合わせる。 **→ 2026-10-05**: そのとおり (rag-ai-worker を外し、rag-yomitoku / face / clip・rag-whisper・rag-ytdlp-update.timer・sssd / smbd と AI ノードで置くユニットを書いた。コンテナ内の手順の CUDA toolkit なども直した) ([project-audit-user-docs-2026-09-30.md](../../prs/project-audit-user-docs-2026-09-30.md))
- [x] ✅ **PA-301** (low・S) sharing.md / frontend-preview.md から tsx の公開を消す。 **→ 2026-10-05**: そのとおり (公開は html / htm とディレクトリ。.tsx は octet-stream で配信されページにならないことと、パスワード・有効期限・index・サンドボックスを書いた。フロントの公開メニューは今も .tsx に出る) ([project-audit-user-docs-2026-09-30.md](../../prs/project-audit-user-docs-2026-09-30.md))
- [x] ✅ **PA-303** (low・S) 使われていない雛形 (sssd.conf・bootstrap.yaml) と、その参照を消す。reqcert を生成する側と揃える。 **→ 2026-10-06**: そのとおり (雛形 2 つと参照を消し、文書は生成する関数に向けた)。reqcert は生成する側を雛形の `demand` (sssd の既定) にそろえた。既定の平文のループバック接続では効かず、`ldaps://` で偽の証明書を受け入れなくなる。backend の LDAP クライアントは前から検証していた。あわせて、平文の `ldap://` がループバックの外を指す `SSSD_LDAP_URI` をセットアップで止める (bind と利用者のパスワードが平文で流れるため) ([project-audit-user-docs-2026-09-30.md](../../prs/project-audit-user-docs-2026-09-30.md))
- [x] ✅ **PA-304** (low・M) architecture.md / ai-features.md / frontend-preview.md の数値と名前を洗い直す (再検証でも抜き取りしか見ていないので、書き直すときに全部を実装と突き合わせる)。 **→ 2026-10-05**: そのとおり (3 つの文書の全部の文を実装と照らして、違っていた文を書き直し、文書に無かったビューアを足した) ([project-audit-user-docs-2026-09-30.md](../../prs/project-audit-user-docs-2026-09-30.md))

## 段 21. 記録

- [x] ✅ 各段の prs を書く (段ごとに 1 ファイル)。 **→ 2026-10-05**: 段 4〜20 のすべてに prs がある (各段の項目の行からリンクしている)。
- [x] ✅ 調査の本文が空になったら research/done/ へ移す。進捗表が全部 ✅ になったら、この文書を plan/done/ へ移す。移すときは、文書の中の相対リンクを貼り直す。 **→ 2026-10-06**: 両方を done に移し、docs/AI の中のリンクを貼り直した。
