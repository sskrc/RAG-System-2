# デザインの頁 (Claude Design のような作業場) (2026-11-23)

方針は [design-workspace-2026-11-23.md](../plan/open/design-workspace-2026-11-23.md)、調査は [design-workspace-2026-11-23.md](../research/open/design-workspace-2026-11-23.md)。段ごとに足していく。

## D1 版の系統

- `update_simulation` が出す版の出来事 (`simulation`) に、元の版の id `source` を入れた (`chat/harness/src/simulation.rs` の `save_simulation_page`)。id は会話の置き場が引いた行の id で、取り込みの後もエンジンの id (`file_…`) のまま (`server_ports.rs` の `shown`)。だから元の版の出来事の `id` と同じ綴りになる。
- 画面は `SimulationRef.source` として読む (`chatStreamEvents.ts` の `simulationOf`)。
- 確かめ: cargo `ai-harness simulation` 5 本 (新しい版は `source` を持ち、新しいページは持たない)・vitest `chatStreamEvents` 21 本。
