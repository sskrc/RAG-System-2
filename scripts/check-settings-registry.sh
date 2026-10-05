#!/usr/bin/env bash
# 設定レジストリ (async-setup.sh の settings_table) と実装のずれを検査する。
#
#   scripts/check-settings-registry.sh [-v]
#
# 検査する点:
#   (a) コードが読むのに表にない  -> ./async-setup.sh settings に出ず TOML で設定できない
#   (b) 表にあるのに誰も参照しない -> 生成 env ファイルに書かれるだけの死んだ設定
#   (c) 静的に env 名を決められない呼び出し (文字列結合など) を黙って見逃していないか
#   (e) 読む側の env ファイルに書かれない -> 表にあっても設定が効かない
#       (Rust のバイナリは backend.env = 書き込み先 b、ai-worker は ai-worker.env = a)
#   (f) 利用者向けの文書 (README / docs/*.md / rag-deploy.toml.example) が、表にも
#       実装にも無い設定名を案内している
#
# 表に載らないのが正しい名前 (テスト専用 / systemd や OS が渡す / ライブラリが読む等) は
# scripts/settings-registry-allow.txt に理由付きで書く。
#
# 読み出し側のヘルパ関数名は決め打ちにせず実コードから導出する
# (scripts/settings-registry-scan.awk)。
#
# 依存は bash / awk / grep / sed / find だけ (CI の registry ジョブで回す)。
set -uo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
setup_sh="$root/async-setup.sh"
scan_awk="$root/scripts/settings-registry-scan.awk"
allow_file="$root/scripts/settings-registry-allow.txt"
rust_src="$root/apps/backend-rs/src"
py_src="$root/apps/ai-worker"

verbose=false
case "${1:-}" in
  -v|--verbose) verbose=true ;;
  -h|--help) sed -n '2,21p' "$0"; exit 0 ;;
  "") ;;
  *) printf 'unknown argument: %s\n' "$1" >&2; exit 2 ;;
esac

for f in "$setup_sh" "$scan_awk"; do
  [[ -f "$f" ]] || { printf 'not found: %s\n' "$f" >&2; exit 2; }
done

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# ---------------------------------------------------------------- 対象ファイル
find "$rust_src" -type f -name '*.rs' | sort >"$tmp/rust-files"
find "$py_src" -type f -name '*.py' -not -path '*/__pycache__/*' | sort >"$tmp/py-files"

# ------------------------------------------ 1. `const X: &str = "ENV_NAME"` を集める
# env 名を定数で持つ流儀 (ENV_OIDC_ISSUER_URL / WHISPER_BIN_ENV) があるので、
# 呼び出し側で定数名を値に解決できるようにしておく。
grep -hoE '(const|static)[[:space:]]+[A-Z][A-Z0-9_]*[[:space:]]*:[^=]*=[[:space:]]*"[^"]*"' \
  $(cat "$tmp/rust-files") 2>/dev/null |
  sed -E 's/^(const|static)[[:space:]]+([A-Z][A-Z0-9_]*).*"([^"]*)"$/\2\t\3/' |
  awk -F'\t' '$2 ~ /^[A-Z][A-Z0-9_]+$/ && $2 ~ /_/ { print }' | sort -u >"$tmp/consts-raw"
# 同名で値が食い違う定数 (cfg 切り替え) は解決しない
cut -f1 "$tmp/consts-raw" | uniq -d >"$tmp/consts-ambiguous"
grep -vwFf "$tmp/consts-ambiguous" "$tmp/consts-raw" 2>/dev/null >"$tmp/consts" ||
  cp "$tmp/consts-raw" "$tmp/consts"

# -------------------------------------------------- 2. env ヘルパ関数を導出する
: >"$tmp/helpers"
for _ in 1 2 3 4 5 6; do
  awk -v MODE=helpers -v SRCLANG=rs -v KNOWN="$tmp/helpers" -v CONSTS="$tmp/consts" -f "$scan_awk" \
    $(cat "$tmp/rust-files") >"$tmp/helpers-raw"
  grep '^H	' "$tmp/helpers-raw" | cut -f2 | sort -u >"$tmp/helpers-next"
  # `use crate::common::env::env_opt_out as env_flag_enabled;` の別名も同じヘルパ
  # (見落とすと AI_YTDLP_ALLOW_PRIVATE_URLS のように読み手が見えなくなる)。
  grep -hoE '\b[a-z_][a-z0-9_]*[[:space:]]+as[[:space:]]+[a-z_][a-z0-9_]*' \
    $(cat "$tmp/rust-files") 2>/dev/null |
    awk 'NR == FNR { known[$1] = 1; next } ($1 in known) { print $3 }' \
      "$tmp/helpers-next" - >>"$tmp/helpers-next"
  sort -u -o "$tmp/helpers-next" "$tmp/helpers-next"
  cmp -s "$tmp/helpers" "$tmp/helpers-next" && break
  mv "$tmp/helpers-next" "$tmp/helpers"
done

# ------------------------------------------------- 3. コードが読む env 名を集める
awk -v MODE=extract -v SRCLANG=rs -v KNOWN="$tmp/helpers" -v CONSTS="$tmp/consts" -f "$scan_awk" \
  $(cat "$tmp/rust-files") >"$tmp/rust-scan"
awk -v MODE=extract -v SRCLANG=py -f "$scan_awk" $(cat "$tmp/py-files") >"$tmp/py-scan"

grep '^N	' "$tmp/rust-scan" | cut -f2,3 | sed "s#	$root/#	#" | sort -u >"$tmp/read-rust"
grep '^N	' "$tmp/py-scan" | cut -f2,3 | sed "s#	$root/#	#" | sort -u >"$tmp/read-py"
grep -h '^U	' "$tmp/rust-scan" "$tmp/py-scan" | cut -f2 | sed "s#^$root/##" | sort -u >"$tmp/unresolved"
grep -hc '^F	' "$tmp/rust-scan" >"$tmp/forward-count"

# `*_ENV` / `ENV_*` という名前で env 名を持つ定数は、呼び出し側が match 式や
# 局所変数を経由していて静的に追えなくても「読んでいる」とみなす。
while IFS="$(printf '\t')" read -r cname cvalue; do
  case "$cname" in
    *_ENV|ENV_*) ;;
    *) continue ;;
  esac
  loc="$(grep -nE "(const|static)[[:space:]]+${cname}[[:space:]]*:" $(cat "$tmp/rust-files") |
    head -1 | sed "s#^$root/##" | cut -d: -f1,2)"
  printf '%s\t%s\n' "$cvalue" "${loc:-const $cname}" >>"$tmp/read-rust"
done <"$tmp/consts"
sort -u -o "$tmp/read-rust" "$tmp/read-rust"

cut -f1 "$tmp/read-rust" >"$tmp/read-names"
cut -f1 "$tmp/read-py" >>"$tmp/read-names"
sort -u -o "$tmp/read-names" "$tmp/read-names"

# ------------------------------------------------- 4. settings_table の名前を取る
sed -n '/^settings_table() {/,/^}$/p' "$setup_sh" >"$tmp/table-block"
awk -F'|' 'NF >= 4 && $1 ~ /^[A-Z][A-Z0-9_]*$/ { print $1 "\t" $2 }' "$tmp/table-block" \
  | sort -u >"$tmp/table-rows"
cut -f1 "$tmp/table-rows" | sort -u >"$tmp/table-names"
awk -F'\t' '$2 !~ /x/ { print $1 }' "$tmp/table-rows" | sort -u >"$tmp/table-names-live"
if [[ ! -s "$tmp/table-names" ]]; then
  printf 'settings_table を async-setup.sh から読めませんでした\n' >&2
  exit 2
fi
# ------------------------------------------------------------ 5. 許可リスト
: >"$tmp/allow-names"
: >"$tmp/allow-dynamic"
: >"$tmp/allow-doc-stale"
: >"$tmp/allow-setup-time"
: >"$tmp/allow-env-exempt"
if [[ -f "$allow_file" ]]; then
  sed 's/#.*//' "$allow_file" | awk 'NF { print $1 "\t" $2 "\t" $3 }' >"$tmp/allow-raw"
  awk -F'\t' '$1 == "@dynamic" { print $2 }' "$tmp/allow-raw" | sort -u >"$tmp/allow-dynamic"
  awk -F'\t' '$1 == "@doc-stale" { print $2 "\t" $3 }' "$tmp/allow-raw" | sort -u >"$tmp/allow-doc-stale"
  awk -F'\t' '$1 == "@setup-time" { print $2 }' "$tmp/allow-raw" | sort -u >"$tmp/allow-setup-time"
  awk -F'\t' '$1 == "@env-exempt" { print $2 }' "$tmp/allow-raw" | sort -u >"$tmp/allow-env-exempt"
  awk -F'\t' '$1 !~ /^@/ { print $1 }' "$tmp/allow-raw" | sort -u >"$tmp/allow-names"
fi

# ------------------------------------------------------------------ 6. 突き合わせ
comm -23 "$tmp/read-names" "$tmp/table-names" >"$tmp/unregistered-all"
comm -23 "$tmp/unregistered-all" "$tmp/allow-names" >"$tmp/unregistered"

# (b) 表にあるがコードが読まないもの。async-setup.sh 本体 / scripts / apps の
# どこかに名前が出ていれば (シェルや生成ファイルが消費する設定) 説明済みとみなす。
# 大文字トークンを 1 回で全部集めて集合演算する (--include に依存しない)。
find "$root/scripts" "$rust_src" "$py_src" "$root/apps/frontend-web/src" -type f \
  \( -name '*.sh' -o -name '*.py' -o -name '*.rs' -o -name '*.ts' -o -name '*.tsx' \
     -o -name '*.toml' -o -name '*.service' -o -name '*.json' -o -name '*.yml' \) \
  -not -path '*/__pycache__/*' >"$tmp/consumer-files"
# settings_table の行は「名前の欄」だけ落とす (既定値や説明での $OTHER 参照は残す)
awk '/^[A-Z][A-Z0-9_]*\|/ { sub(/^[A-Z][A-Z0-9_]*\|/, "|"); } { print }' \
  "$setup_sh" >"$tmp/setup-minus-names"
{
  xargs -r grep -ohE '[A-Z][A-Z0-9_]{2,}' <"$tmp/consumer-files" 2>/dev/null
  grep -ohE '[A-Z][A-Z0-9_]{2,}' "$tmp/setup-minus-names"
} | sort -u >"$tmp/consumer-tokens"
comm -23 "$tmp/table-names-live" "$tmp/read-names" >"$tmp/unread-candidates"
comm -23 "$tmp/unread-candidates" "$tmp/consumer-tokens" >"$tmp/unread"

# 許可リストの整合性
comm -12 "$tmp/allow-names" "$tmp/table-names" >"$tmp/allow-in-table"
comm -23 "$tmp/allow-names" "$tmp/read-names" >"$tmp/allow-unused"

# (c) 静的に解決できなかった呼び出し
: >"$tmp/unresolved-unexplained"
while IFS= read -r loc; do
  [[ -n "$loc" ]] || continue
  grep -qx -- "${loc%:*}" "$tmp/allow-dynamic" 2>/dev/null && continue
  printf '%s\n' "$loc" >>"$tmp/unresolved-unexplained"
done <"$tmp/unresolved"

# (e) 読む側の env ファイルに書かれるか (PA-295・PA-248)。Rust のバイナリ
# (fs / rag_index_worker / whisper_service / llama-native-launcher) はどれも
# EnvironmentFile=/etc/rag-system/backend.env で起動し、ai-worker の 3 サービスは
# ai-worker.env で起動する。表の書き込み先に b / a が無い名前は、TOML に書いても
# その env ファイルに載らず、コードは既定値のまま動く。
# 書き込み先の文字のほかに、write_backend_env / write_ai_env が名前を直に書く行
# (RAG_DATA_DIR・FS_OIDC_* など) も「書かれる」に数える。
env_writer_literals() {
  sed -n "/^$1() {/,/^}/p" "$setup_sh" |
    grep -oE "(printf '|^|env_line )[A-Z][A-Z0-9_]*( |=)" |
    sed "s/^printf '//; s/^env_line //; s/[ =]\$//"
}
{
  awk -F'\t' '$2 ~ /b/ { print $1 }' "$tmp/table-rows"
  env_writer_literals write_backend_env
} | sort -u >"$tmp/written-backend"
{
  awk -F'\t' '$2 ~ /a/ { print $1 }' "$tmp/table-rows"
  env_writer_literals write_ai_env
} | sort -u >"$tmp/written-ai"
# セットアップ中にコンテナの環境で走るスクリプト (@setup-time) はサービスではないので
# env ファイルとは突き合わせない。わざと env ファイルに書かない読み手は @env-exempt。
cut -f1 "$tmp/read-rust" | sort -u | comm -23 - "$tmp/written-backend" |
  comm -23 - "$tmp/allow-names" | comm -23 - "$tmp/allow-env-exempt" >"$tmp/unwritten-rust"
awk -F'\t' 'NR == FNR { setup[$1] = 1; next } { file = $2; sub(/:[0-9]+$/, "", file) } !(file in setup) { print $1 }' \
  "$tmp/allow-setup-time" "$tmp/read-py" | sort -u | comm -23 - "$tmp/written-ai" |
  comm -23 - "$tmp/allow-names" | comm -23 - "$tmp/allow-env-exempt" >"$tmp/unwritten-py"

# (f) 利用者向けの文書が案内する設定名 (PA-299 の型)。表の名前と同じ接頭辞
# (FS_ / AI_ / PHOTO_ ...) を持つ大文字の語を拾い、表にも許可リストにも無ければ
# 実装に無い設定を案内している。直すまでの既知のものは許可リストの
# "@doc-stale <文書> <名前>" に書く (文書から消えたら行も消すよう (f) が促す)。
doc_files=("$root/README.md" "$root/rag-deploy.toml.example")
for f in "$root"/docs/*.md; do
  [[ -f "$f" ]] && doc_files+=("$f")
done
cut -d_ -f1 "$tmp/table-names" | sort -u | paste -sd'|' >"$tmp/table-prefixes"
: >"$tmp/doc-names"
for f in "${doc_files[@]}"; do
  [[ -f "$f" ]] || continue
  grep -oE '\b[A-Z][A-Z0-9]*_[A-Z0-9_]*[A-Z0-9]\b' "$f" |
    grep -E "^($(cat "$tmp/table-prefixes"))_" | sort -u |
    awk -v file="${f#"$root"/}" '{ print file "\t" $0 }' >>"$tmp/doc-names"
done
sort -u -o "$tmp/doc-names" "$tmp/doc-names"
cat "$tmp/table-names" "$tmp/allow-names" | sort -u >"$tmp/known-names"
awk -F'\t' 'NR == FNR { known[$1] = 1; next } !($2 in known)' \
  "$tmp/known-names" "$tmp/doc-names" >"$tmp/doc-unknown-all"
comm -23 "$tmp/doc-unknown-all" "$tmp/allow-doc-stale" >"$tmp/doc-unknown"
comm -13 "$tmp/doc-unknown-all" "$tmp/allow-doc-stale" >"$tmp/doc-stale-fixed"
comm -12 "$tmp/doc-unknown-all" "$tmp/allow-doc-stale" >"$tmp/doc-stale-known"

# ---------------------------------------------------------------------- 出力
rc=0
printf '== 設定レジストリ検査 (async-setup.sh settings_table <-> 実装)\n'
printf '   env ヘルパ     : %s 個 (%s)\n' "$(wc -l <"$tmp/helpers")" \
  "$(tr '\n' ' ' <"$tmp/helpers" | sed 's/ $//')"
printf '   コードが読む名 : %s (Rust %s / Python %s)\n' \
  "$(wc -l <"$tmp/read-names")" "$(cut -f1 "$tmp/read-rust" | sort -u | wc -l)" \
  "$(cut -f1 "$tmp/read-py" | sort -u | wc -l)"
printf '   settings_table : %s 行 (うち書き込み先 x = %s)\n' \
  "$(wc -l <"$tmp/table-names")" \
  "$(( $(wc -l <"$tmp/table-names") - $(wc -l <"$tmp/table-names-live") ))"
printf '   許可リスト     : %s 名 + 動的 %s ファイル\n' \
  "$(wc -l <"$tmp/allow-names")" "$(wc -l <"$tmp/allow-dynamic")"
printf '   ヘルパ内の転送 : %s 箇所 (引数が呼び出し側から来るため名前は呼び出し側で解決)\n' \
  "$(cat "$tmp/forward-count")"

if [[ "$verbose" == true ]]; then
  printf '\n-- コードが読む名 (出典つき)\n'
  sort -u "$tmp/read-rust" "$tmp/read-py" | sed 's/^/   /'
fi

if [[ -s "$tmp/unregistered" ]]; then
  rc=1
  printf '\nNG (a) コードが読むのに settings_table にも許可リストにも無い: %s 件\n' \
    "$(wc -l <"$tmp/unregistered")"
  while IFS= read -r name; do
    printf '   %-40s %s\n' "$name" \
      "$(grep -h "^${name}	" "$tmp/read-rust" "$tmp/read-py" | cut -f2 |
         head -3 | tr '\n' ' ')"
  done <"$tmp/unregistered"
else
  printf '\nOK (a) コードが読む env 名はすべて settings_table か許可リストにある\n'
fi

if [[ -s "$tmp/unread" ]]; then
  rc=1
  printf '\nNG (b) settings_table にあるがどこからも参照されない: %s 件\n' \
    "$(wc -l <"$tmp/unread")"
  sed 's/^/   /' "$tmp/unread"
else
  printf 'OK (b) settings_table の設定はすべて実装かスクリプトから参照されている\n'
fi

if [[ -s "$tmp/unresolved-unexplained" ]]; then
  rc=1
  printf '\nNG (c) 静的に env 名を決められない呼び出し: %s 件 (許可リストの @dynamic に無い)\n' \
    "$(wc -l <"$tmp/unresolved-unexplained")"
  sed 's/^/   /' "$tmp/unresolved-unexplained"
else
  printf 'OK (c) 静的に解決できない呼び出し %s 件はすべて @dynamic で説明済み\n' \
    "$(wc -l <"$tmp/unresolved")"
fi

if [[ -s "$tmp/unwritten-rust" || -s "$tmp/unwritten-py" ]]; then
  rc=1
  printf '\nNG (e) コードが読むのに、そのプロセスの env ファイルに書かれない: %s 件\n' \
    "$(( $(wc -l <"$tmp/unwritten-rust") + $(wc -l <"$tmp/unwritten-py") ))"
  while IFS= read -r name; do
    printf '   %-40s Rust (backend.env に無い: 書き込み先に b を足す) %s\n' "$name" \
      "$(grep -h "^${name}	" "$tmp/read-rust" | cut -f2 | head -2 | tr '\n' ' ')"
  done <"$tmp/unwritten-rust"
  while IFS= read -r name; do
    printf '   %-40s Python (ai-worker.env に無い: 書き込み先に a を足す) %s\n' "$name" \
      "$(grep -h "^${name}	" "$tmp/read-py" | cut -f2 | head -2 | tr '\n' ' ')"
  done <"$tmp/unwritten-py"
else
  printf 'OK (e) Rust が読む名前は backend.env に、ai-worker が読む名前は ai-worker.env に書かれる\n'
fi

if [[ -s "$tmp/doc-unknown" ]]; then
  rc=1
  printf '\nNG (f) 文書が、表にも実装にも無い設定名を案内している: %s 件\n' \
    "$(wc -l <"$tmp/doc-unknown")"
  awk -F'\t' '{ printf "   %-40s %s\n", $2, $1 }' "$tmp/doc-unknown"
else
  printf 'OK (f) 文書が案内する設定名はすべて表か許可リストにある'
  if [[ -s "$tmp/doc-stale-known" ]]; then
    printf ' (直す予定の既知 %s 件は @doc-stale)' "$(wc -l <"$tmp/doc-stale-known")"
  fi
  printf '\n'
fi

# 文書を直した側が許可リストまで触るとは限らないので、残った行は落とさずに促すだけ。
if [[ -s "$tmp/doc-stale-fixed" ]]; then
  printf '\n注意 (f) 許可リストの @doc-stale が指す名前は、もう文書に無い (行を消す): %s 件\n' \
    "$(wc -l <"$tmp/doc-stale-fixed")"
  awk -F'\t' '{ printf "   %-40s %s\n", $2, $1 }' "$tmp/doc-stale-fixed"
fi

if [[ -s "$tmp/allow-in-table" ]]; then
  rc=1
  printf '\nNG (d) 許可リストと settings_table の両方にある (どちらかが要らない): %s 件\n' \
    "$(wc -l <"$tmp/allow-in-table")"
  sed 's/^/   /' "$tmp/allow-in-table"
fi

if [[ -s "$tmp/allow-unused" ]]; then
  printf '\n注意 許可リストにあるがコードから読まれていない (消せるかも): %s 件\n' \
    "$(wc -l <"$tmp/allow-unused")"
  sed 's/^/   /' "$tmp/allow-unused"
fi

if (( rc != 0 )); then
  printf '\n直し方: 運用者が触る設定なら async-setup.sh の settings_table に 1 行足す\n'
  printf '        (NAME|書き込み先|デフォルト|説明)。そうでなければ理由を添えて\n'
  printf '        scripts/settings-registry-allow.txt に書く。\n'
fi
exit "$rc"
