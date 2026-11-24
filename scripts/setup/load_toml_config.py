#!/usr/bin/env python3
"""TOML 設定ファイルを settings_table の一覧と照合し、bash が eval できる KEY=値 の行を出力する。
使い方: python3 scripts/setup/load_toml_config.py <config.toml> <settings_table を書き出したファイル>

async-setup.sh から呼ばれる (元は同スクリプト内のヒアドキュメント)。
"""
import difflib
import re
import shlex
import sys
import tomllib

_DEAD = '実装のどこからも参照されていないため削除しました (設定しても効きません)'
REMOVED = {
    'AUTHENTIK_TAG': 'AUTHENTIK_IMAGE にタグ込みで指定してください (例: ghcr.io/goauthentik/server:2026.5.6)',
    # 2026-09-13: settings_table と実装の突き合わせ (scripts/check-settings-registry.sh) で
    # 参照が 1 件も無いと分かったもの。
    'AI_AGENT_NATIVE_TOOLS': _DEAD,
    'AI_AGENT_STREAM_PROGRESS_TEXT': _DEAD,
    'AI_AGENT_STREAM_TOKEN_CHARS': _DEAD,
    'AI_CHAT_IMAGE_INPUT_MODE': _DEAD,
    'AI_INDEX_BACKEND_ACTIVITY_CHECK': _DEAD,
    'SEARXNG_HOST': 'SearXNG のバインドは docker-compose 側で 0.0.0.0 固定です (SEARXNG_PORT / SEARXNG_BASE_URL を使ってください)',
    # 2026-10-10: Authentik は期限の無い akadmin の API トークンをこの値から作っていた。
    # セットアップが実行ごとに 30 分のトークンを作り、終わりに消す (SC-76)。
    'AUTHENTIK_BOOTSTRAP_TOKEN': 'Authentik の API トークンは、セットアップが実行ごとに作って終わりに消します。設定から消してください',
}
# [env] の名前: シェルの変数名の形だけ (この出力は eval される)。セットアップ自身と
# プロセスの動きを変える名前は受けない (github-issues-2-13-2026-11-24.md A22)。
ENV_NAME = re.compile(r'[A-Za-z_][A-Za-z0-9_]*')
RESERVED_ENV = {
    'PATH', 'HOME', 'IFS', 'SHELL', 'USER', 'PWD', 'OLDPWD', 'ENV', 'BASH_ENV', 'PS4', 'CDPATH',
    'SCRIPT_DIR', 'CONFIG_FILE', 'DEV_MODE', 'RAG_EXTRA_ENV_VARS',
}
RESERVED_ENV_PREFIXES = ('BASH_', 'LD_')

known = set()
generated = set()
for line in open(sys.argv[2]):
    line = line.strip()
    if not line or line.startswith('#'):
        continue
    name, dests, _rest = line.split('|', 2)
    if 'x' in dests:
        generated.add(name)
    else:
        known.add(name)

with open(sys.argv[1], 'rb') as f:
    data = tomllib.load(f)

def flatten(mapping, prefix=()):
    for key, value in mapping.items():
        if isinstance(value, dict):
            yield from flatten(value, prefix + (key,))
        else:
            yield prefix, key, value

exports = []
extra = []
errors = []
for prefix, key, value in flatten(data):
    if isinstance(value, bool):
        value = 'true' if value else 'false'
    elif isinstance(value, (int, float)):
        value = str(value)
    elif not isinstance(value, str):
        errors.append(f"{key}: 配列/複合値は使えません (文字列で指定してください)")
        continue
    if prefix and prefix[0] == 'env':
        if not ENV_NAME.fullmatch(key):
            errors.append(f"[env] {key!r}: 環境変数の名前は英字・数字・_ だけで、数字で始まりません")
        elif key in RESERVED_ENV or key.startswith(RESERVED_ENV_PREFIXES):
            errors.append(f"[env] {key}: セットアップやプロセスの動きを変える名前なので [env] では設定できません")
        elif key in REMOVED:
            errors.append(f"[env] {key}: 廃止されました -- {REMOVED[key]}")
        elif key in generated:
            errors.append(f"[env] {key}: 自動生成される値なので設定できません")
        elif key in known:
            errors.append(f"[env] {key}: 設定表にある名前です。[env] の外 (どのセクションでもよい) に書いてください")
        else:
            extra.append(key)
            exports.append(f"{key}={shlex.quote(value)}")
        continue
    if key in REMOVED:
        errors.append(f"{key}: 廃止されました -- {REMOVED[key]}")
        continue
    if key in generated:
        errors.append(f"{key}: 自動生成される値なので設定できません")
        continue
    if key not in known:
        hint = difflib.get_close_matches(key, known, n=1)
        suffix = f" (もしかして: {hint[0]} ?)" if hint else ""
        errors.append(f"{key}: 未知の設定です{suffix} -- 一覧は ./async-setup.sh settings")
        continue
    exports.append(f"{key}={shlex.quote(value)}")

if errors:
    for error in errors:
        print(f"CONFIG ERROR {error}", file=sys.stderr)
    raise SystemExit(1)

exports.append("RAG_EXTRA_ENV_VARS=" + shlex.quote(' '.join(extra)))
print('\n'.join(exports))
