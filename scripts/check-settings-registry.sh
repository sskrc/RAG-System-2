#!/usr/bin/env bash
# 設定レジストリ (setup/host/10-settings.sh の settings_table) と実装のずれを検査する。
#
#   scripts/check-settings-registry.sh [-v]
#
# 検査する点:
#   (a) コードが読むのに表にない  -> ./async-setup.sh settings に出ず TOML で設定できない
#   (b) 表にあるのに誰も参照しない -> 生成 env ファイルに書かれるだけの死んだ設定
#   (c) 静的に env 名を決められない呼び出し (文字列結合など) を黙って見逃していないか
#   (e) 読む側の env ファイルに書かれない -> 表にあっても設定が効かない
#       (Rust が読む名前は backend.env = 書き込み先 b、ai-worker は ai-worker.env = a。
#        索引ワーカー・whisper・埋め込みサーバーは自分の env ファイル (i / w / l) だけを
#        読むので、許可リストの @reads-file / @reads-name で決まるその読み手の名前も見る)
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
# The backend's two crates: the backend (src) and rag-core (core/src).
rust_srcs=("$root/apps/backend-rs/src" "$root/apps/backend-rs/core/src")
settings_rs="$root/apps/backend-rs/core/src/settings.rs"
py_src="$root/apps/ai-worker"

verbose=false
case "${1:-}" in
  -v|--verbose) verbose=true ;;
  -h|--help) sed -n '2,23p' "$0"; exit 0 ;;
  "") ;;
  *) printf 'unknown argument: %s\n' "$1" >&2; exit 2 ;;
esac

for f in "$setup_sh" "$scan_awk"; do
  [[ -f "$f" ]] || { printf 'not found: %s\n' "$f" >&2; exit 2; }
done

tmp="$(mktemp -d)"
# The setup is async-setup.sh and the files of setup/: read as one text.
cat "$setup_sh" "$root"/setup/lib/*.sh "$root"/setup/host/*.sh "$root"/setup/container/*.sh \
  "$root"/setup/bundle-container.sh >"$tmp/setup-all.sh"
setup_sh="$tmp/setup-all.sh"
trap 'rm -rf "$tmp"' EXIT

# ---------------------------------------------------------------- 対象ファイル
find "${rust_srcs[@]}" -type f -name '*.rs' | sort >"$tmp/rust-files"
find "$py_src" -type f -name '*.py' -not -path '*/__pycache__/*' | sort >"$tmp/py-files"
mapfile -t rust_files <"$tmp/rust-files"
mapfile -t py_files <"$tmp/py-files"

# ------------------------------------------ 1. `const X: &str = "ENV_NAME"` を集める
# env 名を定数で持つ流儀 (ENV_OIDC_ISSUER_URL / WHISPER_BIN_ENV) があるので、
# 呼び出し側で定数名を値に解決できるようにしておく。
grep -hoE '(const|static)[[:space:]]+[A-Z][A-Z0-9_]*[[:space:]]*:[^=]*=[[:space:]]*"[^"]*"' \
  "${rust_files[@]}" 2>/dev/null |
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
    "${rust_files[@]}" >"$tmp/helpers-raw"
  grep '^H	' "$tmp/helpers-raw" | cut -f2 | sort -u >"$tmp/helpers-next"
  # `use crate::common::env::env_opt_out as env_flag_enabled;` の別名も同じヘルパ
  # (見落とすと AI_YTDLP_ALLOW_PRIVATE_URLS のように読み手が見えなくなる)。
  grep -hoE '\b[a-z_][a-z0-9_]*[[:space:]]+as[[:space:]]+[a-z_][a-z0-9_]*' \
    "${rust_files[@]}" 2>/dev/null |
    awk 'NR == FNR { known[$1] = 1; next } ($1 in known) { print $3 }' \
      "$tmp/helpers-next" - >"$tmp/helpers-aliases"
  cat "$tmp/helpers-aliases" >>"$tmp/helpers-next"
  sort -u -o "$tmp/helpers-next" "$tmp/helpers-next"
  cmp -s "$tmp/helpers" "$tmp/helpers-next" && break
  mv "$tmp/helpers-next" "$tmp/helpers"
done

# ------------------------------------------------- 3. コードが読む env 名を集める
awk -v MODE=extract -v SRCLANG=rs -v KNOWN="$tmp/helpers" -v CONSTS="$tmp/consts" -f "$scan_awk" \
  "${rust_files[@]}" >"$tmp/rust-scan"
awk -v MODE=extract -v SRCLANG=py -f "$scan_awk" "${py_files[@]}" >"$tmp/py-scan"

grep '^N	' "$tmp/rust-scan" | cut -f2,3 | sed "s#	$root/#	#" | sort -u >"$tmp/read-rust"
grep '^N	' "$tmp/py-scan" | cut -f2,3 | sed "s#	$root/#	#" | sort -u >"$tmp/read-py"
grep -h '^U	' "$tmp/rust-scan" "$tmp/py-scan" | cut -f2 | sed "s#^$root/##" | sort -u >"$tmp/unresolved"
grep -hc '^F	' "$tmp/rust-scan" >"$tmp/forward-count"

# `*_ENV` / `ENV_*` という名前で env 名を持つ定数は、呼び出し側が match 式や
# 局所変数を経由していて静的に追えなくても「読んでいる」とみなす。定数そのものが
# どこからも使われていなければ読まれていない (RAG_NATIVE_BUILD_ROOT の定数は、
# 読む関数ごと呼ばれないまま「読んでいる」に数えられていた)。
while IFS="$(printf '\t')" read -r cname cvalue; do
  case "$cname" in
    *_ENV|ENV_*) ;;
    *) continue ;;
  esac
  uses="$(cat "$tmp/rust-files" | xargs grep -ow -- "$cname" 2>/dev/null | wc -l)"
  (( uses > 1 )) || continue
  loc="$(grep -nE "(const|static)[[:space:]]+${cname}[[:space:]]*:" "${rust_files[@]}" |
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
  printf 'settings_table を setup/host/10-settings.sh から読めませんでした\n' >&2
  exit 2
fi
# ------------------------------------------------------------ 5. 許可リスト
: >"$tmp/allow-names"
: >"$tmp/allow-dynamic"
: >"$tmp/allow-doc-stale"
: >"$tmp/allow-setup-time"
: >"$tmp/allow-raw"
if [[ -f "$allow_file" ]]; then
  sed 's/#.*//' "$allow_file" | awk 'NF { print $1 "\t" $2 "\t" $3 }' >"$tmp/allow-raw"
  awk -F'\t' '$1 == "@dynamic" { print $2 }' "$tmp/allow-raw" | sort -u >"$tmp/allow-dynamic"
  awk -F'\t' '$1 == "@doc-stale" { print $2 "\t" $3 }' "$tmp/allow-raw" | sort -u >"$tmp/allow-doc-stale"
  awk -F'\t' '$1 == "@setup-time" { print $2 }' "$tmp/allow-raw" | sort -u >"$tmp/allow-setup-time"
  awk -F'\t' '$1 !~ /^@/ { print $1 }' "$tmp/allow-raw" | sort -u >"$tmp/allow-names"
fi

# ------------------------------------------------------------------ 6. 突き合わせ
comm -23 "$tmp/read-names" "$tmp/table-names" >"$tmp/unregistered-all"
comm -23 "$tmp/unregistered-all" "$tmp/allow-names" >"$tmp/unregistered"

# (b) 表にあるがコードが読まないもの。Rust と Python が読むかは 3. の走査だけで
# 決める (ソースに名前の文字列があるだけでは読んでいない)。それ以外では、
# async-setup.sh 本体 / scripts / 設定や systemd のファイルのどこかに名前が出ていれば
# (シェルや生成ファイルが消費する設定) 説明済みとみなす。
# 大文字トークンを 1 回で全部集めて集合演算する (--include に依存しない)。
{
  find "$root/scripts" -type f \( -name '*.sh' -o -name '*.py' -o -name '*.toml' -o -name '*.yml' \) \
    -not -path '*/__pycache__/*'
  find "${rust_srcs[@]}" "$py_src" "$root/apps/frontend-web/src" -type f \
    \( -name '*.sh' -o -name '*.toml' -o -name '*.service' -o -name '*.json' -o -name '*.yml' \) \
    -not -path '*/__pycache__/*'
} >"$tmp/consumer-files"
# settings_table の行は「名前の欄」だけ落とす (既定値や説明での $OTHER 参照は残す)
awk '/^[A-Z][A-Z0-9_]*\|/ { sub(/^[A-Z][A-Z0-9_]*\|/, "|"); } { print }' \
  "$setup_sh" >"$tmp/setup-minus-names"
{
  xargs -r grep -ohE '[A-Z][A-Z0-9_]{2,}' <"$tmp/consumer-files" 2>/dev/null
  grep -ohE '[A-Z][A-Z0-9_]{2,}' "$tmp/setup-minus-names"
} | sort -u >"$tmp/consumer-tokens"
comm -23 "$tmp/table-names-live" "$tmp/read-names" >"$tmp/unread-candidates"
comm -23 "$tmp/unread-candidates" "$tmp/consumer-tokens" >"$tmp/unread"

# (b2) 設定の表 (core/src/settings.rs の settings!) の行のうち、値を誰も使わないもの。
# 表が欄を作るので、行があるだけで設定は読まれ、保存され、画面にも出る。値を使うとは、
# 表の外の Rust が欄を読むこと (`.<欄>`)、またはフロントが欄の名前を書くこと
# (公開の行・設定の画面)。AI_EMBEDDING_PROVIDER・AI_EMBEDDING_DEVICE・AI_EMBEDDING_MODEL
# は、使われずに設定の連鎖を通るだけで残っていた。
: >"$tmp/config-only"
grep -oE '^[[:space:]]*[a-z_][a-z0-9_]*: .*env\("[A-Z][A-Z0-9_]*"\)' "$settings_rs" |
  sed -E 's/^[[:space:]]*([a-z0-9_]+): .*env\("([A-Z0-9_]+)"\).*/\2 \1/' | sort -u |
  while read -r name field; do
    users="$(grep -rlw --include='*.rs' -- "$field" "${rust_srcs[@]}" | grep -v '/core/src/settings.rs$' |
      xargs -r grep -lE "\.$field\b" | head -1)"
    [[ -n "$users" ]] && continue
    grep -rqw --include='*.ts' --include='*.tsx' -- "$field" "$root/apps/frontend-web/src" && continue
    printf '%s\n' "$name" >>"$tmp/config-only"
  done
sort -u -o "$tmp/config-only" "$tmp/config-only"
comm -23 "$tmp/config-only" "$tmp/allow-names" >"$tmp/config-only-unexplained"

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

# (e) 読む側の env ファイルに書かれるか (PA-295・PA-248)。ユニットはそれぞれ自分の
# env ファイルだけを読む (security-review-2026-10-06.md SR-37):
#   b backend.env      rag-backend (fs)。Rust が読む名前はすべてここにも要る
#   a ai-worker.env    rag-yomitoku / rag-face / rag-clip (apps/ai-worker)
#   i index-worker.env rag-index-worker (rag_index_worker)
#   w whisper.env      rag-whisper (whisper_service)
#   l embedding.env    rag-llama-embedding (llama-native-launcher -> llama-server)
# i / w / l の読み手が読む名前は、許可リストの "@reads-file <文字> <パス>" (そのファイル。
# / で終われば配下も) と "@reads-name <文字> <名前>" (共有のモジュールのうち、その読み手が
# 通る読み口) で決める。ファイルだけで決めないのは、共有のモジュール (common/config.rs
# など) の読む名前を全部求めると、バックエンドだけが使う鍵までその env ファイルに要ること
# になるため。表の書き込み先にその文字が無い名前は、TOML に書いてもその env ファイルに
# 載らず、コードは既定値のまま動く。書き込み先の文字のほかに、その env ファイルを書く関数が
# 名前を直に書く行 (RAG_DATA_DIR・FS_OIDC_* など) も「書かれる」に数える。
env_writer_literals() {
  sed -n "/^$1() {/,/^}/p" "$setup_sh" |
    grep -oE "(printf '|^|env_line )[A-Z][A-Z0-9_]*( |=)" |
    sed "s/^printf '//; s/^env_line //; s/[ =]\$//"
}
env_letters="b a i w l"
env_file_of() {
  case "$1" in
    b) printf 'backend.env' ;; a) printf 'ai-worker.env' ;; i) printf 'index-worker.env' ;;
    w) printf 'whisper.env' ;; l) printf 'embedding.env' ;;
  esac
}
env_writer_of() {
  case "$1" in
    b) printf 'write_backend_env' ;; a) printf 'write_ai_env' ;; i) printf 'write_index_worker_env' ;;
    w) printf 'write_whisper_env' ;; l) printf 'write_embedding_env' ;;
  esac
}
awk -F'\t' '$1 == "@reads-file" || $1 == "@reads-name"' "$tmp/allow-raw" >"$tmp/allow-reads"
# 規則が指すファイルが無い (名前を変えた・消した) と、その読み手を黙って見なくなる
: >"$tmp/reads-missing"
while IFS= read -r rule_path; do
  [[ -e "$root/$rule_path" ]] || printf '%s\n' "$rule_path" >>"$tmp/reads-missing"
done < <(awk -F'\t' '$1 == "@reads-file" { print $3 }' "$tmp/allow-reads")
for letter in $env_letters; do
  {
    awk -F'\t' -v k="$letter" 'index($2, k) { print $1 }' "$tmp/table-rows"
    env_writer_literals "$(env_writer_of "$letter")"
  } | sort -u >"$tmp/written-$letter"
  # わざと書かない読み手 (@env-exempt <名前> [文字]。文字が無ければすべての env ファイル)
  awk -F'\t' -v k="$letter" '$1 == "@env-exempt" && ($3 == "" || index($3, k)) { print $2 }' \
    "$tmp/allow-raw" | sort -u >"$tmp/exempt-$letter"
  case "$letter" in
    b) cut -f1 "$tmp/read-rust" | sort -u >"$tmp/required-$letter" ;;
    a)
      # セットアップ中にコンテナの環境で走るスクリプト (@setup-time) はサービスではない
      awk -F'\t' 'NR == FNR { setup[$1] = 1; next } { file = $2; sub(/:[0-9]+$/, "", file) } !(file in setup) { print $1 }' \
        "$tmp/allow-setup-time" "$tmp/read-py" | sort -u >"$tmp/required-$letter"
      ;;
    *)
      {
        awk -F'\t' -v k="$letter" '
          NR == FNR { if ($1 == "@reads-file" && index($2, k)) rule[$3] = 1; next }
          {
            file = $2; sub(/:[0-9]+$/, "", file)
            for (p in rule) if (file == p || (p ~ /\/$/ && index(file, p) == 1)) { print $1; next }
          }' "$tmp/allow-reads" "$tmp/read-rust"
        awk -F'\t' -v k="$letter" '$1 == "@reads-name" && index($2, k) { print $3 }' "$tmp/allow-reads"
      } | sort -u >"$tmp/required-$letter"
      ;;
  esac
  comm -23 "$tmp/required-$letter" "$tmp/written-$letter" | comm -23 - "$tmp/allow-names" |
    comm -23 - "$tmp/exempt-$letter" >"$tmp/unwritten-$letter"
done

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
printf '== 設定レジストリ検査 (settings_table <-> 実装)\n'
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

if [[ -s "$tmp/config-only-unexplained" ]]; then
  rc=1
  printf '\nNG (b2) 設定の表の行だが、値を誰も使わない: %s 件\n' \
    "$(wc -l <"$tmp/config-only-unexplained")"
  sed 's/^/   /' "$tmp/config-only-unexplained"
else
  printf 'OK (b2) 設定の表の行は、どれも値が使われている\n'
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

unwritten_total=0
for letter in $env_letters; do
  unwritten_total=$(( unwritten_total + $(wc -l <"$tmp/unwritten-$letter") ))
done
if (( unwritten_total > 0 )); then
  rc=1
  printf '\nNG (e) コードが読むのに、そのプロセスの env ファイルに書かれない: %s 件\n' "$unwritten_total"
  for letter in $env_letters; do
    while IFS= read -r name; do
      printf '   %-40s %s に無い: 書き込み先に %s を足す (x の行なら %s が書く) %s\n' "$name" \
        "$(env_file_of "$letter")" "$letter" "$(env_writer_of "$letter")" \
        "$(grep -h "^${name}	" "$tmp/read-rust" "$tmp/read-py" | cut -f2 | head -2 | tr '\n' ' ')"
    done <"$tmp/unwritten-$letter"
  done
else
  printf 'OK (e) どの読み手が読む名前も、その env ファイル (backend.env・ai-worker.env・index-worker.env・whisper.env・embedding.env) に書かれる\n'
fi
if [[ -s "$tmp/reads-missing" ]]; then
  rc=1
  printf '\nNG (e) 許可リストの @reads-file が指すパスが無い: %s 件\n' "$(wc -l <"$tmp/reads-missing")"
  sed 's/^/   /' "$tmp/reads-missing"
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
  printf '\n直し方: 運用者が触る設定なら setup/host/10-settings.sh の settings_table に 1 行足す\n'
  printf '        (NAME|書き込み先|デフォルト|説明)。そうでなければ理由を添えて\n'
  printf '        scripts/settings-registry-allow.txt に書く。\n'
fi
exit "$rc"
