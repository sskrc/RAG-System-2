# 透過 PNG の画像生成ができるか (調査)

2026-12-01。利用者の問い: 「画像生成 (Qwen-Image 2.1) で透過画像を出せるか。資料に使うイラストを出したい」。
事実だけを書く (直し方は書かない)。

> **2026-12-01 追記 (同じ日)**: AI-Router v0.10.0 に BiRefNet の背景の除去 (`POST /v1/images/background-removal`) が入り、
> チャットに道具 `image_remove_background` を足した (`chat-background-removal-2026-12-01.md`)。`generate_image` で作った画像を
> この道具に渡すと、背景が透明な PNG になる。生成そのものが alpha を出す道は、下の表のとおり今も無い。

## 答え: 今はできない (生成の段では)

背景が透明な画像を作る道は、どの段にも無い。

| 段 | 今の状態 | 場所 |
| --- | --- | --- |
| モデル | Qwen-Image 2.1 は RGB の画像を作る (VAE が 3 チャンネルを返す)。alpha は出ない | `sskrc/QwenImage2.1-V100` (ComfyUI のグラフ) |
| エンジンの約束 | `image-gen` の `POST /api/ai/generate` に背景の欄は無い。出力は PNG なので alpha は載せられるが、求める道が無い | AI-Router の `ai-service-protocols.md` の「`image-gen`」 |
| AI-Router の API | `POST /v1/images/generations` は OpenAI の `background` (`"transparent"` など) を受けずに捨てる。捨てた欄は呼び手に知らせる | AI-Router の `router/src/image_api.rs` の `LEFT_OUT` |
| チャットの道具 | `generate_image` の引数は `prompt`・`negative_prompt`・`n`・`size` だけ | `apps/backend-rs/src/ai_chat/turns/media.rs` の `def_image` |
| 背景の除去 | rembg は TripoSR・TRELLIS.2 のエンジンの中にだけある (3D を作る前の段)。画像を切り抜くだけのサービス・道具は無い | AI-Router の `mesh_job.rs`・`trellis2-remove-background-2026-11-30.md` |
| 背景の除去 (12-01 追記) | AI-Router v0.10.0 の `background-removal` (BiRefNet、ai-worker のモード `birefnet`) と、チャットの道具 `image_remove_background` | AI-Router の `birefnet-background-removal-2026-12-01.md`、ここの `turns/cutout.rs` |

透過 PNG を受け取る側は揃っている。AI-Router の画像の子は alpha のある PNG を壊さずに扱い
(どこも不透明な alpha だけを落とす)、チャットのファイルは PNG をそのまま保存する。
足りないのは alpha を作る段だけ。

## TRELLIS.2 の中の背景除去

- 公式の TRELLIS.2 (`microsoft/TRELLIS.2`) は、`pipeline.json` の `rembg_model` で `{"name": "BiRefNet", "args": {"model_name": "briaai/RMBG-2.0"}}` を読む。
  `BiRefNet` は包むクラスの名前で、重みは **briaai/RMBG-2.0**。ZhengPeng7/BiRefNet ではない (2026-12-01 に Hugging Face の `microsoft/TRELLIS.2-4B` の `pipeline.json` で確かめた)。
- RMBG-2.0 の重みは **CC BY-NC 4.0 (非商用)**。商用は BRIA との別の契約が要る。取得にはゲート (申し込み) がある。TRELLIS.2 の MIT はこの重みに及ばない。
- `preprocess_image` は、すでに不透明でない alpha がある画像では背景除去を飛ばす。
- AI-Router の TRELLIS.2 のエンジン (#22 の作者の自作のサーバー) のソースは手元に無い。仕様の表は「透明が無ければ BiRefNet」とだけ言い、重みは書いていない (`trellis2.md`)。背景除去だけを呼ぶ口は無い。
- ZhengPeng7/BiRefNet (元の BiRefNet) の重みは MIT。

## BiRefNet の重さ (公開の数字、2026-12-01 に読んだもの。手元では測っていない)

- 標準 (Swin-L): 0.2B パラメータ。README のニュース: 1024x1024・FP16・RTX 4090 で 17 FPS、GPU メモリ 3.45 GB。
  README の表 (要約から読んだ、条件の一部が不明): 推論のメモリ 4.8 GB / 3.5 GB、V100 で 384 ms (FP32) / 152 ms (FP16)。
- lite (Swin-T): 44.4M パラメータ。メモリと時間の数字は書いていない。
- HR (2048x2048 で学習): 0.2B パラメータ。2048 での時間とメモリは書いていない。
- matting 版 (BiRefNet-matting・BiRefNet_HR-matting) の数字は読んでいない。

## 未確認

- QwenImage2.1-V100 の ComfyUI に、背景を除くノード (BiRefNet など) が入るか・V100 で動くか。
- Qwen の別のモデル (RGBA の層に分けるもの) が V100 で動くか。
