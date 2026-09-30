# 監査 段 17: ビューア (2026-09-30)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/open/project-audit-fixes-remaining-2026-09-28.md) の段 17。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## PA-264 (low): pcapng の末尾に短いブロックが 1 つあると、ファイル全体が開けない

pcapng の読み込みは、ブロックの長さが 12 以上・4 の倍数・ファイルに収まることしか見ていなかった。長さ 12 の EPB / IDB (ヘッダと末尾の長さだけ) がファイルの最後にあると、固定の欄を読むところで DataView の範囲外になり、RangeError でそれまでの正常なパケットも含めて全体が開けなかった。ファイルの途中なら、次のブロックのヘッダを欄として読んだ作り物のパケットができた。

| 何を変えたか | どこ |
| --- | --- |
| 固定の欄を読むブロック (SHB 28・IDB 20・EPB 32・SPB 16・旧 PB 32) の最小の長さを表にし、それより短いブロックはそこで打ち切る (`truncated = 'cut'`、それまでのパケットは残る) | `Viewers/Specialized/pcap/capture.ts` |

### 確認

- vitest: 正常なパケット 2 つの後に長さ 12 の EPB・IDB・SPB・旧 PB を置いたファイル (末尾と途中の両方) で、2 パケットと `cut` になる (`pcap/__tests__/capture.test.ts`)。直す前の capture.ts では、このテストが RangeError で落ちることも確かめた。pcap のテスト 54 件が通る。eslint・tsc (該当ファイル) は 0 件。
