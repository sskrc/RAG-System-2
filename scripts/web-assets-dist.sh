#!/usr/bin/env bash
# web-assets-dist.sh — フロントエンドの大きなベンダリング済みランタイムの配布物管理
#
# Scratch エディター (約 55MB) / EmulatorJS のコア (約 295MB) / Ruffle (約 28MB) のように
# git に載せたくない静的アセットを GitHub Releases から取得する。
# リポジトリには web-assets.manifest.json (タグ + sha256 + 展開先) だけをコミットする。
# 仕組みは scripts/native-stack-dist.sh と同じ (fetch はスキップ判定付きで冪等)。
#
# コマンド:
#   pack [tag]  manifest の各 target を tar.gz 化 (.web-assets-dist/) + manifest 更新
#   upload      GitHub Releases へ .web-assets-dist/ のアセットをアップロード
#   fetch       Releases からダウンロード・検証・展開 (展開済みで同タグならスキップ)
#   ensure      fetch の別名 (セットアップから呼ばれる冪等エントリポイント)
#   verify      ローカルの展開先が manifest のタグと一致するか確認
#
# 環境変数:
#   RAG_DIST_REPO          GitHub リポジトリ (既定: origin から自動判定)
#   GITHUB_TOKEN/GH_TOKEN  gh が無い環境で private リポジトリから curl 取得する際に使用
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
DIST_DIR="$ROOT_DIR/.web-assets-dist"
MANIFEST="$ROOT_DIR/web-assets.manifest.json"
# 展開先ディレクトリ内に置くマーカー (どのリリースタグを展開したか)
MARKER_NAME=".dist-release"

# 配布対象: アーカイブ名 -> リポジトリ相対の展開先ディレクトリ
# 追加するときはここに 1 行足して pack → upload → manifest をコミットする。
declare -A TARGETS=(
  ["scratch-gui-standalone.tar.gz"]="apps/frontend-web/public/libs/scratch/gui"
  ["emulatorjs.tar.gz"]="apps/frontend-web/public/emulatorjs"
  ["ruffle.tar.gz"]="apps/frontend-web/public/libs/ruffle"
)

log() { printf '[web-assets-dist] %s\n' "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

repo_slug() {
  if [[ -n "${RAG_DIST_REPO:-}" ]]; then
    printf '%s\n' "$RAG_DIST_REPO"
    return
  fi
  local url
  url="$(git -C "$ROOT_DIR" remote get-url origin 2>/dev/null || true)"
  [[ -n "$url" ]] || die "origin リモートが見つかりません (RAG_DIST_REPO で指定してください)"
  printf '%s\n' "$url" | sed -E 's#^(https://github\.com/|git@github\.com:)##; s#\.git$##'
}

manifest_get() {
  # $1: python 式 (m = manifest dict)
  [[ -f "$MANIFEST" ]] || die "manifest がありません: $MANIFEST"
  python3 - "$MANIFEST" "$1" <<'PY'
import json, sys
m = json.load(open(sys.argv[1]))
v = eval(sys.argv[2], {"m": m})
if isinstance(v, (list, dict)):
    print(json.dumps(v))
else:
    print(v)
PY
}

entry_field() {
  # $1: エントリ JSON  $2: フィールド名
  python3 -c "import json,sys; print(json.loads(sys.argv[1])[sys.argv[2]])" "$1" "$2"
}

file_sha256() { sha256sum "$1" | awk '{print $1}'; }

curl_fetch() {
  local -a opts=(-fL --retry 3)
  [[ -t 2 ]] || opts+=(--no-progress-meter)
  curl "${opts[@]}" "$@"
}

verify_sha256() {
  local path="$1" expected="$2" actual
  actual="$(file_sha256 "$path")"
  [[ "$actual" == "$expected" ]] || die "sha256 不一致: $path (expected=$expected actual=$actual)"
}

gz() {
  if command -v pigz >/dev/null 2>&1; then pigz "$@"; else gzip "$@"; fi
}

# ------------------------------------------------------------------ pack ----

cmd_pack() {
  local tag="${1:-web-assets-$(date +%Y%m%d)}"
  mkdir -p "$DIST_DIR"
  rm -f "$DIST_DIR"/*.tar.gz 2>/dev/null || true

  local name target parent base
  for name in "${!TARGETS[@]}"; do
    target="${TARGETS[$name]}"
    [[ -d "$ROOT_DIR/$target" ]] || die "展開先がありません: $target"
    parent="$(dirname "$target")"
    base="$(basename "$target")"
    log "パック中: $name <- $target"
    # マーカーは展開時に書くので含めない
    tar -C "$ROOT_DIR/$parent" --exclude="$base/$MARKER_NAME" -cf - "$base" | gz -9 > "$DIST_DIR/$name"
    log "$name: $(du -h "$DIST_DIR/$name" | awk '{print $1}')"
  done

  write_manifest "$tag"
  log "pack 完了。次: scripts/web-assets-dist.sh upload"
}

write_manifest() {
  local tag="$1"
  log "manifest を生成しています: $MANIFEST"
  local targets_json
  targets_json="$(for name in "${!TARGETS[@]}"; do printf '%s\t%s\n' "$name" "${TARGETS[$name]}"; done)"
  python3 - "$MANIFEST" "$DIST_DIR" "$tag" "$(repo_slug)" "$targets_json" <<'PY'
import hashlib, json, os, sys

manifest_path, dist_dir, tag, repo, targets_tsv = sys.argv[1:6]

def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()

archives = []
for line in sorted(l for l in targets_tsv.splitlines() if l.strip()):
    name, target = line.split("\t")
    path = os.path.join(dist_dir, name)
    if not os.path.exists(path):
        raise SystemExit(f"missing archive: {path}")
    archives.append({"name": name, "size": os.path.getsize(path),
                     "sha256": sha256_of(path), "target": target})

manifest = {"version": 1, "repo": repo, "release_tag": tag, "archives": archives}
with open(manifest_path, "w") as f:
    json.dump(manifest, f, indent=2, ensure_ascii=False)
    f.write("\n")
print(f"wrote {manifest_path} (tag={tag})", file=sys.stderr)
PY
}

# ---------------------------------------------------------------- upload ----

cmd_upload() {
  command -v gh >/dev/null 2>&1 || die "upload には gh CLI が必要です"
  local repo tag
  repo="$(manifest_get 'm["repo"]')"
  tag="$(manifest_get 'm["release_tag"]')"

  local -a assets=("$DIST_DIR"/*.tar.gz)
  [[ -f "${assets[0]}" ]] || die ".web-assets-dist/ にアーカイブがありません。先に pack を実行してください"

  if ! gh release view "$tag" -R "$repo" >/dev/null 2>&1; then
    log "リリース $tag を作成します ($repo)"
    gh release create "$tag" -R "$repo" --title "web-assets $tag" \
      --notes "Vendored frontend runtimes (Scratch editor / EmulatorJS cores / Ruffle). scripts/web-assets-dist.sh ensure で取得します。" \
      "${assets[@]}"
  else
    log "リリース $tag に ${#assets[@]} 個のアセットをアップロードします"
    gh release upload "$tag" -R "$repo" --clobber "${assets[@]}"
  fi
  log "upload 完了: https://github.com/$repo/releases/tag/$tag"
}

# ----------------------------------------------------------------- fetch ----

# トークンは 0600 の一時ファイルに書いたヘッダとして curl に渡す (-H @file)。
# -H の引数に直に書くと、取得の間 (資産は数 GB で長い) 同じホストのほかの
# 利用者から /proc/<pid>/cmdline で読める。curl が引数から消すのは -u などの
# 値だけで、-H は消さない (security-review-2026-10-06.md SR-81)。
# printf は bash の組み込みなので、書き込みでもコマンドラインには載らない。
AUTH_HEADER_FILE=""
ensure_auth_header_file() {
  local token="${GITHUB_TOKEN:-${GH_TOKEN:-}}"
  [[ -n "$token" && -z "$AUTH_HEADER_FILE" ]] || return 0
  # mktemp は 0600 で作る
  AUTH_HEADER_FILE="$(mktemp "${TMPDIR:-/tmp}/github-auth-header.XXXXXX")"
  trap 'rm -f "$AUTH_HEADER_FILE"' EXIT
  printf 'Authorization: Bearer %s\n' "$token" >"$AUTH_HEADER_FILE"
}

download_asset() {
  # $1: アセット名  $2: 保存先
  local name="$1" out="$2" repo tag
  repo="$(manifest_get 'm["repo"]')"
  tag="$(manifest_get 'm["release_tag"]')"

  if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
    log "ダウンロード中 (gh): $name"
    gh release download "$tag" -R "$repo" -p "$name" -O "$out" --clobber
    return
  fi

  # gh が無い場合は API 経由。private リポジトリでは browser_download_url は
  # 使えないため、アセット ID を引いて octet-stream で取得する
  ensure_auth_header_file
  local -a auth=()
  [[ -n "$AUTH_HEADER_FILE" ]] && auth=(-H "@$AUTH_HEADER_FILE")
  log "ダウンロード中 (curl): $name"
  local asset_id
  asset_id="$(curl -fsSL "${auth[@]}" \
    "https://api.github.com/repos/$repo/releases/tags/$tag" |
    python3 -c "import json,sys; a=[x for x in json.load(sys.stdin)['assets'] if x['name']=='$name']; print(a[0]['id'] if a else '')")"
  [[ -n "$asset_id" ]] || die "リリース $tag にアセット $name が見つかりません"
  curl_fetch "${auth[@]}" -H "Accept: application/octet-stream" \
    -o "$out" "https://api.github.com/repos/$repo/releases/assets/$asset_id"
}

fetch_archive() {
  # $1: アーカイブの manifest エントリ (JSON)  $2: リリースタグ
  local entry="$1" tag="$2"
  local name sha256 target parent base
  name="$(entry_field "$entry" name)"
  sha256="$(entry_field "$entry" sha256)"
  target="$(entry_field "$entry" target)"
  parent="$(dirname "$target")"
  base="$(basename "$target")"

  mkdir -p "$DIST_DIR" "$ROOT_DIR/$parent"
  local archive="$DIST_DIR/$name"
  download_asset "$name" "$archive"
  verify_sha256 "$archive" "$sha256"

  # 展開は一時ディレクトリに行い、成功したら差し替える (途中失敗で壊れた状態を残さない)
  local tmp="$ROOT_DIR/$parent/.$base.extracting"
  rm -rf "$tmp"
  mkdir -p "$tmp"
  log "展開中: $name -> $target"
  gz -dc "$archive" | tar -C "$tmp" -xf -
  [[ -d "$tmp/$base" ]] || die "アーカイブに $base/ が含まれていません: $name"
  printf '%s\n' "$tag" > "$tmp/$base/$MARKER_NAME"
  rm -rf "${ROOT_DIR:?}/$target"
  mv "$tmp/$base" "$ROOT_DIR/$target"
  rm -rf "$tmp" "$archive"
}

cmd_fetch() {
  local force="${1:-}"
  local tag
  tag="$(manifest_get 'm["release_tag"]')"

  local n i entry target marker_tag
  n="$(manifest_get 'len(m["archives"])')"
  for (( i = 0; i < n; i++ )); do
    entry="$(manifest_get "m[\"archives\"][$i]")"
    target="$(entry_field "$entry" target)"
    marker_tag=""
    [[ -f "$ROOT_DIR/$target/$MARKER_NAME" ]] && marker_tag="$(cat "$ROOT_DIR/$target/$MARKER_NAME")"
    if [[ "$force" != "--force" && -d "$ROOT_DIR/$target" ]]; then
      if [[ "$marker_tag" == "$tag" ]]; then
        log "$target: 展開済み (tag=$tag) のためスキップ"
        continue
      fi
      if [[ -n "$marker_tag" ]]; then
        log "$target: リリースタグが変わったため再取得します ($marker_tag -> $tag)"
      else
        log "$target: マーカーが無いため取得し直します"
      fi
    fi
    fetch_archive "$entry" "$tag"
  done
  log "fetch 完了 (tag=$tag)"
}

# ---------------------------------------------------------------- verify ----

cmd_verify() {
  local tag n i entry target ok=0
  tag="$(manifest_get 'm["release_tag"]')"
  n="$(manifest_get 'len(m["archives"])')"
  for (( i = 0; i < n; i++ )); do
    entry="$(manifest_get "m[\"archives\"][$i]")"
    target="$(entry_field "$entry" target)"
    if [[ ! -d "$ROOT_DIR/$target" ]]; then
      log "NG: $target/ なし"; ok=1
    elif [[ "$(cat "$ROOT_DIR/$target/$MARKER_NAME" 2>/dev/null)" != "$tag" ]]; then
      log "NG: $target/ のタグが manifest と一致しません"; ok=1
    else
      log "OK: $target/ (tag=$tag)"
    fi
  done
  return "$ok"
}

# ------------------------------------------------------------------ main ----

usage() {
  sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
}

case "${1:-}" in
  pack)   shift; cmd_pack "$@" ;;
  upload) cmd_upload ;;
  fetch)  shift || true; cmd_fetch "${1:-}" ;;
  ensure) cmd_fetch ;;
  verify) cmd_verify ;;
  *) usage ;;
esac
