#!/usr/bin/env bash
# native-stack-dist.sh — native-stack/ の配布物管理
#
# native-stack/ (プレビルドバイナリ + モデル) は git 管理外。
# 配布は GitHub Releases、モデルは Hugging Face から取得する。
# リポジトリには native-stack.manifest.json (タグ + sha256) だけをコミットする。
#
# コマンド:
#   dedupe   prebuilt-binaries 内の同一内容ファイルをハードリンク化 (約2.3GB削減)
#   pack     dedupe + tar.gz 作成 (native-stack/dist/) + manifest 更新
#   upload   GitHub Releases へ dist/ のアセットをアップロード
#   fetch    Releases からダウンロード・検証・展開 (展開済みの印があればスキップ)
#   models   モデルが無ければ Hugging Face からダウンロード・sha256検証
#   ensure   fetch + models (セットアップから呼ばれる冪等エントリポイント)
#   verify   ローカルの native-stack を manifest と照合
#
# 環境変数:
#   RAG_DIST_REPO          GitHub リポジトリ (既定: origin から自動判定)
#   RAG_NATIVE_STACK_DIR   native-stack の場所 (既定: リポジトリ直下)
#   GITHUB_TOKEN/GH_TOKEN  gh が無い環境で private リポジトリから curl 取得する際に使用
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
NATIVE_STACK_DIR="${RAG_NATIVE_STACK_DIR:-$ROOT_DIR/native-stack}"
DIST_DIR="$NATIVE_STACK_DIR/dist"
MANIFEST="$ROOT_DIR/native-stack.manifest.json"
MARKER="$NATIVE_STACK_DIR/.dist-release"
# 展開し終えた木ごとの完了マーカー (中身はリリースタグ。PA-180)
COMPLETE_DIR="$NATIVE_STACK_DIR/.dist-complete"
# GitHub Release のアセット上限 2GiB を確実に下回るよう分割する
SPLIT_BYTES=$((1900 * 1024 * 1024))

log() { printf '[native-stack-dist] %s\n' "$*" >&2; }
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

file_sha256() { sha256sum "$1" | awk '{print $1}'; }

curl_fetch() {
  # 非 TTY (セットアップログ経由) では進捗メーターを出さない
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

# ---------------------------------------------------------------- dedupe ----

cmd_dedupe() {
  [[ -d "$NATIVE_STACK_DIR/prebuilt-binaries" ]] || die "prebuilt-binaries がありません"
  log "同一内容ファイルをハードリンク化しています (1MiB 以上が対象)"
  python3 - "$NATIVE_STACK_DIR/prebuilt-binaries" <<'PY'
import hashlib, os, sys
from collections import defaultdict

root = sys.argv[1]
MIN_SIZE = 1024 * 1024

by_size = defaultdict(list)
for dirpath, _, names in os.walk(root):
    for name in names:
        path = os.path.join(dirpath, name)
        if os.path.islink(path) or not os.path.isfile(path):
            continue
        size = os.stat(path).st_size
        if size >= MIN_SIZE:
            by_size[size].append(path)

def digest(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()

saved = 0
linked = 0
for size, paths in by_size.items():
    if len(paths) < 2:
        continue
    by_hash = defaultdict(list)
    for path in paths:
        by_hash[digest(path)].append(path)
    for group in by_hash.values():
        group.sort()
        canonical = group[0]
        canonical_ino = os.stat(canonical).st_ino
        for dup in group[1:]:
            if os.stat(dup).st_ino == canonical_ino:
                continue
            tmp = dup + ".dedupe-tmp"
            os.link(canonical, tmp)
            os.replace(tmp, dup)
            saved += size
            linked += 1

print(f"hardlinked {linked} files, saved {saved / 1e9:.2f} GB", file=sys.stderr)
PY
}

# ------------------------------------------------------------------ pack ----

pack_one() {
  # $1: アーカイブ名  $2: tar 対象 (native-stack 相対)  残り: tar への追加引数
  local name="$1" target="$2"
  shift 2
  local out="$DIST_DIR/$name"
  log "パック中: $name <- $target"
  tar -C "$NATIVE_STACK_DIR" "$@" -cf - "$target" | gz -6 > "$out"
  log "$name: $(du -h "$out" | awk '{print $1}')"
}

cmd_pack() {
  local tag="${1:-native-stack-$(date +%Y%m%d)}"
  cmd_dedupe
  mkdir -p "$DIST_DIR"
  rm -f "$DIST_DIR"/*.tar.gz "$DIST_DIR"/*.tar.gz.part* 2>/dev/null || true

  # native: ソースツリー。ビルド成果物とモデル実体は含めない
  # (モデルは Hugging Face から、バイナリは prebuilt-binaries から供給される)
  pack_one native-src.tar.gz native \
    --exclude='native/*/build' \
    --exclude='native/*/build-*' \
    --exclude='__pycache__' \
    --exclude='.git' \
    --exclude='native/*/models/*.bin' \
    --exclude='native/*/models/*.gguf'

  # prebuilt-binaries: dedupe 済みハードリンクは tar 内で1回だけ格納される
  pack_one prebuilt-binaries.tar.gz prebuilt-binaries

  # 2GiB 超のアーカイブは分割 (GitHub Release のアセット上限対策)
  local archive
  for archive in "$DIST_DIR"/*.tar.gz; do
    if (( $(stat -c%s "$archive") > SPLIT_BYTES )); then
      log "$(basename "$archive") は 2GiB 制限を超えるため分割します"
      split -b "$SPLIT_BYTES" -d -a 2 "$archive" "$archive.part"
    fi
  done

  write_manifest "$tag"
  # 手元の木がこのタグの中身そのもの
  mark_target_complete native "$tag"
  mark_target_complete prebuilt-binaries "$tag"
  log "pack 完了。次: scripts/native-stack-dist.sh upload"
}

write_manifest() {
  local tag="$1"
  log "manifest を生成しています: $MANIFEST"
  python3 - "$MANIFEST" "$DIST_DIR" "$NATIVE_STACK_DIR" "$tag" "$(repo_slug)" <<'PY'
import hashlib, json, os, sys

manifest_path, dist_dir, stack_dir, tag, repo = sys.argv[1:6]

def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()

def describe(path):
    return {"name": os.path.basename(path),
            "size": os.path.getsize(path),
            "sha256": sha256_of(path)}

# アーカイブ (分割された場合は parts にパート情報を持つ)
archives = []
targets = {"native-src.tar.gz": "native",
           "prebuilt-binaries.tar.gz": "prebuilt-binaries"}
for name, target in targets.items():
    whole = os.path.join(dist_dir, name)
    if not os.path.exists(whole):
        raise SystemExit(f"missing archive: {whole}")
    entry = describe(whole)
    entry["target"] = target
    parts = sorted(p for p in os.listdir(dist_dir) if p.startswith(name + ".part"))
    entry["parts"] = [describe(os.path.join(dist_dir, p)) for p in parts]
    archives.append(entry)

# モデル: ローカルにあれば実測、無ければ既存 manifest の値を引き継ぐ
MODEL_URLS = {
    "native/whisper.cpp/models/ggml-large-v3-turbo.bin":
        "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin",
    "native/llama.cpp/models/bge-m3-q8_0.gguf":
        "https://huggingface.co/ggml-org/bge-m3-Q8_0-GGUF/resolve/main/bge-m3-q8_0.gguf",
}
previous = {}
if os.path.exists(manifest_path):
    with open(manifest_path) as f:
        previous = {m["path"]: m for m in json.load(f).get("models", [])}

models = []
for rel, url in MODEL_URLS.items():
    local = os.path.join(stack_dir, rel)
    if os.path.exists(local):
        models.append({"path": rel, "url": url,
                       "size": os.path.getsize(local),
                       "sha256": sha256_of(local)})
    elif rel in previous:
        models.append(previous[rel])
    else:
        raise SystemExit(f"model missing locally and not in previous manifest: {rel}")

manifest = {"version": 1, "repo": repo, "release_tag": tag,
            "archives": archives, "models": models}
with open(manifest_path, "w") as f:
    json.dump(manifest, f, indent=2)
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

  # 分割されたアーカイブはパートのみ、それ以外は本体をアップロードする
  local -a assets=()
  local archive
  for archive in "$DIST_DIR"/*.tar.gz; do
    if compgen -G "$archive.part*" >/dev/null; then
      assets+=("$archive".part*)
    else
      assets+=("$archive")
    fi
  done
  (( ${#assets[@]} > 0 )) || die "dist/ にアーカイブがありません。先に pack を実行してください"

  if ! gh release view "$tag" -R "$repo" >/dev/null 2>&1; then
    log "リリース $tag を作成します ($repo)"
    gh release create "$tag" -R "$repo" --title "native-stack $tag" \
      --notes "native-stack prebuilt binaries. scripts/native-stack-dist.sh fetch で取得します。" \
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

target_complete_tag() { cat "$COMPLETE_DIR/$1" 2>/dev/null || true; }

mark_target_complete() {
  mkdir -p "$COMPLETE_DIR"
  printf '%s\n' "$2" >"$COMPLETE_DIR/$1"
}

fetch_archive() {
  # $1: アーカイブの manifest エントリ (JSON)  $2: リリースタグ
  local entry="$1" tag="$2"
  local name sha256 target
  name="$(python3 -c "import json,sys; print(json.loads(sys.argv[1])['name'])" "$entry")"
  sha256="$(python3 -c "import json,sys; print(json.loads(sys.argv[1])['sha256'])" "$entry")"
  target="$(python3 -c "import json,sys; print(json.loads(sys.argv[1])['target'])" "$entry")"

  mkdir -p "$DIST_DIR"
  local whole="$DIST_DIR/$name"
  local n_parts
  n_parts="$(python3 -c "import json,sys; print(len(json.loads(sys.argv[1])['parts']))" "$entry")"

  if (( n_parts > 0 )); then
    local i part_name part_sha
    rm -f "$whole"
    for (( i = 0; i < n_parts; i++ )); do
      part_name="$(python3 -c "import json,sys; print(json.loads(sys.argv[1])['parts'][$i]['name'])" "$entry")"
      part_sha="$(python3 -c "import json,sys; print(json.loads(sys.argv[1])['parts'][$i]['sha256'])" "$entry")"
      download_asset "$part_name" "$DIST_DIR/$part_name"
      verify_sha256 "$DIST_DIR/$part_name" "$part_sha"
      cat "$DIST_DIR/$part_name" >> "$whole"
      rm -f "$DIST_DIR/$part_name"
    done
  else
    download_asset "$name" "$whole"
  fi

  verify_sha256 "$whole" "$sha256"
  # 同じディスクの一時ディレクトリに展開し、最後まで展開できてから入れ替える
  # (PA-180)。以前はその場で展開していたので、途中で失敗すると壊れた木が残り、
  # 次の fetch は「存在する」としてそれを使い続けた。入れ替えの間は古い木と
  # 新しい木が両方ディスクに載る。
  local staging old=""
  staging="$(mktemp -d "$NATIVE_STACK_DIR/.fetch-$target.XXXXXX")"
  log "展開中: $name -> $NATIVE_STACK_DIR/$target"
  if ! gz -dc "$whole" | tar -C "$staging" -xf -; then
    rm -rf "$staging"
    die "展開に失敗しました: $name"
  fi
  if [[ ! -d "$staging/$target" ]]; then
    rm -rf "$staging"
    die "アーカイブに $target/ がありません: $name"
  fi
  rm -f "$whole"
  if [[ -e "$NATIVE_STACK_DIR/$target" ]]; then
    old="$NATIVE_STACK_DIR/.old-$target.$$"
    mv "$NATIVE_STACK_DIR/$target" "$old"
  fi
  mv "$staging/$target" "$NATIVE_STACK_DIR/$target"
  rm -rf "$staging" ${old:+"$old"}
  mark_target_complete "$target" "$tag"
}

cmd_fetch() {
  local force="${1:-}"
  local tag
  tag="$(manifest_get 'm["release_tag"]')"
  mkdir -p "$NATIVE_STACK_DIR"

  local marker_tag=""
  [[ -f "$MARKER" ]] && marker_tag="$(cat "$MARKER")"

  # 前の実行が途中で止まって残した展開途中・入れ替え途中のもの
  find "$NATIVE_STACK_DIR" -maxdepth 1 \( -name '.fetch-*' -o -name '.old-*' \) -exec rm -rf {} +

  local n i entry target complete_tag
  n="$(manifest_get 'len(m["archives"])')"
  local fetched=0
  for (( i = 0; i < n; i++ )); do
    entry="$(manifest_get "m[\"archives\"][$i]")"
    target="$(python3 -c "import json,sys; print(json.loads(sys.argv[1])['target'])" "$entry")"
    complete_tag="$(target_complete_tag "$target")"
    if [[ "$force" != "--force" && -d "$NATIVE_STACK_DIR/$target" ]]; then
      # スキップしてよいのは、最後まで展開した印がこのタグで残っている木だけ。
      if [[ "$complete_tag" == "$tag" ]]; then
        log "$target: 展開済み ($tag) のためスキップ"
        continue
      elif [[ -n "$complete_tag" ]]; then
        log "$target: リリースタグが変わったため再取得します ($complete_tag -> $tag)"
      elif [[ -n "$marker_tag" && "$marker_tag" != "$tag" ]]; then
        log "$target: リリースタグが変わったため再取得します ($marker_tag -> $tag)"
      else
        # 完了の印が無い木: 印を書く前の版で取ったものか、手元で作った木
        # (pack する側)。どちらとも決められないので使う。今の版の fetch は
        # 途中で止まっても木を残さないので、この木が増えることはない。
        log "$target: 完了の印が無い既存の木を使います (壊れていれば fetch --force)"
        continue
      fi
    fi
    fetch_archive "$entry" "$tag"
    fetched=1
  done

  (( fetched )) && printf '%s\n' "$tag" > "$MARKER"
  log "fetch 完了 (tag=$tag)"
}

# ---------------------------------------------------------------- models ----

cmd_models() {
  local n i path url sha256 size dest tmp
  n="$(manifest_get 'len(m["models"])')"
  for (( i = 0; i < n; i++ )); do
    path="$(manifest_get "m[\"models\"][$i][\"path\"]")"
    url="$(manifest_get "m[\"models\"][$i][\"url\"]")"
    sha256="$(manifest_get "m[\"models\"][$i][\"sha256\"]")"
    size="$(manifest_get "m[\"models\"][$i][\"size\"]")"
    dest="$NATIVE_STACK_DIR/$path"

    if [[ -f "$dest" && "$(stat -c%s "$dest")" == "$size" ]]; then
      log "モデルあり: $path"
      continue
    fi
    log "モデルをダウンロード中: $path"
    mkdir -p "$(dirname "$dest")"
    tmp="$dest.downloading"
    curl_fetch -o "$tmp" "$url"
    verify_sha256 "$tmp" "$sha256"
    mv "$tmp" "$dest"
    log "モデル取得完了: $path"
  done
}

# ---------------------------------------------------------------- verify ----

cmd_verify() {
  local n i path sha256 dest ok=0
  n="$(manifest_get 'len(m["models"])')"
  for (( i = 0; i < n; i++ )); do
    path="$(manifest_get "m[\"models\"][$i][\"path\"]")"
    sha256="$(manifest_get "m[\"models\"][$i][\"sha256\"]")"
    dest="$NATIVE_STACK_DIR/$path"
    if [[ ! -f "$dest" ]]; then
      log "NG: モデルなし $path"; ok=1; continue
    fi
    if [[ "$(file_sha256 "$dest")" == "$sha256" ]]; then
      log "OK: $path"
    else
      log "NG: sha256 不一致 $path"; ok=1
    fi
  done
  local target
  for target in native prebuilt-binaries; do
    if [[ -d "$NATIVE_STACK_DIR/$target" ]]; then
      log "OK: $target/"
    else
      log "NG: $target/ なし"; ok=1
    fi
  done
  return "$ok"
}

# ------------------------------------------------------------------ main ----

cmd_ensure() {
  cmd_fetch
  cmd_models
}

usage() {
  sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
}

case "${1:-}" in
  dedupe) cmd_dedupe ;;
  pack)   shift; cmd_pack "$@" ;;
  upload) cmd_upload ;;
  fetch)  shift || true; cmd_fetch "${1:-}" ;;
  models) cmd_models ;;
  ensure) cmd_ensure ;;
  verify) cmd_verify ;;
  *) usage ;;
esac
