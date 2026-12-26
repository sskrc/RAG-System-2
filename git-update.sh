#!/usr/bin/env bash
# 指定したパスの変更を確認してからコミットし、origin/main へ push する。
#   ./git-update.sh "コミットメッセージ" <パス>... [--include-untracked] [--max-size-mb N] [--dry-run]
# 作業ツリーはほかの作業と共有なので、対象は渡したパスの下の変更だけにする
# (全部を add すると、他人の作業途中の変更まで載る)。パスの下に未追跡ファイルが
# あれば中止する (--include-untracked で追加)。秘密らしいファイル
# (*.secrets.env / *.env / *.pem / *.key / *.p12 / *.pfx / id_rsa* / id_ed25519* / id_ecdsa*) と
# 巨大ファイルは追加を拒否する。.env と直下の設定ファイルの規則は、まだ追跡していないファイルにだけ効く
# (追跡中の deploy/content-security-policies.env を直せるように)。
# push するのは main だけなので、ほかのブランチにいるときは、コミットする前に止まる。
set -euo pipefail

usage() {
  cat >&2 <<'USAGE'
usage: git-update.sh "<commit message>" <path>... [--include-untracked] [--max-size-mb N] [--dry-run]
  <path>...            コミットするパス (1 つ以上。この下の変更だけを対象にする)
  --include-untracked  パスの下の未追跡ファイルも追加する (既定: 未追跡があれば中止)
  --max-size-mb N      N MB を超えるファイルを拒否 (既定 20、環境変数 GIT_UPDATE_MAX_MB でも指定可)
  --dry-run            対象一覧を表示するだけで、コミットも push もしない
USAGE
  exit 2
}

message="" include_untracked=false dry_run=false
paths=()
max_mb="${GIT_UPDATE_MAX_MB:-20}"
while (($#)); do
  case "$1" in
    --include-untracked) include_untracked=true ;;
    --dry-run) dry_run=true ;;
    --max-size-mb) shift; max_mb="${1:-}" ;;
    --max-size-mb=*) max_mb="${1#*=}" ;;
    -*) usage ;;
    *) if [[ -z "$message" ]]; then message="$1"; else paths+=("$1"); fi ;;
  esac
  shift
done
[[ -n "$message" && ${#paths[@]} -gt 0 && "$max_mb" =~ ^[0-9]+$ ]] || usage

cd "$(git rev-parse --show-toplevel)"

# 別のブランチで流すと、コミットはそのブランチに載り、push は古い main を送って「済んだ」ように見える。
branch="$(git symbolic-ref --quiet --short HEAD || true)"
if [[ "$branch" != main ]]; then
  echo "ERROR: いまのブランチは ${branch:-(detached HEAD)} です。このスクリプトは main にコミットして origin/main へ push するので、main で流してください" >&2
  exit 1
fi

# 名前は NUL 区切りで受ける (-z)。区切りが改行だと、日本語や空白のある名前が引用符と
# \ooo の形で返り、大きさと秘密の検査が、無いファイルを見て素通りした。
mapfile -d '' -t untracked < <(git ls-files -z --others --exclude-standard -- "${paths[@]}")
if ((${#untracked[@]})) && [[ "$include_untracked" != true ]]; then
  { echo "ERROR: 未追跡ファイルがあります。--include-untracked で追加するか .gitignore に入れてください:"
    printf '  %s\n' "${untracked[@]}"; } >&2
  exit 1
fi

# 対象 = パスの下の変更・削除 (+ 未追跡)。1 件は "XY <パス>"。改名と写しは、次の項が元のパスで、
# 改名なら両方を対象にする (古い側の削除も同じコミットに載せる)。
files=()
while IFS= read -r -d '' entry; do
  files+=("${entry:3}")
  if [[ "${entry:0:2}" == *[RC]* ]]; then
    IFS= read -r -d '' origin
    if [[ "${entry:0:2}" == *R* ]]; then files+=("$origin"); fi
  fi
done < <(git status --porcelain -z --untracked-files=all -- "${paths[@]}")
# ここからのパスは、見つけたファイルそのもの (名前の [ や * を模様と読ませない)。
export GIT_LITERAL_PATHSPECS=1
((${#files[@]})) || { echo "コミットする変更がありません" >&2; exit 1; }

bad=()
limit=$((max_mb * 1024 * 1024))
for f in "${files[@]}"; do
  case "${f##*/}" in
    *.secrets.env|*.pem|*.key|*.p12|*.pfx|id_rsa*|id_ed25519*|id_ecdsa*|id_dsa*) bad+=("$f (秘密らしいファイル)") ;;
  esac
  # 名前で断るのは、これから追跡に入るファイルだけ。追跡中のものは既にリポジトリにある。
  if ! git ls-files --error-unmatch -- "$f" >/dev/null 2>&1; then
    case "${f##*/}" in
      *.env) [[ "$f" == *example* || "$f" == *sample* || "$f" == *template* ]] || bad+=("$f (.env は追跡しない)") ;;
    esac
    # 直下の設定ファイルは名前を問わず鍵やトークンを持つ (docs/setup.md は
    # --dev my-config.toml のように任意の名前を案内する。SC-78)。
    case "$f" in
      */*) ;;
      *.toml|*.toml.*|*.env.*)
        [[ "$f" == *example* || "$f" == *sample* || "$f" == *template* ]] || bad+=("$f (設定ファイルは追跡しない)") ;;
    esac
  fi
  if [[ -f "$f" ]]; then
    size="$(stat -c %s "$f")"
    if (( size > limit )); then bad+=("$f ($((size / 1024 / 1024)) MB > ${max_mb} MB)"); fi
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

# 作業ツリーにも index にも無いパス (削除や改名の古い側を既にステージしたもの) は add できないが、
# コミットには載る。
to_add=()
for f in "${files[@]}"; do
  if [[ -e "$f" || -L "$f" ]] || git ls-files --error-unmatch -- "$f" >/dev/null 2>&1; then
    to_add+=("$f")
  fi
done
((${#to_add[@]} == 0)) || git add -A -- "${to_add[@]}"
# 対象のパスだけをコミットする: 前から誰かがステージしていた別の変更は載せない
# (作業ツリーとステージはほかの作業と共有。github-issues-2-13-2026-11-24.md A19)。
git commit -m "$message" -- "${files[@]}"
git push origin main
