# 透過 PNG の画像生成ができるか (調査)

2026-12-01。利用者の問い: 「画像生成 (Qwen-Image 2.1) で透過画像を出せるか。資料に使うイラストを出したい」。
事実だけを書く (直し方は書かない)。

## 答え: 今はできない

背景が透明な画像を作る道は、どの段にも無い。

| 段 | 今の状態 | 場所 |
| --- | --- | --- |
| モデル | Qwen-Image 2.1 は RGB の画像を作る (VAE が 3 チャンネルを返す)。alpha は出ない | `sskrc/QwenImage2.1-V100` (ComfyUI のグラフ) |
| エンジンの約束 | `image-gen` の `POST /api/ai/generate` に背景の欄は無い。出力は PNG なので alpha は載せられるが、求める道が無い | AI-Router の `ai-service-protocols.md` の「`image-gen`」 |
| AI-Router の API | `POST /v1/images/generations` は OpenAI の `background` (`"transparent"` など) を受けずに捨てる。捨てた欄は呼び手に知らせる | AI-Router の `router/src/image_api.rs` の `LEFT_OUT` |
| チャットの道具 | `generate_image` の引数は `prompt`・`negative_prompt`・`n`・`size` だけ | `apps/backend-rs/src/ai_chat/turns/media.rs` の `def_image` |
| 背景の除去 | rembg は TripoSR・TRELLIS.2 のエンジンの中にだけある (3D を作る前の段)。画像を切り抜くだけのサービス・道具は無い | AI-Router の `mesh_job.rs`・`trellis2-remove-background-2026-11-30.md` |

透過 PNG を受け取る側は揃っている。AI-Router の画像の子は alpha のある PNG を壊さずに扱い
(どこも不透明な alpha だけを落とす)、チャットのファイルは PNG をそのまま保存する。
足りないのは alpha を作る段だけ。

## 未確認

- QwenImage2.1-V100 の ComfyUI に、背景を除くノード (BiRefNet など) が入るか・V100 で動くか。
- Qwen の別のモデル (RGBA の層に分けるもの) が V100 で動くか。
