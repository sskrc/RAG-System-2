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
