# dev・demo・lan を最新にし、demo に形式の見本を入れた (2026-12-07)

利用者の指示 (12-07): 「実装が終わったら dev, demo, lan コンテナを新しくし、demo コンテナに集めたサンプルを今そうなっているように分類して入れる」。
demo はログインなしの公開なので、見本は再配布できるものだけを入れると利用者が決めた (ライセンスが不明・独自の許諾のものは入れない)。

## 入れた版

| | 前 | 後 | 流した回 |
| --- | --- | --- | --- |
| dev (`rag-system-dev`) | 12-05 02:36 のビルド | `dd5429ff` | `./async-setup.sh --dev rag-dev.toml` 1 回 (6 分 50 秒、終了コード 0) |
| demo (`rag-system-demo`) | `0096f1a9` (12-02) | `dd5429ff` | `./async-setup.sh rag-demo.toml` 4 回目で通った (5 分 57 秒) |
| lan (`rag-system-lan`) | 12-02 00:44 のビルド | `dd5429ff` | `./async-setup.sh rag-lan.toml` 3 回目で通った (5 分 52 秒) |

## DB

- 12-02 から `ai_chat_sessions` に列 `writable_places` が増えた (`0fbb97d7`)。dev は 12-05 に合わせ済み (`dev-update-2026-12-05.md`)。
- demo と lan は、サービスを止めて SQLite の backup で `metadata.db.bak-align-2026-12-07` に控え、先に写しで試してから、使い捨ての台本で組み直した
  (比べ方はバックエンドの `schema_objects`/`normalize_ddl` と同じ。表を別名にする → 今の定義で作る → 共通の列を写す → 古い表を消す → 索引を作り直す)。
  違いはどちらも `table ai_chat_sessions` の 1 つだけ。組み直した後の違いは 0、`foreign_key_check` は空、`integrity_check` は ok。行は demo 5 → 5、lan 0 → 0。
  `system_config.db` の違いは 0。
- DB を先に変えたので、インストールが通るまで古いバイナリが新しい DB を断って起動を繰り返した (demo は約 25 分、公開の画面も止まっていた)。

## 途中で切れた件

- 本番の形のインストールが、画面のビルドの途中で `lxc exec` の切断 (`websocket: close 1006`) で止まった。demo 3 回・lan 2 回。
  ホストの空きが約 1 GB まで落ちたときに切れる。調べたことは research `lxd-exec-drop-under-memory-pressure-2026-12-07.md`、直し方の判断は user-actions の U43。
- 通すために、片方のコンテナを止めて空きを作った: demo のときは lan を止め、lan のときは demo を止めた (どちらも GPU を付けていない)。
  インストーラと設定は変えていない。ビルド済みの段は次の回で飛ばされるので、lan の 2 回目以降は画面だけを作った。
- インストーラは `systemd-run --user` の一時ユニットで流した (Claude Code がメモリ不足でアイドル中の裏のコマンドを止めるため)。

## demo の形式の見本

- 見本集 `~/preview-samples-all-2026-12-07/` (research `format-samples-collection-2026-12-07.md`) から、再配布できるものだけを
  demo の `Samples/形式の見本/<拡張子>/` (共有の拡張子の別の形式は `<拡張子>/<形式>/`) に、アプリのアップロードの API (`POST /api/fs/fs/upload`) で入れた。
  1711 ファイル・約 1.0 GB・拡張子のフォルダ 1526。直下に `README.md` と、置いた見本ごとの出どころとライセンスの `見本の一覧.tsv` (1602 行)。
- 選び方: 今回集めた分は台帳のライセンスの欄 (CC0・PD・MIT・BSD・Apache・GPL/LGPL・MPL・CC-BY など、または自作)。以前の見本 618 個は、
  出どころを調べた表 `manifests/00-existing.licence.tsv` で `yes` のもの (515 が yes、11 が no、92 が不明)。リポジトリの試験データと自作の見本は入れた。
  形式の単位で 1763 のうち 1593 を入れ、170 は入れていない (主な理由: ライセンスが不明 (多くは昔の曲の保存庫・ライセンス表記の無いリポジトリ)・Nokia の評価用の許諾・個人使用限定の DLS・非営利の許諾)。
- アップロードの後、demo の `rag-backend` は再起動 0 回。出ている ERROR は、珍しい画像形式の写真の解析とプレビューの失敗 (ファイルごと) だけ。
  索引の処理 (埋め込み・文字起こしほか) は AI-Router (dev と共有) で裏で進む。

## 確かめたこと

- 3 つとも `rag-backend`・`rag-index-worker`・`caddy` が active。demo の `/api/fs/system/version` は `dd5429ff` (dirty なし)、
  `https://demo.rag-system.reach-world.net/` は 200、`/api/fs/ai/chat/capabilities` の AI-Router は `up`。新しいバイナリの起動後の journal に
  スキーマの不一致は無い。lan は 18:21 (インストールの合間) に変換器の cgroup を作れない ERROR が 1 回出たが、18:30 の起動の後は出ていない。
- dev・lan はログインありなので画面は見ていない。demo の見本を画面で開いてのプレビューの確認はしていない (user-actions の U34・U38)。

## 残したもの

- 控え: demo と lan の `/srv/rag-data/metadata/metadata.db.bak-align-2026-12-07`。
- 使い捨ての台本 (`align.py` と schema の写し) はコンテナから消した。
