# shellcheck shell=bash
# The builds: the backend and the frontend.

# cargo build --release --locked <arguments> in the backend's tree, into
# BACKEND_TARGET_DIR, as the build user (--locked: a Cargo.lock that is out of
# date is an error, not a file cargo rewrites in the tree). For a dev tree,
# what the build needs of root's toolchain (rustup's, in /root, which only
# root can enter) is copied where the build user can read it: hard links
# where the disk is the same one, so the copy costs nothing and a later
# `rustup update` (which puts new files beside the old) leaves it as it was.
cargo_build() {
  install_rust
  # shellcheck disable=SC1091
  source "$HOME/.cargo/env"
  cd /opt/rag-system/apps/backend-rs
  # The commit the tree is, for the backend's version: the host wrote it into
  # the archive (scripts/build-info.sh), and build.rs takes it from the
  # environment, where cargo compares it by value. A dev tree is the host's
  # own, whose git build.rs reads itself.
  local -a build_info=()
  if [[ -f /opt/rag-system/build-info.txt ]]; then
    # A file with no such line leaves the version unnamed, which build.rs says itself.
    mapfile -t build_info < <(grep -E '^RAG_BUILD_[A-Z_]+=' /opt/rag-system/build-info.txt || true)
  fi
  if [[ "$BUILD_USER" == root ]]; then
    env "${build_info[@]}" CARGO_TARGET_DIR="$BACKEND_TARGET_DIR" cargo build --release --locked "$@"
    return
  fi
  local toolchain="$BUILD_STATE_DIR/rust-toolchain" sysroot stamp
  sysroot="$(rustc --print sysroot)"
  stamp="$(rustc -vV | sha256sum | awk '{print $1}')"
  if [[ "$(cat "$toolchain/.stamp" 2>/dev/null || true)" != "$stamp" ]]; then
    rm -rf "$toolchain"
    cp -al "$sysroot" "$toolchain" 2>/dev/null || { rm -rf "$toolchain"; cp -a "$sysroot" "$toolchain"; }
    printf '%s\n' "$stamp" >"$toolchain/.stamp"
  fi
  mkdir -p "$BACKEND_TARGET_DIR"
  # What a root build left in the target (a cargo run by hand) is the user's again.
  if [[ -n "$(find "$BACKEND_TARGET_DIR" ! -user "$BUILD_USER" -print -quit)" ]]; then
    chown -R -h "$BUILD_USER:$BUILD_USER" "$BACKEND_TARGET_DIR"
  fi
  as_build_user env PATH="$toolchain/bin:/usr/local/bin:/usr/bin:/bin" "${build_info[@]}" \
    CARGO_HOME="$BUILD_HOME/cargo" CARGO_TARGET_DIR="$BACKEND_TARGET_DIR" \
    cargo build --release --locked "$@"
}

build_backend() {
  [[ "$INSTALL_BACKEND" == "true" ]] || return 0
  log "Building native Rust Backend"
  cargo_build --workspace --bins
}

# What the frontend's build reads, from the tree's root: vite.config.ts writes the
# policies of deploy/content-security-policies.env into the bundle and takes its proxy
# from deploy/proxy-routes.json (through vite.proxy.ts).
FRONTEND_BUILD_INPUTS=(
  apps/frontend-web/src apps/frontend-web/preview-runtime apps/frontend-web/index.html
  apps/frontend-web/vite.config.ts apps/frontend-web/vite.proxy.ts apps/frontend-web/vite.chunks.ts apps/frontend-web/precompress.mjs apps/frontend-web/package.json
  apps/frontend-web/tsconfig.json apps/frontend-web/tsconfig.app.json apps/frontend-web/tsconfig.node.json
  deploy/content-security-policies.env deploy/proxy-routes.json
  package.json pnpm-workspace.yaml pnpm-lock.yaml .npmrc
)

# One hash of their names and contents (run at the tree's root). An input that is not
# there is a failure: left out without a word, a change of it would never build again.
frontend_inputs_hash() {
  find "${FRONTEND_BUILD_INPUTS[@]}" ./*.manifest.json -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | awk '{print $1}'
}

# The frontend of a production tree (INSTALL_FRONTEND), published as the site
# Caddy serves. The tree is one pnpm workspace (pnpm-workspace.yaml, one
# pnpm-lock.yaml at its root; pnpm-workspace-2026-11-01.md): the install is the
# workspace's, narrowed to the app that is to be built (`--filter <package>...`:
# the app and what it uses; the frontend's package is named web_ui, and a
# directory selector did not install it), and the build is the app's.
build_web_apps() {
  [[ "$INSTALL_FRONTEND" == "true" ]] || return 0
  log "Building the frontend with native pnpm"
  install_frontend_toolchain
  mkdir -p /var/lib/rag-system/pnpm-store
  cd /opt/rag-system
  pnpm config set store-dir /var/lib/rag-system/pnpm-store
  # Skip a build when nothing that feeds it changed. Before this every setup
  # run paid tsc + Rollup and copied the 450 MB public/ tree into dist/
  # (efficiency-fixes-2026-09-19.md 段 7). The hash is the content of everything
  # the bundle depends on (git is not available in the container, so hash the
  # files themselves). The manifests at the root pin the bundles that are
  # unpacked into the tree (the vendored runtimes, and vendor/: the crates and
  # the screen package of AI-Router), so a new one changes the hash.
  local web_hash web_marker=/var/lib/rag-system/frontend-build.sha256
  web_hash="$(frontend_inputs_hash)" || die "画面のビルドの入力 (FRONTEND_BUILD_INPUTS) を読めません"
  # The bundle is kept outside the source tree (PA-168), so an unchanged
  # frontend is not rebuilt after the tree is replaced.
  if [[ -f "$FRONTEND_STATE_DIR/bundle/index.html" && "$web_hash" == "$(cat "$web_marker" 2>/dev/null || true)" ]]; then
    log "Frontend build is up to date; skipping pnpm install/build"
  else
    # dist may be the link to the published site left by an earlier run on
    # this tree; vite must not empty that.
    [[ -L apps/frontend-web/dist ]] && rm -f apps/frontend-web/dist
    pnpm install --frozen-lockfile --filter 'web_ui...' || die "画面の依存の取得 (pnpm install) に失敗しました。前のサイトはそのままです"
    build_frontend_site "$web_hash" "$web_marker"
  fi
  publish_frontend_site
  return 0
}

# The frontend's build, kept as a bundle outside the tree.
build_frontend_site() {  # <content hash> <marker file>
  local bundle="$FRONTEND_STATE_DIR/bundle"
  mkdir -p "$FRONTEND_STATE_DIR"
  # Node sizes its heap from the container's memory (a quarter of it): the
  # bundle needs about 4 GiB, so a container limited to 8 GiB ran out of heap
  # (2026-11-21, the demo). The size is named here, not left to the container.
  # A failed build stops the setup here (the caller may run this where `set -e`
  # does not reach), before the bundle, the published site or the marker is
  # touched: the site that was there stays, and the next run builds again. A
  # build that exits 0 without an index.html is no build either.
  (cd apps/frontend-web && NODE_OPTIONS="--max-old-space-size=6144" pnpm build) \
    || die "画面のビルド (pnpm build) に失敗しました。前のサイトはそのままで、ビルドの印は書いていません"
  [[ -f apps/frontend-web/dist/index.html ]] \
    || die "画面のビルドが index.html を作りませんでした。前のサイトはそのままで、ビルドの印は書いていません"
  # Beside each file, the copies Caddy sends (`precompressed`, 80-caddy.sh).
  node apps/frontend-web/precompress.mjs apps/frontend-web/dist \
    || die "画面のファイルを圧縮できませんでした (precompress.mjs)。前のサイトはそのままで、ビルドの印は書いていません"
  rm -rf "$bundle.new" "$bundle.old"
  cp -a apps/frontend-web/dist "$bundle.new" ||
    { rm -rf "$bundle.new"; die "画面のビルドを写せませんでした ($bundle.new)。前のサイトはそのままで、ビルドの印は書いていません"; }
  if [[ -e "$bundle" ]]; then mv "$bundle" "$bundle.old"; fi
  mv "$bundle.new" "$bundle"
  rm -rf "$bundle.old"
  printf '%s\n' "$1" >"$2"
}

# <directory>'s files into the new site <site>, whole or not at all: a disk that
# filled half way must not become the site.
site_tree_copy() {  # <directory> <site>
  cp -al "$1/." "$2/" 2>/dev/null || cp -a "$1/." "$2/" ||
    { rm -rf "$2"; die "公開するサイトに $1 を写せませんでした。前のサイトはそのままです"; }
}

# Publish the bundle plus public/ (vite.config.ts sets copyPublicDir=false) as a
# new site directory, then point "current" (Caddy's root) at it in one
# rename, so the site never disappears while it is replaced. public/ is
# hard-linked from the tree (instant, no second copy on disk); a copy when
# the two live on different filesystems.
publish_frontend_site() {
  local bundle="$FRONTEND_STATE_DIR/bundle" site
  site="$(mktemp -d "$FRONTEND_STATE_DIR/site.XXXXXX")"
  chmod 0755 "$site"
  site_tree_copy "$bundle" "$site"
  if [[ -d apps/frontend-web/public ]]; then
    site_tree_copy apps/frontend-web/public "$site"
  fi
  if ! { ln -sfn "$site" "$FRONTEND_STATE_DIR/current.new" &&
    mv -T "$FRONTEND_STATE_DIR/current.new" "$FRONTEND_STATE_DIR/current"; }; then
    rm -rf "$site"
    die "公開するサイトを替えられませんでした。前のサイトはそのままです"
  fi
  find "$FRONTEND_STATE_DIR" -mindepth 1 -maxdepth 1 -name 'site.*' ! -path "$site" -exec rm -rf {} +
}

# The tree of a dev setup, for the Vite unit (rag-frontend-dev), which installs
# and serves as its own user and never writes the tree as root: the
# node_modules of the workspace (the root's, which holds the packages, and each
# app's, which holds the links into it) are handed over to that user here, once
# for each setup. The one place root writes in the tree is those directories
# themselves: a symlink or file another user left there goes (rm -f does not
# follow it), the directory is made if it is missing, and chown -R -h changes
# owners without following a link. The pnpm store and home are the Vite user's
# too (the install hard-links node_modules from the store). The apps are
# pnpm-workspace.yaml's apps/*, and the unit's ReadWritePaths= names the same
# directories (a test reads the apps).
prepare_dev_frontend() {
  [[ "$INSTALL_FRONTEND" == "true" ]] || return 0
  install_frontend_toolchain
  local node_modules manifest
  local -a modules=(/opt/rag-system/node_modules)
  for manifest in /opt/rag-system/apps/*/package.json; do
    [[ -f "$manifest" ]] && modules+=("${manifest%/package.json}/node_modules")
  done
  for node_modules in "${modules[@]}"; do
    if [[ -L "$node_modules" || -f "$node_modules" ]]; then
      rm -f "$node_modules"
    fi
    [[ -d "$node_modules" ]] || mkdir "$node_modules"
    chown -R -h "$RAG_FRONTEND_DEV_USER:$RAG_FRONTEND_DEV_USER" "$node_modules"
  done
  mkdir -p "$BUILD_STATE_DIR/pnpm-store" "$BUILD_STATE_DIR/pnpm-home"
  chown -R -h "$RAG_FRONTEND_DEV_USER:$RAG_FRONTEND_DEV_USER" \
    "$BUILD_STATE_DIR/pnpm-store" "$BUILD_STATE_DIR/pnpm-home"
}
