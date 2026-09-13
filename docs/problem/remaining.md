# 残課題 (2026-09-12、09-13 更新)

これまでの個別監査 (VFS / AI・RAG / コード構造 / セキュリティ / フロントエンド) のうち、
**コードと突き合わせて実際に未対応と確認できたものだけ**を 1 本にまとめたもの。
元の監査文書はすべて削除済み。

運用: **1 件直すごとに**該当セクションを**この文書から削除する** (2026-09-13 変更。要約はコミットメッセージに残す)。
部分完了は見出しを `[~]` にして残作業だけに本文を縮める。⏸ は理由付きの保留。
検証環境は `rag-system-dev` (`/mnt/rag`、DB は 2026-09-12 に新スキーマで再作成済み)。

| 節 | 項目 | 由来 |
| --- | --- | --- |
| [VFS](#vfs) | 1〜4 (残 4) | `vfs-fsevent-audit.md` ほか (削除済み) |
| [AI / RAG](#ai--rag) | 5〜8 (残 5・8) | `AI.md` (削除済み) |
| [コード構造](#コード構造) | 9〜11 | `code-structure-audit.md` (削除済み) |
| [セキュリティ](#セキュリティ) | 12〜22 (残 12・17) | `audit-remaining-2026-09-10.md` (削除済み) |
| [バックエンド構造](#バックエンド構造) | 23〜26 (残 25・26) | 同上 |
| [フロントエンド構造](#フロントエンド構造) | 27〜28 (残 28) | 同上 |
| [フロントエンド設計](#フロントエンド設計) | 33〜35 | `frontend.md` (2026-09-13 に統合・削除) |

★ = 影響が大きいもの。別枠で [whole-repo-audit-2026-09-12.md](whole-repo-audit-2026-09-12.md)
(2026-09-12 の全体監査で新規に見つかった 21 項目) がある。
`frontend.md` (フロントの設計判断と未着手項目) は 2026-09-13 に未実装分を下の
「フロントエンド設計」節へ移して削除した。

---

## VFS

`vfs-fsevent-audit.md` / `vfs-fsevent-coverage.md` / `vfs-sqlite-busy.md` の指摘は
2026-09-12 に実装・検証済み（commit `dc7433c`, `b87e638`）のため元文書は削除した。
ここには**実装後も残っている問題だけ**を書く。

---

## [~] 4. 共有 writer の待ちを踏まえた書き込みハンドラの整理

SQLite の書き込み接続を `Database::writer()` の 1 本にしたことで
`SQLITE_BUSY_SNAPSHOT` は消えたが、代わりに**長いトランザクションが他の書き手を
Mutex で待たせる**。`photo_store` のスキャン時 upsert 群や顔クラスタのマージが走っている間、
FUSE のメタデータ書き込み (= マウント全体) がその分待つ。逆も同じ。

**済み (2026-09-13)**: 待ち時間の計測を入れた。`Database::writer()` は取得待ちを
log2 バケットのヒストグラムに記録し、`GET /system/stats` の `database.writer_wait` が
acquisitions / total / max と p50・p90・p99 (バケット上限値) を返す。
単発で 500ms 以上待った場合は WARN ログを出す。

**残り**: その数字を見てから決める部分 — `api/` からストアを同期で呼ぶ 82 箇所のうち
書き込みが重いものを `spawn_blocking` に寄せる、大きなトランザクションを分割する。
2026-09-12 の計測 (create→unlink p99 ≈ 3〜9 ms) では問題になっていないが、
**写真の大量スキャンと同時には測っていない**。

- 検証: 数千枚の写真スキャン中に FUSE の `unlink` p99 と `database.writer_wait` を並べて見る。

---

## 仕様として確定した制限（問題としては扱わない）

- `RENAME_EXCHANGE` / `RENAME_WHITEOUT` は `EINVAL`。
- `setlk(F_OFD_SETLKW)` はヘルパースレッドで待つ。待機中に呼び出し側が死んでも、ロックが
  空くまでスレッドは残る（取得後すぐ解放される）。
- FUSE 監査キュー（65536 件）が溢れた分はドロップして計数・警告する。
- FUSE 書き込み中のサイズは 1 秒間隔でしか inode 行に反映されない（getattr / lookup /
  flush / fsync / release では強制反映）。Web の一覧表示だけ最大 1 秒遅れる。
- ディレクトリ移動・同名移動では RAG を再インデックスしない (`rag_repath` で名前とパスだけ直す)。

## 回帰確認（dev、修正前は 100% 失敗 / 22 回目で EIO だったもの）

```bash
cd /mnt/rag && rm -rf _t && mkdir _t && cd _t && git init -q repo \
  && (cd repo && touch a && git add . && git -c user.email=t@t -c user.name=t commit -qm i) \
  && git clone -q /mnt/rag/_t/repo c1 && echo "clone OK"
python3 - <<'PY'
import os, time
lat = []; eio = 0
for i in range(300):
    p = f"f{i}"; open(p, "wb").write(b"x")
    t = time.perf_counter()
    try: os.unlink(p)
    except OSError: eio += 1; continue
    lat.append((time.perf_counter() - t) * 1000)
lat.sort(); print(f"eio={eio} p99={lat[int(len(lat)*0.99)-1]:.2f}ms")
PY
cd / && rm -rf /mnt/rag/_t
```

---

## AI / RAG

`AI.md`(AI/RAG パイプライン監査、2026-09-07)の 9 項目は 2026-09-12 にコードと突き合わせて
全件妥当と判定し、1・4・3・5・2・6・9b を修正・検証済み(commit `566189e`〜`153e19a`:
tool メッセージの本文 7 重複、チャンク重複の退化、同期 SQLite ループ、日本語 lexical、
boolean 候補増幅、variant 埋め込み重複、埋め込みサーバー失敗時の CLI フォールバック)のため
元文書は削除した。ここには**未着手のものだけ**を書く。

## [~] 5. 内容が変わっていない再インデックスで GPU 段をやり直す

**済み (2026-09-13)**: リネーム・移動は `rag_index` ではなく `rag_repath` を積むようになった。
ファイル名は `build_path_only_unit` が作る `metadata` ユニット 1 個だけが持ち、
[`unit_embedding_text`](../../apps/backend-rs/src/workers/rag_index_worker/qdrant.rs#L27) も
各ユニットの `search_text` も名前を含まない。したがってリネームは Qdrant の
`set_payload` + そのユニット 1 個の再埋め込みで済み、whisper とフレームキャプションは走らない。
拡張子が変わったときだけは取り込みパイプラインの選択が変わるので従来どおり再インデックスする。

**残り (方向 b)**: 内容が変わっていない再インデックス全般 (イベント取りこぼしの再処理など) では、
[`persist_media_transcription`](../../apps/backend-rs/src/workers/rag_index_worker/units.rs#L853) が
保存した文字起こしを読み戻さず whisper をやり直す。フレームキャプションも同じ。

- 前提として要る変更: 現状 `media_metadata_event_worker` は `FileModified` で
  `media_transcriptions` 行を消さない (消すのは削除・非メディア化のときだけ)。
  blob と inode は 1:1 で**内容を上書きしても uuid は変わらない**ため、無条件に読み戻すと
  古い文字起こしを再利用してしまう。先に「内容が変わったら文字起こしを無効化する」経路が要る。
- 方向: 上を入れたうえで、再インデックス時に
  [`get_transcription_by_uuid`](../../apps/backend-rs/src/stores/media_metadata.rs#L261) と
  既存フレームキャプション payload を読み戻し、GPU 段を飛ばす。

## [~] 8. 既定値・しきい値の調整余地 (モデル / score_threshold)

**済み (2026-09-13)**: `AI_OLLAMA_NUM_CTX=auto` が常に最大値 32,768 を要求していたのを、
名前どおり `/api/show` の `model_info.<arch>.context_length` からモデル自身の
コンテキスト長を読み、`AI_OLLAMA_NUM_CTX_MIN`〜`MAX` にクランプする実装にした
(読めなければ従来どおり最大値)。

**残り (実機材と実データでの判断が要る)**:

- ビジョン既定 `llava:7b` ([`ai_chat/mod.rs:44`](../../apps/backend-rs/src/ai_chat/mod.rs#L44)、
  [`rag_index_worker/config.rs:19`](../../apps/backend-rs/src/workers/rag_index_worker/config.rs#L19)、
  `app_config.rs`、`bootstrap/setup.rs`) は日本語キャプションの品質が低い。
  [`select_caption_model`](../../apps/backend-rs/src/workers/rag_index_worker/ollama.rs#L221) は
  差し替え対応済みなので `qwen2.5-vl:7b` 等へ既定を寄せる価値があるが、既定を変えると
  全環境で新しいモデルの pull が要るのでユーザー判断。
- Qdrant に `score_threshold` が無く常に `limit` 件返る。加点(
  [`+0.18` 等](../../apps/backend-rs/src/ai_chat/rag_search.rs#L1082))は手調整の定数で dense_score
  0〜1 の中では大きい。閾値と軽量 cross-encoder リランカの検討余地。実データで
  効果を測らないと閾値は決められない。

---

## コード構造

`code-structure-audit.md`(過長ファイル / 可読性 / ディレクトリ構成、2026-09-10)の 23 項目は
2026-09-12 にコードと突き合わせて全件妥当と判定し、全件対応済み(commit `1c665f0`〜`5843ffb`)
のため元文書は削除した。主な成果は `process_ingestion` 979 行 → 167 行、
最大 Rust ファイル 6,475 → 3,905 行、`shares.rs` のテスト 0 → 5 件、git 追跡サイズ
**441.5MB → 94.3MB**(`git ls-tree -r -l` 実測)。ここには**実装後も残っているものだけ**を書く。

## [-] ⏸ 10. 140 桁超の行が 1,337 行(インラインスタイル由来)

> ⏸ 2026-09-13: 本文どおり「長さそのものを目的に着手しない」。33 のビューア段階移行と同時に処理する。

`Dashboard.tsx` 103 行 / `VensimPreview.tsx` 91 行 / `UnifiedConfigForm.tsx` 89 行ほか。
監査 E-6 で原因を確認済みで、長い行に `style={{` を含む割合は **60〜84%**。
つまりこれは独立した問題ではなく `style={{}}` 3,585 箇所の見え方。

**先に決着がついていること(蒸し返さない)**:

- **インラインスタイルの全面 CSS 化はやらないと決めてある**(2026-09-10 の第 2 巡、下の
  [フロントエンド設計](#フロントエンド設計) 節の「決着済みの判断」/ [[component-class-vocabulary]])。`padding` の上書き 50 箇所は 3 段階が drift したのではなく
  最初から場当たりで、段階を決めて当てるとボタン約 50 個を目視でしか検証できない。
  ビューア 28 個のアイコンボタンはダーク固定の段階移行と同時にやるべき。
  2026-09-12 の監査(E-5)が同じ提案を再掲したが、判断は理由ごと有効と再確認した
- 代わりに**共有クラス語彙の趣旨(形 = コンポーネントの同一性)に当てはまる塊だけ**を
  処理した。ビューアの全面ステータスパネルを `.viewer-status`
  (+ `--stacked` / `--padded` / `--overlay`)に集約し 28 箇所を置換。
  ダーク固定由来の `#1e1e2e` 直書きが 55 → 28 に減っている
- `flex: 1`(34 回)のような **1 プロパティの繰り返しはクラス化しない**。
  ユーティリティクラス層の新設になり、現行の設計判断と別物になる
- **Prettier / `max-len` の導入も採らない**。どちらも未導入で(確認済み)、今から入れると
  フロント全体が再フォーマットされ `git blame` が潰れる

- 方向: 残りはビューアのダーク固定を解除する段階移行と同時に片付ける。
  長さそのものを目的に着手しない。

## [-] ⏸ 11. `.git` が 404MB のまま(履歴の書き換えが未実施)

> ⏸ 2026-09-13: 破壊的操作で全 clone の再取得が要るため**ユーザーの実行判断待ち**。手順は
> [`scripts/git-history-prune.sh`](../../scripts/git-history-prune.sh) に固めた (`analyze` は読み取り専用、`execute <dir>` は
> 新規 clone 上で `git filter-repo` を走らせ push はしない)。`analyze` の実測: emulatorjs 294.6MB / ruffle 27.7MB /
> viwer/dist 8.8MB / EXIF.gif 22.1MB、履歴の blob 合計 519MB のうち 353MB が落ちる。

監査 F-3 で emulatorjs(295MB / 227 ファイル)と ruffle(28MB / 5 ファイル)を
[`scripts/web-assets-dist.sh`](../../scripts/web-assets-dist.sh) の GitHub Releases 配布へ移し、
`viwer/dist/` の生成 HTML 9.2MB と `EXIF.gif` 17MB も処理した結果、
**追跡サイズは 441.5MB → 94.3MB** になった。ただし `.git` 自体は **404MB**で、
これらは履歴に残っている。新規クローンは今もその全量を引く。

- 影響: 実害はクローン時間とディスクのみ。動作には影響しない
- 方向: `git filter-repo` で `apps/frontend-web/public/emulatorjs/`、
  `apps/frontend-web/public/libs/ruffle/`、`viwer/dist/`、`docs/assets/EXIF.gif` の
  旧 blob を落とす。**全 clone の再取得が必要**になる破壊的操作なので、
  他マシン(192.168.5.4 の Pascal 機など)での作業が無いタイミングを選ぶこと
- 前提: 配布物の往復は検証済み(実ディレクトリを退避 → `ensure` で再取得 →
  `diff -rq` が `.dist-release` マーカー以外完全一致)。リリースタグは
  `web-assets-20260912`


---

## セキュリティ

`audit-2026-09-06.md` / `audit-2026-09-07.md` の未完了項目を集めた
`audit-remaining-2026-09-10.md` は、2026-09-12 にコードと突き合わせて
**実際に未対応のものだけ**をここへ統合し、元文書は削除した。
削除の内訳は末尾の 本節末尾の「統合時に落とした項目」 を参照。
項目番号の括弧内は元レポートの番号 (`B-n` = 09-07 の新規発見、それ以外 = 09-06)。

## [~] 12. 内部トークン: AI ノード用と backend ワーカー用でトークンが同じ ★ (B-1)

重要度: 中 (2026-09-13 に公開経路からの悪用は塞いだ。残りは AI ノード侵害時の被害範囲)。

**済み**: Caddy の公開サイトが全リバースプロキシで `header_up -X-Internal-Token` /
`-X-User-ID` / `-X-User-Is-Admin` を剥がすようになり、`auth_middleware` の内部トークン分岐は
`util::internal_caller_check` で「プロキシ経由 (`X-Forwarded-*` / `Forwarded` を持つ)」と
「ループバック / プライベート帯 / CGNAT 以外のピア」を 403 で拒否する。
つまり `curl -H 'X-Internal-Token: ...' -H 'X-User-ID: 0' https://<app>/api/fs/files` は通らない。

2026-09-13 に dev で実測: Caddy 経由で `X-Internal-Token` + `X-User-ID: 0` を付けた
`/api/fs/user/info` は、Caddy の剥がし前でもバックエンドのガードで **403**、
剥がした後は素の未認証扱いで **401**。同じトークンをループバックから直接出せば **200** のまま
(ワーカーは動く)。アプリ本体と公開共有経路も通常どおり応答する。

**残り**: 同じ `FS_INTERNAL_API_TOKEN` が AI ゲートウェイ・分離 AI ノード・各ワーカーに配られており、
内部トークンを持つ呼び出し元は `X-User-ID` を自由に指定できる (指定しなければ `0` = 事実上の
スーパーユーザー)。プライベート網の中からは今も有効なので、**AI ノード 1 台の侵害 =
全ユーザーのファイルへの管理者アクセス**のままである。

- 方向: AI ノード向けトークン (`FS_AI_INTERNAL_API_TOKEN` など) を分け、そちらでは
  `X-User-ID` の指定を許さず uid 0 にも落とさない。
- 前提として要る変更: ai-worker は現在 `X-User-ID` を一切送らず、暗黙の uid 0 で
  [`GET /config`](../../apps/backend-rs/src/api/config.rs#L170) (admin 必須) を読んでいる
  ([`ai_worker_common.backend_headers`](../../apps/ai-worker/ai_worker_common.py#L175) に
  `user_id` を渡す呼び出し元は 0 箇所)。AI トークン用に「設定読み取りだけ許す」経路が要る。
  `rag_index_worker` は明示的に `X-User-ID: 0` を送っている
  ([`backend.rs:76`](../../apps/backend-rs/src/workers/rag_index_worker/backend.rs#L76))。

## [~] 17. フロントの推移依存に残る既知脆弱性 (B-11 / 8-3)

重要度: 低。**Rust 側は 2026-09-13 に完了** — `cargo audit` を導入し、修正版のある脆弱性を 0 件にした
(crossbeam-epoch 0.9.21 / quinn-proto 0.11.17 へ更新、`sevenz-rust` 0.6 → 維持されている
`sevenz-rust2` 0.22 へ移行)。修正版の無い 2 件だけ理由付きで
[`apps/backend-rs/.cargo/audit.toml`](../../apps/backend-rs/.cargo/audit.toml) に除外してあり、
CI の cargo audit ジョブは失敗扱い (新規混入を止める)。

**残り**: `pnpm audit --prod` が critical 1 / high 50 / moderate 42 / low 7。
実行時依存の直接更新 (axios / js-yaml / mermaid) は済んでいて、残りは
monaco-editor → dompurify、webtorrent → ws / engine.io といった**推移依存**なので、
親パッケージが上がるまで下がらない。

- 方向: 親パッケージの更新を待つか、`pnpm.overrides` で個別に上書きして動作確認する。
  後者はビューア (Monaco / WebTorrent) の実機確認とセットでないと判断できない。
  CI の pnpm audit ジョブは当面 `continue-on-error: true` のまま。

---

## 実機確認が残っている修正

09-06 で修正したが動作を実機で見ていないもの。コードの問題ではなく**確認作業**。

- [ ] **5-8** WOPI ハンドラの共有 (`share_`) 経路 — パスワード付き共有を Collabora で開く / 長時間編集の保存
- [ ] **7-1** X3D プレビューの iframe sandbox 化 — 外部テクスチャ付き X3D で表示確認
- [ ] **8-4** systemd ハードニング — 次回 `async-setup.sh` 実行後にサービス起動を確認
      (**8-5 の Caddy セキュリティヘッダは 2026-09-13 に dev で確認済み**: `X-Content-Type-Options` /
      `Referrer-Policy` / `X-Frame-Options` / `Permissions-Policy` が応答に乗っている)
- [ ] **5-5** セッション Cookie の期限・世代 — デプロイ直後の全員再ログインを確認
- [ ] **ミラー同期** — 2 プール 1 グループの構成で FUSE 越しに `cp` し、両プールに同じ実体が
      できること / 片方を消しても読めること。ユニットテスト (`rebuild_worker`) は実ファイルで
      同期関数を確認済みだが、実マウントでのイベント発火は見ていない
- 運用メモ: 新しい秘密 `FS_SHARE_COOKIE_SECRET` は次回セットアップで自動生成される。
  それまでは共有 / 公開ページのパスワード Cookie がバックエンド再起動で失効する (WARN ログで通知)。

---

## バックエンド構造

## [ ] 25. ロギングが手書き JSON の `eprintln!` / `println!` (計 217 箇所) (3-5 / 9-4)

`eprintln!` 147 + `println!` 70。対して `tracing` のマクロ利用は **8 箇所**
(09-10 時点は 392 箇所 / tracing 7 箇所)。
`tracing` / `tracing-subscriber` は依存に入っており、`rag_index_worker` の `main` では
`tracing_subscriber::fmt()` を初期化までしているのに、そのワーカー自身も `eprintln!` で書いている。

- 方向: `tracing-subscriber` の JSON フォーマッタに寄せれば
  手書きの `serde_json::json!({"level": ...})` を全廃できる。
  `system.rs` / `main.rs` に残る `println!` デバッグ出力もこれで解消する。

## [~] 26. 環境変数の直接読み取りが 164 箇所 (3-7)

レジストリのずれ (旧「併せて」の半分) は 2026-09-13 に解消し CI で検査するようにした
(下記)。**残っているのは Rust 側の読み方**だけ。

`QDRANT_URL` / `FS_INTERNAL_API_TOKEN` などを複数箇所で個別に `std::env::var`。
`OnceLock` でキャッシュしている例
([`api/util.rs`](../../apps/backend-rs/src/api/util.rs) `physical_storage_acl_bypass_enabled`)
と毎回 `environ` を線形探索している例 (`trace_enabled()` はチャットのイベントごとに呼ばれる) が混在している。

- 残作業: 起動時に 1 回パースして `ApiState` に載せ、ハンドラ/ワーカーからは
  そこを見る。`std::env::var` が残ってよいのは起動前 (`main` / `*_from_env`) だけにする。
- 済 (2026-09-13): `settings_table` と実装のずれを 0 にし、
  [`scripts/check-settings-registry.sh`](../../scripts/check-settings-registry.sh) を
  CI (`ci.yml` の `registry` ジョブ) で回すようにした。検査は
  (a) コードが読む env 名 ⊆ 表 ∪ 許可リスト、(b) 表 ⊆ 参照される名前、
  (c) 名前を静的に決められない呼び出しが許可リストで説明済みか、の 3 方向。
  読み出しヘルパ (`env_string` / `env_usize` / `get_oidc_param` など 15 個) は
  決め打ちせず実コードから導出する。表に載せない名前は
  [`scripts/settings-registry-allow.txt`](../../scripts/settings-registry-allow.txt) に理由付きで置く。

---

## フロントエンド構造

## [~] 28. 巨大コンポーネントの残り (3-11)

09-10 時点の 3 つは `FullPreviewOverlay.tsx` **3,848 → 2,037 行 / useState 21**、
`FileExplorer.tsx` **3,017 → 2,753 行 / useState 44 → 37** (上の 9、`utils/useSidebarFileDetails.ts`)、
`PhotoExplorer.tsx` **2,552 → 1,949 行 / useState 45 → 34**
(`utils/useGalleryZoom.ts` / `PhotoFilterBar.tsx`) まで縮んだ。3,000 行超は 0 のまま。
ただしこの表は 09-10 に挙げた 3 つだけを追っていたので、同じくらい大きいのに載っていない
ファイルが 2 つある (2026-09-13 実測): [`AIChat.tsx`](../../apps/frontend-web/src/components/AIChat/AIChat.tsx)
**2,875 行 / useState 12**、[`PeopleWorkspace.tsx`](../../apps/frontend-web/src/components/Photos/PeopleWorkspace.tsx)
**2,591 行 / useState 25**。前者は状態ではなく JSX とロジックが長い型。

| ファイル | 行数 | useState | useRef |
| --- | --- | --- | --- |
| [`FileExplorer.tsx`](../../apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx) | 2,753 | 37 | 38 |
| [`PhotoExplorer.tsx`](../../apps/frontend-web/src/components/Photos/PhotoExplorer.tsx) | 1,949 | 34 | 13 |

### `PhotoExplorer.tsx` のクラスタ分析 (2026-09-13、44 useState / 14 useRef を全件分類)

切り出し済みは**ギャラリー拡大**
([`utils/useGalleryZoom.ts`](../../apps/frontend-web/src/components/Photos/utils/useGalleryZoom.ts)、
状態 3 + 約 200 行) と**絞り込み**
([`PhotoFilterBar.tsx`](../../apps/frontend-web/src/components/Photos/PhotoFilterBar.tsx)、502 行) の 2 つ。
前者は他クラスタとの結合が `activeFocusPerson` 1 つ
(`<main ref={galleryScrollRef}>` が人物詳細と通常ギャラリーで別ノードになるため、
リスナーの貼り直しに要る) しかなく、外から読まれるのが倍率 1 つだけだったため最初に切った。

後者 (2026-09-13) は予告どおり**フックではなくコンポーネント**として出した。13 状態のうち
`PhotoFilterBar` に閉じられたのは表示だけの 2 つ (`personPickerOpen` / `cameraInputFocused`
と、ピッカーの外クリック effect) で、**残り 11 は親に残した**:

- 値 9 つ (`query` / `camera` / `aiSearch` / `dateFrom` / `dateTo` / `gpsBounds` /
  `selectedPersonIds` / `personMatch` / `selectedClusterId`) は `buildAssetSearchPayload` ・
  `assetFilterSnapshot` (SSE 差分の再判定) ・ `photoEventQuery` (購読スコープ) が同じ値を読む。
  9 本の useState を `PhotoFilterValues` 1 つにまとめ、`values` + `onChange(patch)` の 2 prop で渡す
  (親側は分割代入で個々の名前に戻すので、依存配列の粒度は前と同じ)。
- `cameraOptions` は親の初期ロードと SSE (`scan_completed` / `asset_changed` / `asset_deleted`) が
  更新するので prop。子に移すと検索タブを開くまで `/cameras` を叩かなくなり、挙動が変わる。
- `mapPickerOpen` は `<MapAreaPicker>` が `<main>` の外 (親のレイアウト) に居るため親。子に移すと
  タブを離れるたびにモーダルが unmount され、再オープン時に `/places` を取り直す。

結果: props 9 個 / 親の useState 44 → 34 / 行数 2,345 → 1,949。残りは結合の少ない順:

| クラスタ | 状態 | 規模 | 他クラスタへの依存 |
| --- | --- | --- | --- |
| 重複削除 | `duplicateDeleteGroup` / `duplicateKeepIds` / `duplicateDeleting` | 約 55 行 | `deleteDuplicateSelection` 1 関数の中だけで similar / assets / people / error に触る。小さいが素直 |
| ライトボックス | `detail` / `previewAsset` / `previewItems` / `regeneratingPreviewIds` (+ 履歴 ref 3) | 約 370 行 | popstate 復元 effect が people / nav と深く絡む |
| 人物・顔 | `people` / `clusters` / `personAssets` / `activePersonId` / `activeClusterId` / `personNameDraft` / `personNameSaving` / `personMerge*` ほか (13) | 約 500 行 | nav / selection / lightbox / assets |
| 資産読み込み + ページング | `assets` / `assetTotalCount` / `loading` / `loadingMoreAssets` / `hasMoreAssets` (+ ref 5) | 約 140 行 | 絞り込みのペイロード生成と一体で、分けると往復が増える |
| SSE (`handlePhotoEvents`) | ref 2 | 約 175 行 | assets / people / lightbox / similar / filters / nav の**全部**。依存配列 15。切らない |
| 選択 | `photoSelectionMode` / `selectedPhotoIds` | — | ジェスチャ層は `usePhotoMultiSelect.ts` に切り出し済み。残っているのは store だけ |
| `error` | 1 本 | — | 書き込み 19 箇所の共通シンク。単独では切れない |

- 次の 1 手: 残るうち素直に切れるのは**重複削除** (状態 3 / 約 55 行) だけで、利得も 55 行と小さい。
  **人物・顔** (13 状態 / 約 500 行) は nav・ライトボックス・資産読み込みと相互に呼び合うので、
  「人物詳細を別ビューにする」再設計を伴わないと、切っても親子の往復が増えるだけになる。
  1,949 行 / 34 useState は「クラスタ分割で減らせる分はほぼ出し切った」水準と見ている
  (残る 34 の内訳: 人物・顔 12 / 資産とページング 5 / ライトボックス 4 / 重複削除 3 / 選択 3 /
  絞り込みの親側 3 / タブとナビ 2 / `similarGroups` と `error` 2)。
- `FileExplorer.tsx` 側は 9 で挙げた塊を出し切ったので、次に切るなら
  プレビュー / アップロード / URL 履歴のいずれかを改めて分析してから。

---

## フロントエンド設計

`frontend.md` (`frontend-progress.md` / `frontend-followup.md` / `frontend-remaining.md` /
`frontend-style-audit.md` を 2026-09-10 に統合したもの) を 2026-09-13 にコードと突き合わせ、
着手可能だったもの — 理由の消えた eslint-disable 8 件、react-hooks の警告 56 件、z-index の
第 2 の帯 — を修正 (commit `f42279b` / `06de005` / `eb8d514`) したうえで削除した。
ここには**未実装のもの**と、**意図的に見送った判断とその理由** (再監査で蒸し返さないため) を残す。

**到達点 (実測 2026-09-13)**: `pnpm lint` 0 error / 260 warning (全て `no-explicit-any`、baseline 55 ファイル内) ・ `pnpm test` 24 files /
375 tests 全パス ・ 外部 CDN 実行時依存 0 (EmulatorJS だけは 2026-09-13 まで実行時に
`cdn.emulatorjs.org` を読んでいた。`public/emulator.html` を vendoring 済みの
`public/emulatorjs/` に向け、ライブラリ自身が持つ CDN 経路 2 つも同ファイルで遮断した) ・
`/api/` リテラル / `axios` 直 import / 生 `fetch` 0
(ESLint で禁止) ・ 未定義トークン参照 / 未定義 `className` / 潰れたホバー 0 (テストで固定) ・
`style={{` 3,586 対 `className=` 735 ・ 3,000 行超のコンポーネントは 0 (上の 28)。

**退行を止めている機構 (消さないこと)** — 新しい指摘を入れるときは、まずこの表のどれかで
機械的に捕まえられないかを見る:

| 機構 | 守っている不変条件 |
|---|---|
| `theme/__tests__/tokens.test.ts` | 全 `var(--x)` に書き手がいる / 両テーマが同じ集合を宣言 / 宣言した色は必ず参照される / 二重宣言なし / `--z-*` に同値なし・宣言順が昇順 |
| `theme/__tests__/contrast.test.ts` | 文字と背景のトークン組み合わせのコントラスト (両テーマ、半透明は下地に合成して計算) |
| `theme/__tests__/styleConventions.test.ts` | インラインがクラスの `:hover` を潰していない / `className` に定義がある / パーサ健全性 (JSX を TS のパーサで読む。正規表現版は「該当 0 件」と偽報告した) |
| `locales/__tests__/translationKeys.test.ts` | 静的キーの en/ja 存在と両 catalog の一致 |
| `Viewers/__tests__/registry.test.ts` | 拡張子索引が旧来の線形走査と全既知拡張子で一致 (宣言漏れの検出) |
| `config/__tests__/externalServices.test.ts` | `FS_EXTERNAL_SERVICES` の正規化: `services` 無し (旧設定 / バックエンド既定) は全 on、明示 `false` だけ off、master off が常に勝つ。外部送信の宛先はこの 1 モジュールに集約 (設定画面の「外部送信が発生する機能」と `MediaInfoSheet` の OSM 埋め込みも同じスイッチ) |
| `Viewers/__tests__/iframeSandbox.test.ts` | 全 `<iframe>` に `sandbox` があるか、直前行に `no-sandbox:` の理由がある / 理由付き 5 ファイルを明示列挙 (PDF 3: Chrome は sandbox 属性のある frame で内蔵ビューアを起動しない — Chrome 139 で実測 / Collabora / scratch-gui) / 両方付きは不許可 |
| `utils/__tests__/fileExtensions.test.ts` | 拡張子表の重複・大文字混じり・ビューア間の競合一覧 (インラインスナップショット) |
| `preview-runtime/__tests__/reactEntry.test.ts` | 自己ホスト React エントリの re-export 列挙漏れ |
| `eslint.config.js` | `/api/` リテラル禁止 / `axios` 直 import 禁止 / 生 `fetch` 禁止 (`src/lib/api/**` のみ除外) / `react-hooks` 3 ルールと Unused eslint-disable は `error` / `react-refresh/only-export-components` は `error` (context は `<Name>Context.ts` + `<Name>Provider.tsx` に分ける) / `no-explicit-any` は `eslint.any-baseline.json` (55 ファイル) の**外**で `error` — 締めるときは baseline から消す、足すのは禁止 |

**決着済みの判断 (蒸し返さない)**:

- **`style={{}}` 3,586 箇所の全面 CSS 化と寸法トークン (`--radius-*` / `--font-size-*`) は採らない**。
  「インラインでは表現できない」機能的な理由がある部分 (ホバー・フォーカス・モーダル外枠) は
  片付いており、残りはレイアウト値で、CSS へ移す利得が小さいわりに全画面の再検証が要る。
  **トークンだけ先に足すのも採らない** — `--space-*` 6 個は 7 回しか使われず (全部ユーティリティ
  クラス内、`--space-xl` / `--space-2xl` は 0 回) 使われないトークンが増えるだけ。
  `NestedModalShell` 化で減ったのは 55 箇所、`.viewer-status` 集約で 9 箇所と「自然に減る分」は小さい。
  共有クラス語彙の趣旨 (形 = コンポーネントの同一性) に当てはまる塊だけを処理する (上の 10)。
- **`ui-primary-action` / `ui-secondary-action` の `padding` 上書き約 50 箇所の一括吸収は採らない**。
  値は 23〜25 種に散っていて 3 段階が drift したのではなく最初から場当たり。sm/md/lg を当てるのは
  約 50 個のボタンを目視でしか検証できない変更。背景が状態を表す呼び出し側には
  `.ui-secondary-action` の `--action-bg` の継ぎ目がある ([[component-class-vocabulary]])。
- **`index.css` の自作ユーティリティ 23 クラス (計 95 回使用) の存廃は上の判断に従う**。
  先に消すと移行先が無いままインラインが増える。使用 0 の 6 クラスは削除済み。
- **z-index の局所値 (0〜130、`ExplorerToolbar` のドロップダウン 1000、`Sidebar` ユーザーメニュー
  1100、ドラッグゴースト 1200、モバイル詳細シート 2000) はトークン化しない**。同じ stacking
  context 内の前後関係でグローバルな層ではない。`#root` が `position: fixed` なのでアプリ全体が
  1 つの stacking context で、`document.body` へのポータル (ビューア / モーダル / `FileContextMenu`)
  は番号に関係なく常に上。ドロワー帯は `--z-floating-toolbar` 800 / `--z-drawer-backdrop` 900 /
  `--z-drawer` 950 (`--z-viewer` 1000 の下)。`.animate-fade` に `forwards` を戻さないこと —
  `to` の `translateY(0)` が残ると containing block になり fixed 子が箱に閉じ込められる
  ([[z-index-bands-and-containing-blocks]])。ESLint で数値 `zIndex` を一律禁止すると正当な用法まで巻き込む。
- **固定色のまま残すもの** (ユーザーコンテンツの上に乗るため、テーマに追従させてはいけない):
  `Dashboard/StorageTreemap.tsx` (彩度の高い矩形の上のラベル) / `Sidebar/SidebarPreview.tsx`
  (メディアサムネの上の再生アイコン) / `Photos/PhotoMap.tsx`・`MapAreaPicker.tsx` (地図タイルを
  filter で暗くした自己完結スキン) / `FileExplorer/utils/ocrRegions.ts` (スキャン画像の上の OCR
  領域配色) / `.file-grid-media-badge` / `.file-list-swipe-delete`。`--text-on-accent` と `--*-solid`
  は**両テーマで白文字が乗る前提**の値 (既存ユーザー = ダーク固定で使ってきた全員の見た目を
  変えずに light を足すため)。
- **実ブラウザでホバーを測るときは `CSS.forcePseudoState` を使わない** — `getComputedStyle` に
  反映されず、死んでいるホバーも生きているように見える。`Input.dispatchMouseEvent` で実際に
  ポインタを動かす。プローブは 1 つずつ表示 (`.modal-backdrop` がマウスを奪う)、隠す →
  `scrollIntoView` → 測るの順、実行ごとにランダムポート + 使い捨てプロファイル、テーマ切替後は
  500ms 待つ ([[video-player-gestures-and-cdp-harness]])。

## [-] ⏸ 33. ビューア 89 ファイルのダーク固定 (段階移行の途中)

> ⏸ 2026-09-13: ビューアごとの目視 (CDP) 確認を伴う段階移行で、1 ビューアずつ別タスクとして進める。
> 本セッションではコード変更なし。

ビューア内の色リテラル約 1,400 箇所はもともと全部ダーク前提。`data-theme` は `:root` 限定にせず
**任意の深さでマッチ**するので、[`FullPreviewOverlay.tsx:1511`](../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx#L1511)
と [`:1711`](../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx#L1711) の
コンテナに `data-theme="dark"` を付けるだけで部分木のトークンがダーク側に再解決され、light でも
破綻しない。写真 / 動画 / 3D / コードのキャンバスがダークなのは Google Photos や VS Code と同じ慣習。

- 手順: ビューアを 1 つトークン化 → そのビューアが `data-theme="dark"` の外に出せるか確認、を繰り返す。
  全ビューアが移行し終わった時点で `FullPreviewOverlay` の 2 箇所の属性を外す。
- **移行と同時にやる残件** (今切り離すともう一度触ることになる):
  - 正方形アイコンボタン残 18〜28 箇所 (数え方で変わる。寸法 18〜56px・角丸 4/6/8/50%/999px)。
    テーマ移行済みのクローム部分だけ `.ui-icon-button--framed` / `--round` に寄せてある
  - レンジスライダー 3 箇所の `outline: 'none'` (`MMDPreview.tsx:527` / `VerticalResetSlider.tsx:27` /
    `MidiDAWPlayer.tsx:1827`。`::-webkit-slider-thumb` まで書く必要がある)
  - ホバー反応が無い `<button>` 244 / 415 (着手前 263)。残りはダーク固定ビューア内が大半
  - 上の 10 の 140 桁超の行 (長い行の 60〜84% が `style={{`)

## [-] ⏸ 34. パレット: dark の `--accent-solid` が白文字で 4.19:1

> ⏸ 2026-09-13: 本文どおり「単独では動かさない」。パレット全体の見直し時に扱う。

dark の `--accent-solid` (#6366f1) は `--on-solid` の白文字で **4.19:1** (4.5 未満)。色を変えると
既存ユーザーのボタンの見た目が変わるため、**下げずに実測値を閾値として `contrast.test.ts` に
記録**してある (該当ペアの `min: 4`)。

- 方向: パレット全体の見直しとして扱う。単独では動かさない。

## [-] ⏸ 35. 実機で見ていないフロントの修正

> ⏸ 2026-09-13: 本番は authentik SSO の後ろでヘッドレスからログインできず、この環境からは実施不能。
> 実インスタンスで確認できる人の作業。

型・lint・テスト・`pnpm build` (LXD コンテナ内)・headless Chrome での部分検証までは通っているが、
実インスタンスで描画を見ていない。本番は authentik SSO の後ろにあり、ヘッドレスからログイン
できないため、コンポーネント単体を esbuild で iife バンドルして CDP で見る方式を採っている。

- [ ] 共有リンクでの 13 ビューアの実機動作 (psd / xcf / xbm / xpm / netpbm / dds / tga / torrent /
      url / x3d / sqlite / mmd / font)。特に **mmd は共有時にサブディレクトリのテクスチャを解決
      できない** (share の children 一覧は inode を返さず、ディレクトリに uuid も無いため再帰不可)。
      **共有フォルダ直下のテクスチャのみ解決する縮退動作**にしてある
- [ ] 共有リンクでの `.ipynb` (`useFileUrls()` 経由に修正済み)
- [ ] light テーマの実描画: サイドバー / ダッシュボード / 写真ビュー / AIChat。モーダル・ボタン・
      ステータス配色・外観セクション・トークン一覧は CDP で両テーマ確認済み
- [ ] z-index 修正 (commit `eb8d514`) のモバイル幅での確認: 写真ビューで選択ツールバーを出した
      状態でドロワーを開き、ツールバーがスクリムの下に沈むこと / エクスプローラのモバイル詳細
      シートが画面全体を覆うこと / ドラッグゴーストが指の位置に出ること。合成ページでの
      `document.elementFromPoint` 確認までは済み、実インスタンスは未確認
- [ ] react-hooks 修正 (commit `06de005`、37 ファイル) のブラウザでの実行時確認。
      lint / tsc / vitest と 2 視点の反証レビューまでで、実際に開いて動かしてはいない。
      特に `PrivateAppShell` の photos タブ無効時の URL 修復 (戻るボタンで `/photos` に来る経路)

---

## 統合時に落とした項目

`audit-remaining-2026-09-10.md` の未対応項目のうち、2026-09-12 にコードを確認して
**既に解消していた**もの。参照されても困らないよう理由ごと残す。

| 元番号 | 09-10 の記述 | 2026-09-12 の実態 |
| --- | --- | --- |
| B-9 | ai-worker の `GET /api/ai/status` だけトークン不要 | `require_internal_token` を呼ぶようになった ([main.py:406](../../apps/ai-worker/main.py#L406))。`/api/ai/device-status` も同じハンドラで保護されている |
| 7-2 | TSX ライブプレビューが esm.sh から React を読み込む | `vite.config.ts` の `tsxPreviewRuntimePlugin` が `react` / `react-dom` / `lucide-react` を自ホストの `/libs/tsx-preview` へバンドルする。`esm.sh` の参照は 0 件 |
| 3-9 | フロントエンドの自動テストが 0 件 | vitest が **22 ファイル / 310 ケース**。回していないのは別問題 (上の 30) |
| 3-12 | API クライアント層がない | `src/lib/api/`(client / paths / errors)が整備済み。生 `fetch` は `client.ts` 内の 1 箇所のみで、ESLint の `error` ルールが新規混入を止めている |
| 3-6 | 巨大ファイル (`rag_index_worker.rs` 6,321 行 / `photo_store.rs` 5,824 行 / `photos.rs` 5,347 行) | いずれも分割済み。最大は `api/shares.rs` 3,905 行。上の「コード構造」節に対応記録あり |
| 4-1 | 約 362MB のバイナリ資産が git 追跡下 | 追跡サイズ **441.5MB → 94.3MB**。履歴に残っている分は上の 11 (`.git` が 404MB のまま) |
