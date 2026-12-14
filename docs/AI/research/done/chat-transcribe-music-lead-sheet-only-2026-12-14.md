# チャットの採譜 (`transcribe_music`) で、メロディーと一部の旋律しか譜にならない (2026-12-14)

利用者の報告: 「AIChat ツールで採譜を行うときに、メロディーと一部の旋律しか譜にならない」。

結論から言うと、RAG-System・AI-Router・画面のどこでも中身は落ちていない。
採譜するエンジン (YuE2-V100 の SheetSage2) が、もともと**リードシート**
(歌の旋律 1 本・歌の無いところの楽器の旋律 1 本・コード記号) しか書かない。
ベース・伴奏の和音・ドラムなどの各パートは、どの `plan` でも譜にならない。
それなのに、道具の説明にも結果にもそのことが書いてないので、チャットのモデルは「フル採譜です」と言っている。

この文書は事実だけを書く。直し方は書かない。

(2026-12-14 追記) 道具の説明にリードシートの限界を書いた (`music-chat-transcribe-formats-2026-12-14.md`、plan・prs)。エンジンが起こすものは変わっていない。

## 道筋

1. チャットの道具 `transcribe_music` (`apps/backend-rs/src/ai_chat/turns/media.rs`、`chat-transcribe-music-2026-11-26.md`) が、
   AI-Router に `POST /v1/jobs` の `kind: "cover"`・`engine: "music-gen"`・`params: {"only_score": true, "plan"?}` を頼む。
   返る `score-1.abc` をそのまま会話のファイルにする (`OutputFilter::ScoreOnly`)。中身は読まず、削らない。
2. AI-Router は、それを `music-gen` の行のエンジンへ渡す。dev では `sskrc/YuE2-V100` (V100 の機械の ComfyUI の前に立つ API、`:18500`)。
3. YuE2-V100 の `webui/ai_api.py` は、`only_score` のとき ComfyUI の `LoadAudio` → `SheetSage2AudioToABC` の 2 つだけのグラフを組む
   (`build_transcribe_graph`)。YuE2 の言語モデルは使わない。`plan` は SheetSage2 の `mode` になる (`melody` = 旋律だけ、`full` = 和声 (コード) も)。
   `plan` が `null` なら `full` (`ask.plan = plan or "full"`)。

## 出てきた楽譜 (dev、2026-12-14 の朝)

dev の利用者 10004 の会話 2 つ。どちらもモデルは `plan` を渡さず (`target` だけ)、エンジンの既定 `full` で起こした。

| 会話 | 頼み | 楽譜 | 声 |
| --- | --- | --- | --- |
| `cc8bcbd9-…` | 「陽だまり - 村下孝蔵 を採譜して」 | `score-1.abc` 3,699 バイト (`file_56a3dbc4…`) | `Vocal` と `Ins` の 2 つ |
| `72fe07c8-…` | 「【CAT'S EYE】 杏里 を採譜して」 | `score-1.abc` 4,121 バイト (`file_b0f93b74…`) | `Vocal` と `Ins` の 2 つ |

どちらの楽譜も、頭 (`% intro`) から終わり (`% outro`) まであり、切れていない。形はどちらも同じ。

```
V: Vocal clef=treble name="Vocal Melody" snm="Vocal"
V: Ins clef=treble name="Ins Melody" snm="Inst."
```

- `Vocal`: 歌の旋律 1 本と、コード記号 (`"Fm7"` など)。
- `Ins`: 前奏・間奏・後奏で、主に聞こえる楽器の旋律 1 本。歌があるところはほとんど `Z4` (4 小節休み)。
- 和音 (同時に鳴る音)・ベース・ドラム・伴奏の型は、どこにも無い。

利用者の言う「メロディーと一部の旋律」は、この `Vocal` と `Ins` のことに合う。

## これはエンジンの決まり

- AI-Router の `docs/ai-service-protocols.md` の「楽譜の方言 (`abc-yue2`)」: 「声は `Vocal` と `Ins` の 2 つで、どちらも単旋律です。和音の記号 (`"Am7"`) は `Vocal` に書きます」。
  正本は YuE2 のスキルの `abc-editing.md` と `abc_tools.py`。
- YuE2 はこの方言の楽譜を手本に歌と伴奏を作る (楽譜は曲を作るための設計図で、伴奏はモデルが音で作る)。SheetSage2 は、その設計図を録音から起こすためのもの。
  だから、伴奏を音符で書き出す仕組みは初めから無い。
- YuE2-V100 の README も、モードを「`full` = メロディ＋コード / `melody` = メロディのみ」と書いている。
- `plan` を替えても声は増えない。`melody` にすると、コード記号が無くなるだけ。

## 画面は落としていない

チャットの楽譜の表示 (`apps/frontend-web/src/chat/ScoreViewer.tsx`・`scoreDrawing.ts`) は、本文をそのまま abcjs に渡している
(空白をまとめるだけ。上限は 16,000 字・1 MiB で、この楽譜は 4 KB)。
`CAT'S EYE` の楽譜を、画面と同じ版の abcjs (`node_modules/abcjs` の `parseOnly`) で読んだ:

| 見たもの | 値 |
| --- | --- |
| 段の組 | 45 |
| 譜表 | 2 (0 = `Vocal`、1 = `Ins`) |
| 音の数 | `Vocal` 530・`Ins` 173 |
| コード記号 | 146 |
| 警告 | 0 |

声の途中の切り替え (`V:`)・`Z4`・途中の拍子の変更 (`M:1/4` など) も、落とさず読めている。

## 道具の説明と結果が、このことを言っていない

- 道具の説明: 「音声や動画の曲を採譜して、ABC 楽譜 (score-1.abc) だけを作ります。…」。
  `plan` の説明: 「melody は旋律だけ、full は和声 (コード) も。省くとエンジンの既定。」
  どちらも、パートごとの譜 (伴奏・ベース・ドラム) は作れないことを言っていない。
- 結果: 「作ったファイル: "score-1.abc" (text/vnd.abc, 4121 bytes) …」だけ。何の声が入っているかは言わない。
- そのため、チャットのモデルは利用者に次のように答えた (dev の会話 `72fe07c8-…`):
  - 「メロディとコード (和声) を含む**フル採譜**です」
  - 「旋律のみのシンプル版や**特定パートの採譜**が必要であれば、次のメッセージで指定してください」 — 特定パートの採譜の道は無い。

## 関わる文書

- `chat-transcribe-music-2026-11-26.md` (`prs/`): 道具 `transcribe_music` を足したとき。
- AI-Router の `cover-only-score-2026-11-17.md`: `cover` の `only_score`・`plan` を受けるようにしたとき。
