# LFM3 (Liquid AI) は Linux の Ollama では動かない (2026-10-28)

dev のエンドポイント表に `lfm3-vl @ gpu1` (Ollama) の行がある。この行のモデルが取れない理由と、Linux で動かす道を調べた。

## 何が起きているか

- Ollama 0.34.2 では、取得が `412: The model you are attempting to pull requires a newer version of Ollama` で失敗していた。
- 0.40.12 (ollama-0.40.12-2026-10-28.md) に上げた後も、取得は失敗する。
  - `/api/pull` の応答は 200 で返るが、本文の流れの中で
    `{"error":"this model requires MLX support, but the MLX runtime is not available"}` を返す。
  - バックエンドのログには `Ollama model is missing; pulling it` だけが出て、この失敗は出ない。
- Ollama のレジストリの `lfm3-vl:2b` は、テンソルごとの層 (`application/vnd.ollama.image.tensor`) で配られている。
  これは MLX の runner 向けの形で、GGUF ではない。MLX の runner は Apple Silicon にしか無い。
- v0.40.12 のリリースノートにも次のとおりある。
  > lfm3 and d1 2b are supported on Apple hardware in this release. Support for Linux/Windows coming soon.

## モデル自体は MLX 専用ではない

- Liquid AI は Hugging Face で次の形も配っている。
  - GGUF: `LFM3-1.7B-GGUF`・`LFM3-VL-2B-GGUF`・`LFM3-Omni-2B-GGUF`・`LFM3-Audio-2B-GGUF`
  - そのほか: ONNX・FP8・NVFP4
- llama.cpp の本家は、2026-10-27 に LFM3-1.7B と LFM3-VL-2B に対応した (PR #31252)。リリースでは b11938 から入っている。
  - Omni と Audio は PR #31257。動画の入力は PR #31283 (まだ開いている)。
  - PR には「Mac と CUDA で F32/Q8_0/Q4_0 を確かめた」とある。
- Ollama 0.40.12 は、この取り込みより前 (10-27 00:07 UTC) に出た。だから `hf.co/LiquidAI/LFM3-VL-2B-GGUF` を Ollama で取っても、
  中の llama.cpp が LFM3 の構造を知らない見込みが高い (試していない)。
- このリポジトリの llama.cpp (`native-stack.manifest.json`、`native-stack-20261018`) は b10087 で、こちらも対応より前。

## Linux の GPU で動かす道

1. Ollama の Linux 対応を待つ。対応が出たら、`PINNED_OLLAMA_VERSION` を上げるだけで今の行が動く。
2. native-stack の llama.cpp を b11938 以降に上げる。GGUF を `llama-server` で出し、エンドポイント表に OpenAI 互換の行として足す。
