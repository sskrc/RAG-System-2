#!/usr/bin/env python3
"""Mark review items fixed: ✅ in the plan, recount, and drop them from the research.

    scripts/mark-review-fixed.py <plan.md> <research.md> SR-12 [SR-13 ...]
    (SC-n for security-review-2026-10-07.md, SD-n for
    security-review-2026-10-10.md, and SE-n for
    security-review-2026-10-12.md work the same way)

In the plan, the item's table row (`| SR-12 | ... | ⬜ |`) gets ✅ and the
"済み" column of the progress table is recomputed from the stage tables
(a stage is a `## 段 N:` section). The research document loses the items'
sections through drop-review-item.py. Both files are rewritten under one
lock, so two sessions marking items at the same time do not lose each
other's edits.
"""
import fcntl
import os
import re
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))


def mark_plan(path, items):
    text = open(path, encoding="utf-8").read()
    for item in items:
        pattern = re.compile(rf"^(\| {re.escape(item)} \|.*\| )⬜( \|)$", re.M)
        text, n = pattern.subn(r"\1✅\2", text)
        if n != 1:
            already = re.search(rf"^\| {re.escape(item)} \|.*\| ✅ \|$", text, re.M)
            sys.exit(f"{item}: {'already ✅' if already else 'no ⬜ row'} in {path}")
    done = {}
    stage = None
    for line in text.split("\n"):
        heading = re.match(r"^## 段 (\d+)", line)
        if heading:
            stage = heading.group(1)
            done.setdefault(stage, 0)
        elif line.startswith("## "):
            stage = None
        elif stage and re.match(r"^\| (?:SR|SC|SD|SE)-\d+ \|.*\| ✅ \|$", line):
            done[stage] += 1
    out = []
    for line in text.split("\n"):
        row = re.match(r"^\| (\d+) \| ([^|]+) \| (\d+) \| \d+ \|$", line)
        if row and row.group(1) in done:
            line = f"| {row.group(1)} | {row.group(2)} | {row.group(3)} | {done[row.group(1)]} |"
        elif re.match(r"^\| 計 \| \| \d+ \| \d+ \|$", line):
            line = re.sub(r"\| \d+ \|$", f"| {sum(done.values())} |", line)
        out.append(line)
    open(path, "w", encoding="utf-8").write("\n".join(out))
    return sum(done.values())


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    plan, research, items = sys.argv[1], sys.argv[2], sys.argv[3:]
    with open(os.path.join(tempfile.gettempdir(), "rag-mark-review-fixed.lock"), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        done = mark_plan(plan, items)
        subprocess.run(
            [sys.executable, "-P", os.path.join(HERE, "drop-review-item.py"), research, *items],
            check=True,
        )
    print(f"marked {' '.join(items)}; {done} done in the plan")


if __name__ == "__main__":
    main()
