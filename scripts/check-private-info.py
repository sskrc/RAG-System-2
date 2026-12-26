#!/usr/bin/env python3
"""公開のリポジトリに、内部のアドレスと、利用者の名前の入ったパスが混ざっていないかを調べる (CLAUDE.md)。

    scripts/check-private-info.py [<リポジトリの根>]

git が追跡するファイルと、まだ追跡していないファイル (.gitignore が外すものは除く) の文字のうち、
次の形をしたものを指摘して 1 で終わる。

- 閉じた網の IPv4 アドレス: 100.64.0.0/10 (Tailscale などの CGNAT)・192.168.0.0/16・10.0.0.0/8
- /home/<利用者名>

見本に要るアドレスは文書用の 192.0.2.x・198.51.100.x・203.0.113.x、名前は example.com、パスは /home/<名> や
$HOME で書く。その形でないと意味を持たない値 (範囲を見分ける試験など) だけを、
scripts/private-info-allow.txt に理由付きで書く。何も許していない行が残ると、それも指摘する。
"""
import fnmatch
import re
import subprocess
import sys
from pathlib import Path

ADDRESS = re.compile(
    r"(?<![A-Za-z0-9_.])(?:100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}"
    r"|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3})(?![\d]|\.\d)"
)
HOME = re.compile(r"/home/[A-Za-z0-9_][A-Za-z0-9_.-]*")
ALLOW_FILE = "scripts/private-info-allow.txt"


def found_in(text):
    """(行の番号, 値) の列。"""
    for number, line in enumerate(text.splitlines(), 1):
        for pattern in (ADDRESS, HOME):
            for match in pattern.finditer(line):
                yield number, match.group(0).rstrip(".-")


def read_rules(path):
    rules = []
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        rule, _, reason = line.partition("#")
        if not rule.strip():
            continue
        parts = rule.split()
        if len(parts) != 2 or not reason.strip():
            raise SystemExit(f"{path}:{number}: 「<パスの模様> <値の模様> # 理由」の形で書いてください")
        rules.append((number, parts[0], parts[1]))
    return rules


def main():
    root = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).resolve().parents[1])
    listed = subprocess.run(
        ["git", "-C", str(root), "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        check=True, capture_output=True,
    ).stdout.decode()
    rules = read_rules(root / ALLOW_FILE)
    used = set()
    findings = []
    for name in sorted(set(filter(None, listed.split("\0")))):
        path = root / name
        # 許可の表は、許した値そのものを書く場所。
        if name == ALLOW_FILE or path.is_symlink() or not path.is_file():
            continue
        data = path.read_bytes()
        if b"\0" in data[:8192]:
            continue
        for number, value in found_in(data.decode("utf-8", "replace")):
            allowed = [r for r in rules if fnmatch.fnmatchcase(name, r[1]) and fnmatch.fnmatchcase(value, r[2])]
            used.update(r[0] for r in allowed)
            if not allowed:
                findings.append(f"{name}:{number}: {value}")
    unused = [f"{ALLOW_FILE}:{r[0]}: 当たるものがありません (行を消してください): {r[1]} {r[2]}" for r in rules if r[0] not in used]
    for line in findings + unused:
        print(line)
    if findings:
        print(
            f"\n内部のアドレスか利用者の名前に見えるものが {len(findings)} 件あります。文書用の値 (192.0.2.x・example.com・$HOME) に"
            f"替えてください。見本でそうできないものだけ、{ALLOW_FILE} に理由付きで書きます。",
            file=sys.stderr,
        )
    return 1 if findings or unused else 0


if __name__ == "__main__":
    raise SystemExit(main())
