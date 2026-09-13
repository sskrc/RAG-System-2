#!/usr/bin/env bash
# ai-worker venv の pip freeze から apps/ai-worker/requirements.lock を再生成する。
#   scripts/ai-worker-freeze-lock.sh <venv の python> > apps/ai-worker/requirements.lock
# (dev コンテナ: lxc exec rag-system-dev -- /opt/rag-system/scripts/ai-worker-freeze-lock.sh \
#    /var/lib/rag-system/dev/ai-worker-venv/bin/python > apps/ai-worker/requirements.lock)
# torch 系 / onnxruntime / NVIDIA・CUDA ランタイム / triton はインデックス依存なので除外し、
# apps/ai-worker/requirements-torch-<index>.txt 側で固定する。
set -euo pipefail
python="${1:?usage: $0 <venv-python>}"
cat <<EOF
# GENERATED -- 手編集禁止。直接依存の一覧 (人が編集するもの) は requirements.txt。
# 再生成: scripts/ai-worker-freeze-lock.sh <venv>/bin/python > apps/ai-worker/requirements.lock
# 生成元: $("$python" --version 2>&1) / $(uname -m) linux / $(date -u +%Y-%m-%d)
#
# install_worker_requirements.py が pip の constraints (-c) として使う: requirements.txt の
# 直接依存を解決するとき、ここにある版に固定される (ここに無い新規パッケージは自由に解決)。
# torch / torchvision / onnxruntime とその CUDA ランタイム (nvidia-* / cuda-* / triton) は
# 取得インデックスで版が変わるためこのファイルには含めず、requirements-torch-{pypi,cpu,cu126}.txt で固定する。
EOF
"$python" -m pip freeze --exclude-editable \
  | grep -viE '^(torch|triton|onnxruntime|nvidia-|cuda-|pip=|setuptools=|wheel=)' \
  | LC_ALL=C sort -f
