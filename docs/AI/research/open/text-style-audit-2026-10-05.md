# 文書と画面の文章の点検 (2026-10-05)

利用者向けの文書と、画面に出る日本語の文章を、次の 2 つの文章規範に照らして点検した結果。
直し方はここには書かない ([text-style-rewrite-2026-10-05.md](../../plan/open/text-style-rewrite-2026-10-05.md))。

- 認知リズムの規範 (cognitive-rhythm-writing): https://gist.github.com/k16shikano/eb2929f13ed19c97188393d297be8432 (版 `a3b1e26b`)
- 日本語技術文書の規範 (japanese-tech-writing。前者が「併用する規範」として指定): https://gist.github.com/k16shikano/fd287c3133457c4fd8f5601d34aa817d (版 `8f2d5761`)

## 対象

| 種類 | ファイル | 量 |
| --- | --- | --- |
| 文書 | `README.md`、`docs/*.md` (8 本)、`apps/mobile-app/README.md`、`apps/frontend-web/README.md`、`apps/frontend-web/preview-runtime/README.md` | 約 2,170 行 |
| 画面の文章 | `apps/frontend-web/src/locales/ja/translation.json` | 2,571 キー・約 32,000 字 (40 字以上の説明文は 126 件) |
| 画面の文章 (翻訳を通さないもの) | `Settings.tsx`・`MediaInfoPanel.tsx`・`shortcuts/registry.ts` など | 日本語を含む文字列リテラル 352 行 (うち 115 行は歌声合成の辞書 `JapaneseData.ts`) |

対象外: `docs/AI/` (作業記録)、チャットのモデル向けの文 (`chat.prompts.*`・system prompt・ツール説明)、`native-stack/` の上流の文書、英語の `en/translation.json` (意味が変わる箇所以外)。

## 見つけたこと

### 1. 冒頭が議題の宣言だけになっている

文書の 1 文目が「〜を説明します」で、何が問題でその仕組みがあるのかを書いていない。認知リズムの規範が「態度のない議題表」として名指しで禁じている型。

- `docs/architecture.md:3`「システム全体の構成と、各コンポーネントの役割を説明します。」
- `docs/ai-features.md:3`「…の仕組みを説明します。」
- `docs/AI_Chat.md:3`「このドキュメントは、…をまとめたものです。」
- `docs/frontend-preview.md:4`「このドキュメントでは、…を説明します。」
- `docs/sharing.md:3`「…を説明します。」
- `README.md:3`「インテリジェント・ファイルサーバー」は中身を言わない形容 (技術文書の規範の「空虚な形容」)。

### 2. 1 段落に話題がいくつも入っている

表と見出しを除いた 300 字以上の行は 23 本ある。段落の頭の文から何の話か分からず、途中で話題が何度も替わる。

| ファイル | 300 字以上の行 | 最長 |
| --- | --- | --- |
| `docs/ai-features.md` | 12 | 948 字 (`:25` エンドポイントとグループ。行の持つ列・グループの排他・ロードの順・チャットの行の選び方・キャプションの行の選び方が 1 段落) |
| `docs/architecture.md` | 3 | 658 字 (`:50` キューの方式・別プロセス・AI ノード・GPU グループが 1 段落)。`:87` トークン 2 本、`:89` CSP の 6 つの場合 |
| `docs/AI_Chat.md` | 3 | 337 字 |
| `docs/sharing.md` | 2 | 353 字 (`:43` SMB の仕組み) |
| `docs/setup.md` | 1 | 383 字 |
| `docs/backends.md` | 1 | 323 字 (`:28` プールの識別と、ディスクを替えたときの手順が 1 項目) |
| `apps/mobile-app/README.md` | 1 | 319 字 |

### 3. 太字が多い

技術文書の規範は「一節に一、二箇所まで」。`docs/ai-features.md` 48 か所、`docs/frontend-preview.md` 47 か所、`docs/setup.md` 25 か所。警告 (課金・秘密の置き場所) と普通の語句が同じ強さで並び、警告が目立たない。

### 4. 話し言葉・翻訳調の動詞

「効く」(規範の「研究者の話し言葉の混入」の例そのもの) が 7 か所。

- `docs/AI_Chat.md:376`「…はそのまま効きます」
- `docs/ai-features.md:137`「…はどちらのモードでも効きます」
- `docs/architecture.md:89`「worker にはそのスクリプトの CSP が効く」
- `docs/native-stack-distribution.md:60`「アーカイブサイズにもそのまま効きます」
- `docs/setup.md:194`「ツール呼び出しが効きません」
- `docs/sharing.md:43`「FUSE の権限モデルは WebDAV と同一に効きます」
- `translation.json:2548` (`settings.ai.chatFullAccessEnabledDesc`)「…はそのまま効きます」

擬人化: `translation.json:2540` (`settings.ai.endpointContextLengthHint`)「llama-server は自分で答える」。同じ文の「窓」「リング」は画面のどこを指すか読み取れない。

### 5. イ形容詞に「です」を続けた文末

- `translation.json:383` (`preview.v86.dedicatedHint`)「OOM しやすいです」 (文書には無い)

### 6. 今の読者に要らない変更履歴

- `docs/ai-features.md:48`「(以前は上限が無く、3 時間の動画で 180 回キャプションしていました)」。上限の理由としては要る情報だが、過去の出来事として書いてある。
- `docs/AI_Chat.md:23`「現在の AI worker は、単発のプラン実行ではなく…」。過去の方式を知らない読者には比較の相手が無い。
- `docs/AI_Chat.md:452`・`:461`・`:492`「(以前は…していた)」
- `docs/setup.md:75`・`:80`「従来の .env も」「従来どおり」
- `apps/mobile-app/README.md:34`「(photo root 概念は廃止済み…)」
- `apps/frontend-web/preview-runtime/README.md:6`「以前はこれを esm.sh から取っていたので…」

「キュー名は歴史的に ollama のまま」(`docs/ai-features.md:12`・`:15`) は、名前と中身が食い違う理由の説明なので、履歴ではない。

### 7. 同じものを別の語で呼んでいる

| もの | 画面 (`translation.json`) | 文書 |
| --- | --- | --- |
| インデックス | 「インデックス」19 / 「索引」0 | 「インデックス」21 / 「索引」30。同じ文書の中でも混ざる (`docs/ai-features.md`) |
| 画像の高解像度化 | 「高解像度化」16 / 「アップスケール」0 | 「アップスケール」9 / 「高解像度化」1 |
| チャットの確認待ちの操作 | 「確認待ち」3 / 「承認待ち」0 | 「確認待ち」18 / 「承認待ち」4 |
| 音声・動画 | 「音声」12・「動画」25。`conversion.errors.mixedTypes` (`:18`) だけ「オーディオ、ビデオ」 | 「音声」「動画」 |

`docs/AI_Chat.md` は「AI worker」をチャットのエージェントループの意味で使う (`:23` など)。同じリポジトリの `ai-worker` は Python の OCR・顔・画像埋め込みのサービスで、別物。

### 8. 漠然とした限定

`docs/backends.md:73`「このほかにも、オブジェクト UUID を前提とする一部の API 操作が制限される場合があります。」どの操作が使えないのかが読者に分からない。

### 9. 何の節か分からない見出し

`docs/native-stack-distribution.md:52`「補足」、`docs/ai-features.md:120`「その他の AI 処理」、`docs/frontend-preview.md:228`「その他の特殊形式」。

### 10. コードと合わない記述

| 場所 | 文書の記述 | コード |
| --- | --- | --- |
| `apps/mobile-app/README.md` (サーバー側の前提) | Cookie の暗号鍵は backend 起動ごとに再生成されるので、再起動でセッションが切れる | 鍵は `FS_COOKIE_KEY` (セットアップが自動生成して保存。`async-setup.sh:437`) から読み、再起動をまたいでセッションが残る。未設定のときだけプロセスごとの鍵 (`apps/backend-rs/src/api/mod.rs` の `load_cookie_key`) |
| `apps/mobile-app/README.md` (設計メモ) | バイト単位の重複はサーバー側の dedup ワーカー (sha256 CAS) が除く | dedup ワーカーは無い (`apps/backend-rs/src/workers/` に該当なし。blob と inode は 1:1) |
| `apps/frontend-web/preview-runtime/README.md` | `.tsx` のプレビューは opaque-origin の sandbox iframe (`srcDoc`) で動く | スクリプトを動かすプレビューは `/preview-frame.html` に postMessage で文書を渡す (`ScriptedPreviewFrame.tsx`) |
| `apps/frontend-web/README.md` | Vite の雛形の README (英語) のまま | このフロントエンドの説明が無い |
| `docs/setup.md:84` | 設定は約 180 キー | `settings_table` は 293 行 |
| `README.md:11` | 「CLIP 埋め込みによる類似検索」 | 画像埋め込みの既定は SigLIP 2。写真の「類似」タブは類似・重複のグループ (`photo_similarity_worker`) で、検索ではない |

## 規範の当てはまり方

認知リズムの規範は、規範自身が対象を「読み物として読ませたい章・記事・解説文」としている。この点検の対象では、当てはまり方が文章の種類で違う。

- 設計の理由を述べる段落 (なぜ GPU をグループで排他するのか、なぜ SMB だけパスワードを同期するのか、など) は、規範の「場面のない説明文」の節がそのまま当てはまる。素朴な期待 (Samba に Authentik を確かめさせればよい) が事実 (NTLMv2 はハッシュを持つ側でしか検証できない) に破られる形が、すでに中身の中にある。
- 表・手順・ツールの引数の一覧は、読者が引いて使うもので、通して読まれない。拍や緊張の設計は当てはまらない。冗長・術語・見出しの規則 (技術文書の規範) だけが当てはまる。
- 画面の文章は 1〜3 文で完結し、前後の文脈を持たない。当てはまるのは、駄文の判定 (その文が更新するのは状況か文書か)、翻訳調、イ形容詞+です、漠然とした否定、因果の機構を一文で示すこと、術語の統一。逡巡や思い込みを崩す型を画面の文章に入れると、操作の説明が読み物になり、読む時間が延びる。
