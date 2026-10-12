#!/usr/bin/env python3
"""Remove fixed items (### SR-n / SC-n / SD-n / SE-n / PA-n sections) from an audit document.

    scripts/drop-review-item.py <document.md> SR-12 [SR-13 ...]

A section runs from its `### <ID> ` heading to the line before the next
`### ` or `## ` heading, so dropping the last item of a severity section never
eats the following `## <severity>` heading. Afterwards the count column of the
`## 件数` table and the "未修正は N 件" line are recomputed from the headings
that are left, and the severity sections are cross-checked against the table.
security-review-2026-10-12.md also counts its 要確認 (needs_validation) section
the same way as the severities.
"""
import re
import sys

SEVERITIES = ("critical", "high", "medium", "low", "要確認")


def drop(lines, item):
    start = next((i for i, line in enumerate(lines) if line.startswith(f"### {item} ")), None)
    if start is None:
        sys.exit(f"{item}: no '### {item} ' heading")
    end = start + 1
    while end < len(lines) and not lines[end].startswith(("### ", "## ")):
        end += 1
    return lines[:start] + lines[end:]


def count_by_severity(lines):
    counts = {sev: 0 for sev in SEVERITIES}
    current = None
    for line in lines:
        heading = re.match(r"^## (\w+)\s*$", line)
        if heading:
            current = heading.group(1) if heading.group(1) in counts else None
        elif current and line.startswith("### "):
            counts[current] += 1
    return counts


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    path, items = sys.argv[1], sys.argv[2:]
    lines = open(path, encoding="utf-8").read().split("\n")
    for item in items:
        lines = drop(lines, item)
    counts = count_by_severity(lines)
    total = sum(counts.values())
    out = []
    for line in lines:
        row = re.match(rf"^\| ({'|'.join(SEVERITIES)}) \| \d+ \|(.*)$", line)
        if row:
            line = f"| {row.group(1)} | {counts[row.group(1)]} |{row.group(2)}"
        line = re.sub(r"未修正は \d+ 件", f"未修正は {total} 件", line)
        out.append(line)
    open(path, "w", encoding="utf-8").write("\n".join(out))
    print(f"dropped {' '.join(items)}; left {total} ({', '.join(f'{k} {v}' for k, v in counts.items())})")


if __name__ == "__main__":
    main()
