#!/usr/bin/env python3
"""apps/frontend-web/package.json の packageManager から pnpm のバージョンを出力する。

async-setup.sh から呼ばれる (元は同スクリプト内のヒアドキュメント)。
使い方: python3 scripts/setup/frontend_pnpm_version.py [package.json のパス]
        (省略時はコンテナ内の /opt/rag-system/apps/frontend-web/package.json)
"""
import json
import sys
from pathlib import Path

path = sys.argv[1] if len(sys.argv) > 1 else "/opt/rag-system/apps/frontend-web/package.json"
pkg = json.loads(Path(path).read_text())
manager = pkg.get("packageManager", "pnpm@10.30.1")
print(manager.split("@", 1)[1] if manager.startswith("pnpm@") else "10.30.1")
