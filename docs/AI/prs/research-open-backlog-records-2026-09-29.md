# research/open の記録を今のコードに合わせる (2026-09-29)

方針: [research-open-backlog-2026-09-29.md](../plan/done/research-open-backlog-2026-09-29.md) の段 A。文書だけで、コードは変えていない。

## 変えたもの

| 何を | どこ |
| --- | --- |
| PA-33 を監査の計画で ✅ にし、調査の本文から消した。e6e9485 (再起動で共同編集の本文が 2 倍になる件) の `session_id` と `adoptServerDocument` が、計画に書いた直し方 (エポック → 手元の差分を載せ直す) そのものだった。件数を 275 → 274 (high 46 → 45) に直し、段 5 の順序から PA-33 を外した | 監査の調査・監査の計画・README |
| PA-107 を、残っている後半だけに書き直した。前後送りで古い本文が新しいファイルに入る経路は、e6f06a8 で本文を読むのが FullPreviewOverlay の 1 か所 (key と AbortController 付き) になって消えた。残りは CollaborativeMonacoEditor で、接続前の `model.setValue` が onChange を起こして下書き扱いになり、接続したときに Y.Text を丸ごと置き換える。本文がスナップショットより先に届くと、他の参加者の未保存の編集が消える | 監査の調査・監査の計画 |
| 監査の計画の「進め方」に、段に着手するときに項目を今のコードと照らし合わせる、を足した | 監査の計画 |
| remaining.md 28 の表を測り直した (AIChat.tsx 3,923 行で「3,000 行超は 0」が崩れた)。W-22 を今のループの形に、W-23 を今の Cargo.lock に合わせた | remaining.md |
| `vision-model-fallback-2026-09-21.md` を research/done に移した (作業ツリーで移してあったもの)。残りの 1 件 (既定値の複製) は remaining.md 8 にある | research、README |

## 確かめたこと

- PA-33: `editor_collab.rs` の `CollabSnapshot::session_id` と、`collabSession.ts` の `adoptServerDocument` (違う `session_id` のスナップショットで呼ぶ) が main にある。
- PA-107: `@monaco-editor/react` 4.7.0 は、エディタに `defaultValue` しか渡していなくても、`model.setValue` のたびに onChange を呼ぶ (抑えるのは自分の value 同期のときだけ)。そのため、CollaborativeMonacoEditor の value 同期の effect (498-507 行) が `typedBeforeReadyRef` を立てる。
