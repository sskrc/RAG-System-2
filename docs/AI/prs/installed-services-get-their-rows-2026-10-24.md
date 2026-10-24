# あとから入れた AI サービスは、保存済みの表にも既定の行が付く (2026-10-24)

方針は [chat-features-2026-10-22.md](../plan/done/chat-features-2026-10-22.md) の S・F・U (Kokoro と分離はサーバーに含めて、入れれば設定まで済む)。

## 起きたこと

dev に新しいバージョンを入れたとき、`rag-kokoro`・`rag-separator` のユニットは動き、重みも入ったのに、
`GET /api/fs/ai/speech/engine` は `{"available":false,"voices":[]}` で、設定画面にも読み上げ・分離の行が出なかった。

- 設定の優先は「セットアップの既定 < 保存した設定 < 明示した env」。
- dev は、以前に管理者が表を保存していた (Anthropic の行を足したとき)。保存した表は、そのとき入っていたサービス
  (ollama・whisper・yomitoku・face・clip) の行だけを持つ。
- 既定の表 (`AI_INSTALLED_SERVICES` が決める) は、保存した表に隠れて効かない。あとから入れた kokoro・separator は行が無く、
  「行が無いサービスは仕事を受けない」(AR-40) ので、読み上げも分離も無かった。

## 直したこと

- `Environment::resolve(&saved)` を足し、保存した表と `settings_store`・設定の保存 (`api/config.rs`) の両方がこれを通す。
  保存した表に行が無い**入れたサービス**は、既定の行を足す。足さないのは次の 2 つ。
  - 管理者が表から外したサービス。新しい設定 `ai_services_declined` (env `AI_SERVICES_DECLINED`) に名前を持つ。
  - 運用者が env (`AI_ENDPOINTS`) に表を書いたとき。その表は書いたとおりに使う。
- `SettingsStore::save` が、表が**変わる**保存のときに、外れたサービスを `ai_services_declined` に書く。
  表が変わらない保存 (別の設定だけの保存) は、表について何も言わない。画面は全部の設定を送り返すので、
  送られた `ai_services_declined` は読まず、表が決める。
- 用途の割り当て (`ai_assignments`) は手を入れていない。読み上げ・分離は、空なら受けられる最初の行を使う
  (`AiAssignments::rows_for`)。行が付けば「使わない」のままにならない。
- 設定の表に `AI_SERVICES_DECLINED`、`docs/settings-reference.toml`、`settings.generated.ts` を足した。
- ついでに、K2 の試験の `eprintln!` が `logging` の番人を落としていたのを `tracing::info!` にした。

## 試験

- `a_service_installed_after_the_table_was_saved_gets_its_row` (settings.rs): 行の補い・外したサービス・env の表・既定。
- `a_service_installed_later_is_offered_and_one_taken_out_stays_out` (settings_store.rs): 保存の流れ全体。
- `cargo clippy --workspace --all-targets -- -D warnings` は 0 件。`cargo test --workspace --lib` は環境の既知の 2 件
  (`child::a_child_cannot_read_the_workers_environment`・`pdftotext_and_soffice…`) と `converter_sandbox` の 1 件だけが落ちる。
- `scripts/check-settings-registry.sh` は全部 OK。

## 別件

管理者用の `GET /api/fs/config` は `ai_endpoints` の `api_key` を伏せずに返す (`Settings` をそのまま返している。
伏せるのはセットアップの画面 `redacted()` だけ)。管理者の画面の保存は伏せた値では往復できない (空は「変えない」ではなく空) ので、
伏せるなら `or_configured` を保存の側に通す必要がある。判断は別に要る。dev の確認結果は
[device-verification-pending-2026-10-13.md](../research/open/device-verification-pending-2026-10-13.md) に書く。
