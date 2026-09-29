# 監査 段 5: 共同編集・保存で文書を壊さない (2026-09-29)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/open/project-audit-fixes-remaining-2026-09-28.md) の段 5。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。
PA-33 (エポック) は段の外で先に入っている ([collab-edit-doubling-on-restart-2026-09-29.md](collab-edit-doubling-on-restart-2026-09-29.md))。

## PA-186 (critical): BOM 付き・改行混在の文書で、打った文字が保存される文書の別の位置に入る

y-monaco は Monaco のオフセットを Y.Text にそのまま当てる。Monaco はバッファを作るときに先頭の BOM を外し、改行が混ざっていれば多数派の 1 種類に書き換えるが、サーバーの Y.Text はディスクの生のテキストだったので、BOM 1 つ・合わない改行 1 つにつき 1 文字ずつ位置がずれていた。

| 何を変えたか | どこ |
| --- | --- |
| セッションを作るときに `EditorText::from_file` を通す。先頭の U+FEFF を外し、改行を Monaco と同じ規則で揃える (CR を含む改行 (CR・CRLF) が全体の半分より多ければ CRLF、でなければ LF。単独の CR も改行として数えて置き換える)。BOM の有無はセッションに持つ | `api/editor_collab.rs` |
| 保存 (`save_document`) は、BOM があった文書では前に戻して書く。改行は揃えた形 (多数派) のまま書く | `api/editor_collab.rs` |
| 外部の書き込みの取り込み (`sync_disk_content`) も、読み直したファイルを正規化してから比べる。生のまま比べると、自分の保存の反響を毎回「外部の書き込み」と見なして文書全体を差し替えていた | `api/editor_collab.rs` |
| bind の直後に `model.getValue()` と Y.Text を比べ、違えば bind を捨てて読み取り専用にし、「共同編集で正しく扱えないため読み取り専用」と出す (最後の番兵) | `Viewers/Code/CollaborativeMonacoEditor.tsx`、`locales/*/translation.json` |
| 規則のケース 13 件を `editorTextNormalization.json` に置き、Rust のテスト (`include_str!`) と、Monaco 自身の `PieceTreeTextBufferBuilder` を動かす vitest の両方で読む。Monaco の規則が変われば、ずれる前にテストが落ちる | `Viewers/Code/__tests__/` |
| `monaco-editor` 0.55.1 を直接の依存にした (上のテストが import する。y-monaco と同じ版で、もともと入っていた) | `package.json`、`pnpm-lock.yaml` |

### 決めたこと

- **改行は多数派に揃えたまま保存する。** 混在していたファイルは、保存すると 1 種類になる。Monaco の画面に出ている文書がそれなので、揃えずに元の混在を覚えて書き戻す方法は、どの改行を編集したかの対応が取れず採れない。
- **符号化 (Shift_JIS など) はここでは扱わない。** 今までどおり `from_utf8_lossy` のまま。判定と共同編集を断る処理は PA-34 でやる。
- **bind を捨てたときは読み取り専用にするだけで、開き直しを促す文言にはしない。** サーバーの正規化が入った今は起きないはずのことで、起きたら直すべきなのはサーバー側の規則になる。

### 確認

- `cargo test --lib` の `editor_collab` 9 件 (足したもの: 13 件の規則・BOM を戻して書くこと・BOM のある文書で保存の反響を外部の書き込みと見なさないこと)。
- vitest 67 ファイル / 969 件 (足したもの: Monaco の buffer builder で 13 件)。tsc・eslint のエラー 0。
- dev の実機 (release ビルドを入れて再起動。GET 以外は CDP で止め、保存はしていない): FUSE で `/_pa186/bom-mixed.txt` に `EF BB BF L1 \r\n L2 \n L3 \r\n L4 \r\n` を置き、エクスプローラで開いた。bind は拒否されず、サーバーのライブの文書は `L1\r\nL2\r\nL3\r\nL4\r\n`。文書の先頭に `Y`、L4 の行末に `X` を打つと、別の Yjs クライアントで読んだサーバーの文書は `YL1\r\nL2\r\nL3\r\nL4X\r\n` (監査の再現では、`X` は `\r` と `\n` の間に、BOM があると 1 文字手前に入っていた)。確かめたあとフォルダは消した。
- この確認のとき、作業ツリーには別のセッションの書きかけ (Monaco を CDN ではなくこのビルドから読む `lib/monacoLoader.ts` と、TextEditor / IpynbPreview の import 1 行) があり、dev の Vite はそれを配っていた。このコミットには入れていない。

## PA-34 (high): Shift_JIS などの非 UTF-8 のテキストを保存すると、非 ASCII の文字が全部 U+FFFD になる

方針の「決めること」の推奨どおり、まず断る。推定した符号化で書き戻すことはしない。

| 何を変えたか | どこ |
| --- | --- |
| 本文を読むとき (`loadPreviewText`) に fatal の TextDecoder で UTF-8 かを見る。違えば `notUtf8` を付け、表示用には Shift_JIS → EUC-JP の順に fatal で読めた方を使う。どちらも駄目なら UTF-8 の置換文字のまま。途中で切った読み込みは `stream` で最後の欠けた文字を持ち越すので、UTF-8 の切れ目を誤って非 UTF-8 と判定しない | `FileExplorer/utils/previewText.ts` |
| `notUtf8` のときは TextEditor を読み取り専用にし、「UTF-8 ではないので Shift_JIS として読み取り専用で表示している。保存すると元の文字が失われる」と出す。読み取り専用なので共同編集のセッションも PUT の保存も走らない | `FileExplorer/FullPreviewOverlay.tsx`、`locales/*/translation.json` |
| 共同編集のセッションは UTF-8 でないファイルを断る (`editor_text_from_bytes`)。エディタ以外の送り手に対しても同じ | `api/editor_collab.rs` |

### 決めたこと

- **表示に使う符号化は Shift_JIS を先に試す。** 古い Windows の道具が書くのはほぼこれ。EUC-JP のバイト列は Shift_JIS としても読めてしまうことが多く、そのときは化けて見えるが、読み取り専用なので壊れはしない。
- CSV は Office のプレビュー (Collabora) が開くので、この経路を通らない。Collabora は符号化を自分で扱う。

### 確認

- `cargo test --lib` 576 件 (足したもの: Shift_JIS のバイト列はセッションを作れず、UTF-8 の日本語は作れる)。clippy 0 件。
- vitest 67 ファイル / 973 件 (足したもの: UTF-8 は印なし・切れ目も印なし、Shift_JIS は Shift_JIS として読めて印あり、EUC-JP も印あり、どれでもないものは置換文字で印あり)。tsc・eslint のエラー 0。
- dev の実画面 (/api/* を CDP で模擬): Shift_JIS の `sjis.txt` を開くと、`1,日本語のコメント` と正しく表示され、注意が出て、保存のボタンは無効、打っても本文は変わらない。作られた WebSocket は Vite の HMR だけで、共同編集の接続は無い。

## PA-217 (medium): WebSocket が切れている間の保存が、サーバーに届いていない編集を含まずに書かれ、画面は「保存済み」になる

サーバーの `save_document` はサーバー側の Y.Doc を書く。手元の編集が WebSocket でまだ届いていなければ (切れている、または最後の doc_update が HTTP の保存の後ろを走っている)、その編集は書かれなかった。

| 何を変えたか | どこ |
| --- | --- |
| `save()` は溜まった更新を先に送り、そのうえで手元の状態全部 (`Y.encodeStateAsUpdate`) と、それが育ったセッションの id を保存の要求に付ける (`collabSaveRequest`)。最初のスナップショットの前は何も付けない | `Viewers/Code/collabSession.ts` |
| サーバーは、id が今のセッションと同じときだけ合流してから書く。違えば 409 (系統の違う状態を混ぜると本文が 2 倍になる。PA-33)。呼び出し側は今までどおり画面の本文の PUT に落ちる。合流で増えた分だけを、ほかの参加者に doc_update で配る (`merge_client_state`) | `api/editor_collab.rs` |

### 確認

- `cargo test --lib` の `editor_collab` 11 件 (足したもの: ソケットで届かなかった編集が合流して書かれる本文に入り、配るのは足りなかった分だけ、2 回目は何も配らない)。clippy 0 件。
- vitest の `collabLineage` 7 件 (足したもの: 保存の要求が手元の状態とセッションの id を持ち、それをサーバーの doc に当てると手元の本文になる・スナップショット前は状態を送らない)。tsc・eslint のエラー 0。
- dev の実機 (release ビルドを入れて再起動): FUSE で `/_pa217/doc.txt` (`hello\n`) を置いて開き、ページの `WebSocket.prototype.send` で doc_update だけを捨てるようにしてから ` world` と打った。捨てたのは 1 通で、サーバーの文書は `hello\n` のまま。保存を押すと、サーバーの文書もディスクのファイルも `hello world\n` になった (直す前は `hello\n` が書かれて「保存済み」になっていた)。GET 以外で通したのは、この一時ファイルの `editor/save` だけ。確かめたあとフォルダは消した。

## PA-40 (high): 「保存して閉じる」は保存に失敗してもプレビューを閉じ、未保存の編集を捨てる

| 何を変えたか | どこ |
| --- | --- |
| `handleSaveAndClose` は保存の結果を待つ。失敗 (false か例外) ならプレビューを閉じず、ダイアログに「保存できませんでした。編集は残したまま、閉じずにいます」を出す。成功したときだけ閉じる | `FileExplorer/FullPreviewOverlay.tsx`、`locales/*/translation.json` |
| 保存中はダイアログの 3 つのボタンを無効にし (保存のボタンは「保存中...」)、背景のクリックと Esc でも閉じない。2 回押して保存が 2 回走り、`onClose` が 2 回呼ばれることも無くなる | `FileExplorer/Modals/CloseConfirmModal.tsx`、`FullPreviewOverlay.tsx` |

### 確認

- vitest 67 ファイル / 975 件 (翻訳のキーの検査を含む)、tsc・eslint のエラー 0。
- dev の実画面 (/api/* を CDP で模擬): テキストを開いて 1 行目に打ち、× から「保存して閉じる」を押した。
  - 保存の要求 (`editor/save` と PUT) を失敗させると、エクスプローラの「保存に失敗しました」の alert の後、プレビューは開いたまま、ダイアログに失敗の文言が出て、打った本文も残る。
  - PUT を成功させると、プレビューが閉じる。

## PA-190 (high): すべての .xml が MusicXML のビューアに回り、その CODE タブの編集は保存できずに消える

| 何を変えたか | どこ |
| --- | --- |
| 登録表の定義に `acceptsText(text, filename)` を足した。拡張子では決まらず、本文を見て自分の形式かを答えるビューア用。オーバーレイは本文をテキストとして読んだときだけ聞き、`false` ならそのビューアを飛ばしてテキストエディタに回す。本文を読み終えるまではオーバーレイの読み込み中の表示なので、ビューアが一瞬出て切り替わることはない | `Viewers/Registry.tsx`、`FileExplorer/FullPreviewOverlay.tsx` |
| MusicXML は、先頭 64 KiB に `<score-partwise` / `<score-timewise` の要素があるときだけ取る。`pom.xml` や設定の `.xml` はテキストエディタ (保存・共同編集つき) で開く。`.musicxml` / `.mxl` はテキストとして読まれないので、今までどおり必ずこのビューアに来る | `Viewers/Registry.tsx` |
| 楽譜の CODE タブに、共有での読み取り専用・`.mxl` (zip で、中の XML をファイルとして書き戻せない) の読み取り専用・それ以外の dirty と保存を足した。保存はエクスプローラと同じ順 (共同編集のセッション → 無ければ PUT)。オーバーレイの保存ボタン・Ctrl+S・閉じるときの確認がそのまま効く | `Viewers/Specialized/MusicXmlViewer.tsx` |

### 確認

- vitest 67 ファイル / 977 件 (足したもの: score-partwise・score-timewise は MusicXML、pom.xml と属性に語があるだけの XML は渡す)。tsc・eslint のエラー 0。
- dev の実画面 (/api/* を CDP で模擬。PUT だけ成功で返す): `pom.xml` は編集・プレート・分割のタブのテキストエディタで開き、打つと「変更を保存」が押せて、PUT が本文を送る。楽譜の `song.xml` は楽譜・DAW・コードのタブで開き、コードのタブで打つと「変更を保存」が押せるようになり、押すと PUT が書き足した本文を送って「保存しました」に戻る。

## PA-107 (medium) の残り: 接続前にプログラムから入れた本文を下書きと見なし、接続したときに Y.Text を丸ごと置き換える

前半 (前後送りで古い本文が新しいファイルに入る経路) は e6f06a8 で消えていた (段 A で調査を書き直した)。

| 何を変えたか | どこ |
| --- | --- |
| 接続前の value の反映 (`model.setValue`) を呼ぶ間だけ `applyingValueRef` を立て、その間に届く onChange を下書き (`typedBeforeReadyRef`) にしない。@monaco-editor/react はこの変更も打鍵と同じように onChange で知らせるので、他の参加者が保存していない編集が、接続した瞬間にディスクの本文で置き換わりえた | `Viewers/Code/CollaborativeMonacoEditor.tsx` |

### 決めたこと・残したもの

- **守りとして入れた。** 今の流れでは、オーバーレイが本文を読み終えてからエディタを載せ、本文は `defaultValue` で渡るので、接続前に value が変わってこの経路を通るものは見つかっていない。
- 接続前に**利用者が打った**下書きは、今までどおり接続時に Y.Text を丸ごと置き換える。その間に他の参加者が保存していない編集をしていれば、それは消える。下書きを「開いたときの本文との差」として当てる 3-way の合流が要り、PA-79 (外部の書き込みの 3-way マージ) と同じ部品になるので、そちらで扱う。

### 確認

- vitest 67 ファイル / 977 件、tsc・eslint のエラー 0。
- dev の実機: FUSE で `/_pa107/doc.txt` (`base\n`) を置き、ページの WebSocket を 4 秒遅れて開くようにして開いた。「接続中…」の間に行頭へ `B` を打つと、接続の後、画面もサーバーの文書 (別の Yjs クライアントで読んだ) も `Bbase\n` になった。保存はしていない。確かめたあとフォルダは消した。

## PA-212 (medium): MIDI を前後送りすると、前のファイルの再生位置と再生状態が次の MIDI / MusicXML に引き継がれ、途中から勝手に鳴る

| 何を変えたか | どこ |
| --- | --- |
| 引き継ぎの型 `MidiHandoff` に `fileUuid` を足した。プレイヤーが位置を書くときは今のファイルの uuid を付け (`onStateChange` を包む)、読むとき (MIDI の `initialTick` / `initialPlaying`、MusicXML の `initialTick`) は今のファイルと同じ uuid のときだけ渡す (`midiHandoffFor`)。サイドバーから全画面へ同じファイルの位置を引き継ぐ本来の使い方は変わらない | `Viewers/Registry.tsx`、`FullPreviewOverlay.tsx`、`FileExplorer.tsx` |

### 確認

- vitest 67 ファイル / 980 件 (足したもの: 同じファイルには位置と再生状態が渡る・次のファイルと uuid の無い引き継ぎには渡らない・書くときに uuid が付く。どれも登録表の propsMapper が返すものを見る)。tsc・eslint のエラー 0。
- 直したのは引き継ぎの受け渡し (propsMapper) だけなので、確かめたのもその出力まで。実画面の前後送りは見ていない。

## PA-82 (medium)・PA-133 (low): 共同編集のセッションに大きさの上限が無く、接続を upgrade の前に数えていた

PA-82: セッションはファイル全体を Y.Doc・`saved_text`・スナップショット (base64 → JSON) に持つので、大きいファイルは接続ごとに何倍にも膨らむ。PA-133: 接続を WebSocket の upgrade の前に数えていたので、ハンドシェイクの途中で切れると、抜けない接続とセッションが残った。

| 何を変えたか | どこ |
| --- | --- |
| 設定表に `FS_EDITOR_COLLAB_MAX_BYTES` (既定 8,388,608 = プレビューで編集できる上限と同じ) を足し、inode の大きさがそれを超えるファイルにはセッションを作らない | `api/editor_collab.rs`、`async-setup.sh`、`docs/settings-reference.toml` |
| セッションを断るときは、upgrade してから理由を error で送り、close コード 4400 で閉じる。ブラウザは断られた upgrade の HTTP の状態を読めないので、400 のままだと 15 秒ごとに繋ぎ直し続けていた | `api/editor_collab.rs` |
| クライアントは 4400 で `refused` になって繋ぎ直しをやめ、「共同編集できないため、ひとりで編集しています」を出す。`saveCollabDocument` は `refused` のとき false を返し、呼び出し側の PUT で保存する | `Viewers/Code/collabSession.ts`、`CollaborativeMonacoEditor.tsx`、`locales/*/translation.json` |
| スナップショットの送信は、`serde_json::Value` を組み立てずに借用の型 (`SnapshotMessage`、`#[serde(flatten)]`) から直接直列化する。base64 の文書の複製が 1 回減る | `api/editor_collab.rs` |
| upgrade の前はセッションを開くだけ (`open_session`) にして、接続として数える (`connect_and_snapshot`) のは socket ができてから。新しく作ったセッションには、誰も入らなければ猶予の後に消す後片付けを付ける (`schedule_idle_cleanup`。最後の接続が抜けたときと同じ処理) | `api/editor_collab.rs` |

### 確認

- `cargo test --lib` 578 件 (足したもの: 誰も入らないセッションは猶予の後に消え、入ったものは残る。スナップショットの JSON が `type` 付きで同じ形)。clippy 0 件。設定表の検査 (`scripts/check-settings-registry.sh`) も通る。
- vitest 68 ファイル / 982 件 (足したもの: 4400 で `refused` になり、60 秒待っても繋ぎ直さず、保存は PUT に回る・ふつうの close では繋ぎ直す)。tsc・eslint のエラー 0。
- dev の実機 (release ビルドを入れて再起動): FUSE で 9 MiB と 6 バイトのファイルを置き、node の WebSocket で繋いだ。9 MiB は「File is too large for collaborative editing (9437184 bytes, limit 8388608)」の error と close 4400、6 バイトはふつうのスナップショット。確かめたあとフォルダは消した。既定の上限はプレビューで編集できる上限と同じなので、画面から開く分では断りに当たらない (設定で下げたときと、エディタ以外の送り手のため)。

## PA-79 (medium): 外からの書き込みを取り込むと、共同編集の未保存の変更が巻き戻る

`sync_disk_content` は、祖先にあたる `saved_text` を持っているのに使わず、ライブの文書をディスクの内容に 1 区間のスプライスで置き換えていた。

| 何を変えたか | どこ |
| --- | --- |
| 行ベースの 3-way マージを足した (`merge(base, local, disk)`)。共通の先頭と末尾を外した真ん中を LCS で diff し、base→local と base→disk の hunk を base の位置で並べ、重なるか隣り合う hunk をまとめる (diff3 と同じ)。disk 側だけのまとまりは local の座標の編集 (UTF-8 のバイト) にし、両側のまとまりはディスクの内容を採る。両側が同じ変更なら何もしない。真ん中が大きすぎる (LCS の表が 400 万セルを超える) ときは `None` | `api/editor_collab/text_merge.rs` |
| 未保存の編集があるときの外からの書き込みは、上の編集を 1 つのトランザクションで後ろから当てる。未保存の編集が無ければ今までどおり全体のスプライス。重なりを捨てたときと、diff しなかったとき (全体を差し替える) は、`notice` (`external_conflict`) を配る | `api/editor_collab.rs` |
| クライアントは `notice` を受けて「ファイルが外で書き換えられました。未保存の編集と重なった部分は、ファイルの内容に置き換えました」を出す (エディタの右下に 3 秒) | `Viewers/Code/collabSession.ts`、`CollaborativeMonacoEditor.tsx`、`locales/*/translation.json` |

### 残したもの

- **PA-316 (low、新規)**: 接続する前に打った下書きは、接続したときに Y.Text を丸ごと置き換える (PA-107 の節に書いた分)。クライアント側の 3-way が要る。段 5 に足し、次の節で直した。

### 確認

- `cargo test --lib` 586 件 (足したもの: マージ 7 件 (別の場所の編集は両方残る・行の増減で位置がずれても合う・同じ変更は 1 回・重なる / 隣り合う / 同じ場所への挿入はディスク・ディスクが変わっていなければ何もしない・CRLF と日本語でバイトの位置が合う・最後の行に改行が無くても合う・大きすぎる差は呼び出し側に任せる)、セッション 1 件 (未保存の編集と別の行への外からの書き込みが両方残り、通知は無い・同じ行への書き込みはディスクが勝ち、通知が出る))。clippy 0 件。
- vitest 68 ファイル / 982 件、tsc・eslint のエラー 0。
- dev の実機 (release ビルドを入れて再起動): FUSE で `/_pa79/doc.txt` を置き、node の Yjs クライアントで繋いで 1 行目を `ONE` に変えた (保存しない)。FUSE で 5 行目を `FIVE` に書き換えると、ライブの文書は `ONE…FIVE` で通知は無し。続けて 1 行目を `uno` に書き換えると、ライブの文書は `uno…FIVE` になり、クライアントに `external_conflict` が届いた。確かめたあとフォルダは消した。

## PA-316 (low): 接続前に打った下書きが、接続したときに他の参加者の未保存の編集を消す

PA-107 を直したときに見つけて足した項目。接続前の下書きは、接続したときに Y.Text を丸ごと置き換えていた。

| 何を変えたか | どこ |
| --- | --- |
| `rebaseDraft(base, draft, remote)`: 下書きの変更 (開いたときの本文 → 画面の本文) と、他の参加者の変更 (開いたときの本文 → セッションの今の本文) を、それぞれ 1 区間の編集 (`plainTextSplice`) にして比べる。重ならなければ、下書きの編集を他の変更の分だけずらしてセッションに当てる。触れ合うだけなら両方残す。重なれば今までどおり下書きが勝つ | `Viewers/Code/collabSession.ts` |
| 「開いたときの本文」は、エディタを載せたときのモデルの本文か、外から最後に反映した value (`draftBaseRef`) | `Viewers/Code/CollaborativeMonacoEditor.tsx` |

### 確認

- vitest 68 ファイル / 986 件 (足したもの: 別の行の未保存の編集が残る (前でも後ろでも)・重なれば下書き・触れ合うだけなら両方・誰も変えていなければ下書きそのまま)。tsc・eslint のエラー 0。
- dev の実機: FUSE で `/_pa316/doc.txt` (`one\ntwo\nthree\n`) を置き、node の Yjs クライアント A が 1 行目を `ONE` に変えた (保存しない)。ページの WebSocket を 4 秒遅らせて開き、「接続中…」の間に 3 行目の末尾へ `!` を打つと、接続の後の画面もサーバーの文書も `ONE\ntwo\nthree!\n` (直す前は A の `ONE` が消えて `one\n…` になる)。確かめたあとフォルダは消した。

## PA-81 (medium): フォルダ共有の中にある Office 文書を Collabora で開けない

共有の WOPI 識別子は `share_<token>` だけで、共有の中のどのファイルかを表せず、いつも共有のルート (フォルダ) に解決されていた。

| 何を変えたか | どこ |
| --- | --- |
| 識別子を `share_<token>_<file_uuid>` にした (共有のトークンは 16 進なので、最初の `_` までがトークン)。`share_<token>` だけのものも今までどおり読む | `api/wopi.rs` |
| 共有の WOPI トークン (`/api/v1/public/shares/:token/wopi-token`) は `?uuid=` を受け、そのファイルが共有の中にあることを確かめてから (`resolve_shared_inode_by_uuid`)、その識別子に対して出す。トークンの中身 (claims.uuid) は識別子なので、別のファイルには使えない | `api/wopi.rs`、`api/shares.rs` (関数を `pub(crate)` に) |
| CheckFileInfo / GetFile の解決は、識別子の uuid を共有の中で引き、フォルダなら断る。PutFile は今までどおり共有では断る (読み取り専用) | `api/wopi.rs` |
| フロントは共有のとき `share_<token>_<file uuid>` を使い、トークンを `?uuid=` 付きで取る。ファイルの共有も同じ形 (ルートのファイル自身の uuid で解決する) | `Viewers/Specialized/DocumentPreview.tsx` |

### 確認

- `cargo test --lib` 588 件 (足したもの: 識別子の読み方・フォルダ共有の中の文書は解決し、共有の外の uuid は断り、あるファイルのトークンでは別のファイルを開けず、フォルダそのものは文書として開けない)。clippy 0 件。
- vitest 68 ファイル / 986 件、tsc・eslint のエラー 0。
- 実機 (共有を作って Collabora で開く) は、共有を作る書き込みが要るので、段 E の 5-8 (使い捨ての dev) に回した。

## 段 5 のまとめ

段 5 の 13 件 (PA-33 は段の外で先に、PA-316 はこの段で見つけて足した) が全部入った。共同編集の約束は次のとおりになった。

- サーバーのセッションの本文は Monaco と同じ規則で正規化されていて、規則は両側のテストが同じ JSON を読んで固定している (PA-186)。UTF-8 でないファイルと上限を超えるファイルにはセッションを作らない (PA-34・PA-82)。
- 保存は手元の状態を持って合流してから書き (PA-217)、外からの書き込みと接続前の下書きは 3-way で重ねる (PA-79・PA-316)。
- セッションの系統が変わったら乗り換える (PA-33)。接続は upgrade の後に数え、誰も入らないセッションも消える (PA-133)。
