#!/usr/bin/env bash
# 変更内容を確認してからコミットし、origin/main へ push する。
#   ./git-update.sh "コミットメッセージ" [--include-untracked] [--max-size-mb N] [--dry-run]
# 未追跡ファイルがあれば中止する (--include-untracked で追加)。秘密らしいファイル
# (*.secrets.env / *.env / *.pem / *.key / id_rsa*) と巨大ファイルは追加を拒否する。
set -euo pipefail

usage() {
  cat >&2 <<'USAGE'
usage: git-update.sh "<commit message>" [--include-untracked] [--max-size-mb N] [--dry-run]
  --include-untracked  未追跡ファイルも追加する (既定: 未追跡があれば中止)
  --max-size-mb N      N MB を超えるファイルを拒否 (既定 20、環境変数 GIT_UPDATE_MAX_MB でも指定可)
  --dry-run            対象一覧を表示するだけで、コミットも push もしない
USAGE
  exit 2
}

message="" include_untracked=false dry_run=false
max_mb="${GIT_UPDATE_MAX_MB:-20}"
while (($#)); do
  case "$1" in
    --include-untracked) include_untracked=true ;;
    --dry-run) dry_run=true ;;
    --max-size-mb) shift; max_mb="${1:-}" ;;
    --max-size-mb=*) max_mb="${1#*=}" ;;
    -*) usage ;;
    *) [[ -z "$message" ]] || usage; message="$1" ;;
  esac
  shift
done
[[ -n "$message" && "$max_mb" =~ ^[0-9]+$ ]] || usage

cd "$(git rev-parse --show-toplevel)"

mapfile -t untracked < <(git ls-files --others --exclude-standard)
if ((${#untracked[@]})) && [[ "$include_untracked" != true ]]; then
  { echo "ERROR: 未追跡ファイルがあります。--include-untracked で追加するか .gitignore に入れてください:"
    printf '  %s\n' "${untracked[@]}"; } >&2
  exit 1
fi

# 対象 = 変更・削除 (+ 未追跡)。"R old -> new" は new 側、引用符付きパスは中身を取る。
mapfile -t files < <(git status --porcelain --untracked-files=all \
  | sed -E 's/^.. //; s/^.* -> //; s/^"(.*)"$/\1/' | sort -u)
((${#files[@]})) || { echo "コミットする変更がありません" >&2; exit 1; }

bad=()
limit=$((max_mb * 1024 * 1024))
for f in "${files[@]}"; do
  case "${f##*/}" in
    *.secrets.env|*.pem|*.key|id_rsa*) bad+=("$f (秘密らしいファイル)") ;;
    *.env) [[ "$f" == *example* || "$f" == *sample* || "$f" == *template* ]] || bad+=("$f (.env は追跡しない)") ;;
  esac
  # 直下の設定ファイルは名前を問わず鍵やトークンを持つ (docs/setup.md は
  # --dev my-config.toml のように任意の名前を案内する。SC-78)。
  case "$f" in
    */*) ;;
    *.toml|*.toml.*|*.env.*)
      [[ "$f" == *example* || "$f" == *sample* || "$f" == *template* ]] || bad+=("$f (設定ファイルは追跡しない)") ;;
  esac
  if [[ -f "$f" ]]; then
    size="$(stat -c %s "$f")"
    (( size > limit )) && bad+=("$f ($((size / 1024 / 1024)) MB > ${max_mb} MB)")
  fi
done
if ((${#bad[@]})); then
  { echo "ERROR: 次のファイルは追加を拒否します:"; printf '  %s\n' "${bad[@]}"; } >&2
  exit 1
fi

echo "コミット対象 (${#files[@]} 件):"
printf '  %s\n' "${files[@]}"
if [[ "$dry_run" == true ]]; then
  echo "(--dry-run: コミットも push もしません)"
  exit 0
fi

git add -A -- "${files[@]}"
git commit -m "$message"
git push origin main
