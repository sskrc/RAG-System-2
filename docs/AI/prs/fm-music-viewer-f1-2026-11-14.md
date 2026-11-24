# FM 音源ビューア F1: 拡張子の表に FM 音源の kind を足した (2026-11-14)

方針: [fm-music-viewer-2026-11-14.md](../plan/done/fm-music-viewer-2026-11-14.md) の F1 (§4・§10.1 の 1・§10.2 の 8)。調査: [fm-music-viewer-2026-11-14.md](../research/done/fm-music-viewer-2026-11-14.md)。
**F2d のレビューで直した (2026-11-14)**: `.m2` は Macaulay2 のソースの拡張子でもあり、専有 (`fmMusic`) にすると、そのテキストが FM ビューアで開けなくなった (下の「競合なし」の見落とし)。`m2` と `mz` を `fmMusicShared` に移した ([fm-music-viewer-f2d-2026-11-14.md](fm-music-viewer-f2d-2026-11-14.md))。下の表と数は F1 のときのまま。
バックエンドと ui-kit には触れていません。Release・タグも作っていません。**ビューアはまだ無い** (F2 以降) ので、画面の挙動は変わりません (アイコンだけが変わる)。

## 足したもの

| ファイル | 内容 |
| --- | --- |
| `apps/frontend-web/src/utils/fileExtensions.ts` | kind `fmMusic` (専有・32 拡張子) と `fmMusicShared` (共有・3 拡張子) |
| `apps/frontend-web/src/utils/fileUtils.ts` | `isFmMusicFile` (`fmMusic` か `fmMusicShared`。名前だけで答える) |
| `apps/frontend-web/src/components/FileExplorer/Components/fileIconRules.ts` | 2 つの kind を、トラッカーと同じ `FileAudio` の行に足した |
| 試験 | `utils/__tests__/fileExtensions.test.ts` (6 件)・`Components/__tests__/fileIconRules.test.ts` (1 件)・`Viewers/__tests__/registry.test.ts` (2 件) |

### `fmMusic` (専有。ほかの kind が持たない拡張子)

| 系統 | 拡張子 |
| --- | --- |
| PMD | `m2` `mz` `m26` `m86` |
| FMP | `opi` `ovi` `ozi` |
| レジスタのログ | `vgm` `vgz` `s98` `gym` `dro` `xgm` |
| MSX | `kss` `mgs` `mpk` `mbm` `opx` |
| ゲーム機・計算機 | `nsf` `nsfe` `hes` `gbs` `spc` `ay` `sap` |
| MNDRV・NRTDRV (F9) | `mnd` `nrd` |
| Furnace (F10) | `fur` |
| 音色ファイル (F11) | `opm` `tfi` `dmp` `y12` |

### `fmMusicShared` (共有。中身で見分けてから claim する拡張子)

`m` (MATLAB・Objective-C のテキストでもある)・`mdx` (Markdown + JSX でもある)・`syx` (DX7 以外の MIDI の SysEx でもある)。
この段では**種類と拡張子の登録まで**です。中身の判定 (`sniff`) は書いていません。表に入れただけではレジストリの行が無いので、これらは今までどおり (`.m`・`.mdx` はテキストか内容判定のフォールバック、`.syx` は 16 進) で開きます (試験で固定)。

## claim しなかったもの (方針の §4・§10.2 の 8 と、実物の確認)

| 拡張子 | 理由 |
| --- | --- |
| `.pmd` | MikuMikuDance のモデル。`pmx` の kind が持ち、バックエンドも `application/x-mmd-model` を持つ (`media_types.rs`) |
| `.pps` | Office の `office` が持つ。PMD の `.pps` は付属のデータ |
| `.imf` | `trackerAudio` (libopenmpt) が持つ。id Software の IMF にはヘッダの署名が無い |
| `.dmf` | `trackerAudio` (X-Tracker) が持つ。F10 で両方の行に `sniff` を持たせるまで claim しない |
| `.bgm` | 汎用の名前。F7 で MSX の判定を `sniff` にできるか確かめるまで claim しない |
| `.ppc` `.p86` `.pzi` `.pvi` `.pdx` `.mwi` `.owi` `.pwi` | 曲が名前で指す付属のデータ (§3.6)。単体で開く要が無い |
| `.ins` `.bnk` | AdLib・MIDI の音色など他の形式でも使う (付属のバンクの決め) |
| `.mub` `.muc` | MUCOM88 は対象にしない (§10.1 の 7)。`.muc` は MML のテキスト |

## 実物との突き合わせ

- **既存の kind の拡張子は変わっていない**: `git diff` は `fileExtensions.ts` の追加だけ (削除 0 行)。足した 35 個の拡張子はどの既存の kind にも無い (試験が `kindsOf` で「この 2 つの kind だけ」を確かめる)。
- `ROM_SYSTEMS` との重なりは 0 (`gbs` も `ROM_SYSTEMS` に無い)。`SERVER_THUMBNAIL_EXTENSIONS` にも無い。
- バックエンド `media_types::FORMATS` に、足した 35 個の拡張子の行は無い (grep。`pmd` だけが MMD の行としてある)。**`FORMATS` は足していません** (F12)。サーバーの表と突き合わせる既存の番人 (`serverThumbnailExtensions.test.ts` ほか) は通ります。
- アイコンの試験 (「全 kind の全拡張子にアイコンがある」) が新しい kind も見張る。

## 判断したこと

- **`isFmMusicFile` は共有の拡張子も含む**。ビューアの行は `extensions: fromKinds('fmMusic', 'fmMusicShared')`・`test: isFmMusicFile`・`sniff: { extensions: [共有の拡張子], test }` と書ける (レジストリは `sniff.extensions` に当たる名前だけ中身を見る)。専有の名前は中身を見ずに取る。
- **アイコンは共有の拡張子も `FileAudio`**。名前だけで決まるので、MATLAB の `.m` にも音のアイコンが付く。`.abc` (`abcScore`、Alembic でもある) が音楽のアイコンを持つのと同じ扱い。気になるなら、共有の kind だけを `plainText` の行より後ろにする手がある (そうすると PMD の `.m` がテキストのアイコンになる)。
- **F9・F10・F11 の拡張子も、この 1 回で足した** (§10.1 の 1 の「段ごとに表を直さない」)。その段が「行わない」になったら、その段が自分の拡張子 (`mnd nrd` / `fur` / `opm tfi dmp y12`) を表から外す。`.dmp` は Windows のクラッシュダンプでもあるが、今は他の kind に無く方針が専有と決めたので claim した。

## 検証

`~/rag-s2-verify` (作業ツリーの写し) で実行。

| コマンド | 結果 |
| --- | --- |
| `tsc -b` | 通過 |
| `eslint .` | 0 エラー (103 警告は `any` の既存の警告で、触っていないファイル。触った 6 ファイルを絞って流しても新しい警告は無い) |
| `vitest run --configLoader runner` | **231 ファイル・1,874 件通過・1 skip** (F1 の前は 1,865 件。足した試験は 9 件: 表 6・アイコン 1・レジストリ 2)。`unusedExports` も通る (`isFmMusicFile` は試験が使う) |
| `vite build` (`--max-old-space-size=7000`) | 通過 (1 分 15 秒) |
| `python3 -m unittest discover -s scripts/tests` | 112 件通過 (1 skip) |
| `scripts/check-shell.sh` (shellcheck は scratchpad の venv) | OK |
| `LC_ALL=C scripts/check-settings-registry.sh` | OK |
| `scripts/check-doc-links.py` | 676 ファイル・壊れたリンク 0 |
| `scripts/check-code-doc-refs.py` | OK |
| `assets-dist.py verify` (manifest 全部)・`vendor-packages.py check` | OK |
| `cargo test` | 実施せず (バックエンドに触れていない) |

### 変異 (写しの上で 1 つずつ入れ、3 つの試験ファイル 48 件を流して、元に戻した)

| 変異 | 落ちた試験 |
| --- | --- |
| 専有に `pmd` を足す | 4 件 (一覧・重複・claim しないもの・レジストリ) |
| 専有から `vgm` を消す | 2 件 (一覧・アイコン) |
| 専有にトラッカーの `xm` を足す (他の kind と重複) | 5 件 |
| 付属のバンク `ppc` を足す | 2 件 |
| `.m` を共有から専有に動かす | 2 件 |
| `isFmMusicFile` を常に false にする | 1 件 |
| アイコンの行から `fmMusicShared` を外す | 2 件 (「全拡張子にアイコン」の既存の試験を含む) |

7 変異とも落ち、戻したあとは 48 件通過。

## F2d に送ること

- `sniff` の実装: `.m` (PMD の構造)・`.mdx` (MXDRV のヘッダ、F6)・`.syx` (DX7、F11)。`Registry.tsx` の行は `extensions: fromKinds('fmMusic', 'fmMusicShared')`・`test: utils.isFmMusicFile`・`sniff: { extensions: FILE_KIND_EXTENSIONS.fmMusicShared, test }` の形。
- `registry.test.ts` の「FM 音源の拡張子は `fm-music` の id のレジストリ行以外に取られない」は、行の id を `fm-music` にすればそのまま通る。別の id にするなら試験を直す。「`.m`・`.mdx`・`.syx` が内容がテキストなら `none`」は、`sniff` が通らない入力で `none` になる限り通る。
- `.dmf` は F10 で、X-Tracker (`trackerAudio`) の行にも `sniff` を持たせてから足す。`.bgm` は F7。

## F12 に送ること

- `media_types::FORMATS` に、claim した拡張子の行を足す (`convert()` は付けない)。専有・共有の別は `fmMusic` と `fmMusicShared`。F9〜F11 が「行わない」になった拡張子は足さない。
