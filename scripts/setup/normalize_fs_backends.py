#!/usr/bin/env python3
"""FS_BACKENDS (JSON 配列) を検証して compact な JSON に正規化する。
使い方: python3 scripts/setup/normalize_fs_backends.py "<FS_BACKENDS の値>"

async-setup.sh から呼ばれる (元は同スクリプト内のヒアドキュメント)。
"""
import json
import sys

try:
    backends = json.loads(sys.argv[1])
except json.JSONDecodeError as exc:
    raise SystemExit(f"FS_BACKENDS must be valid JSON: {exc}")
if not isinstance(backends, list):
    raise SystemExit("FS_BACKENDS must be a JSON array")
print(json.dumps(backends, separators=(",", ":")))
