# shellcheck shell=bash
# The tree the host pushed, unpacked to /opt/rag-system, and the data
# directories with the copy of the secrets.

# Build outputs and state live outside the source tree (PA-168): the tree is
# replaced on every setup, and with it the cargo target and
# the frontend build used to go, so every setup rebuilt everything while the
# services and the site had nothing to run from.
RAG_STATE_DIR=/var/lib/rag-system
FRONTEND_STATE_DIR=$RAG_STATE_DIR/frontend

# The two profiles differ in where the tree comes from and who builds it, and
# in nothing else of the build (architecture-review-dev-profile-2026-10-19.md).
# A production tree is the payload, root's, and root builds it in the workers
# phase. A dev tree is the host's repository mounted in its place after the
# workers phase, which the container's uid 1000 can write: what it holds (a
# build script, a proc-macro, a setup script) runs as the build user, never as
# root (security-review-fixes-2026-10-10.md SD-93), in the dev phase, into
# places of its own. Both run the same functions (BUILD_JOBS).
if [[ "${DEV_MODE:-false}" == "true" ]]; then
  BUILD_STATE_DIR=$RAG_STATE_DIR/dev
  BUILD_USER=rag-dev-build
else
  BUILD_STATE_DIR=$RAG_STATE_DIR
  BUILD_USER=root
fi
BUILD_HOME=$BUILD_STATE_DIR/build-home
BACKEND_TARGET_DIR=$BUILD_STATE_DIR/backend-target

# A command over the tree, as BUILD_USER: root's own environment for a
# production tree; for a dev tree the build user's, with an emptied
# environment and no way to gain privileges (setpriv). Arguments: the command.
as_build_user() {
  if [[ "$BUILD_USER" == root ]]; then
    "$@"
    return
  fi
  setpriv --reuid="$BUILD_USER" --regid="$BUILD_USER" --init-groups --no-new-privs -- \
    env -i HOME="$BUILD_HOME" TMPDIR="$BUILD_HOME/tmp" PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 "$@"
}

# The host pushes the archive while this phase runs (run_payload_parallel_phase):
# a push that failed or a host that went away leaves nothing to wait for.
REPO_ARCHIVE_WAIT_SECONDS=1800

wait_for_repo_archive() {
  local archive="$1" waited=0
  while [[ ! -s "$archive" ]]; do
    (( waited < REPO_ARCHIVE_WAIT_SECONDS )) ||
      die "ホストから木のアーカイブが ${REPO_ARCHIVE_WAIT_SECONDS} 秒たっても届きません ($archive)。ホストの側の payload-archive のログを見てください"
    sleep 1
    waited=$(( waited + 1 ))
  done
}

# Unpack into a staging tree and swap it in (PA-168). Running services keep the
# old tree's files open until they restart, and their binaries, venv and the
# published frontend are outside the tree, so nothing they use disappears.
unpack_repo() {
  local archive=/root/rag-system.tar.gz staging=/opt/rag-system.unpack previous=/opt/rag-system.previous
  log "Waiting for repository archive"
  wait_for_repo_archive "$archive"
  mkdir -p /var/lib/rag-system/files "$FS_MOUNT_POINT" /etc/rag-system
  # A dev setup removes its host source mount before this point; swapping a
  # tree that is still the host's repository would delete the repository.
  if mountpoint -q /opt/rag-system; then
    die "/opt/rag-system is a mount point (the dev source mount?); not replacing it"
  fi
  # The tree holds what root builds and runs (the backend's sources, the
  # support services' compose file), so it belongs to root. GNU tar
  # run by root restores the archive's owners by default, and the archive
  # carries the host user's uid, which inside the container is a user of its
  # own (ubuntu, uid 1000) that could then rewrite the tree
  # (security-review-fixes-2026-10-06.md SR-82). The modes go through umask 022 as
  # well, so nothing in the tree is writable by group or others.
  local -a untar=(tar --no-same-owner --no-same-permissions -xzf "$archive" -C "$staging")
  local saved_umask
  saved_umask="$(umask)"
  umask 022
  rm -rf "$staging" "$previous"
  mkdir -p "$staging"
  log "Unpacking application into $staging"
  "${untar[@]}" || { rm -rf "$staging"; die "木のアーカイブを展開できません。前の木 (/opt/rag-system) はそのままです"; }
  umask "$saved_umask"
  swap_tree "$staging" /opt/rag-system "$previous"
}

# Puts <new> in the place of <tree>: the tree that was there goes only once the
# new one is in, and comes back when it cannot be put there.
swap_tree() {  # <new> <tree> <where the old one goes meanwhile>
  local new="$1" tree="$2" previous="$3"
  if [[ -e "$tree" ]]; then
    mv "$tree" "$previous" || die "$tree を退かせません"
  fi
  if ! mv "$new" "$tree"; then
    if [[ -e "$previous" ]]; then mv "$previous" "$tree"; fi
    die "新しい木を $tree に置けません。前の木に戻しました"
  fi
  rm -rf "$previous"
}

# The bundles the host pushed (by sha256, only the ones the container did not
# have), unpacked into the tree for the build: every manifest at the root of
# the tree (setup/lib/assets.sh: the frontend's vendored runtimes, and
# the other products' crates and screen packages in vendor/). Nothing is fetched here. A bundle whose
# marker has its sha256 is left as it is (scripts/assets-dist.py;
# architecture-review-assets-dist-2026-10-18.md). The dev tree is the host's,
# which has them already.
ASSETS_CACHE=$RAG_STATE_DIR/assets-cache

unpack_assets() {
  local manifest
  [[ "${DEV_MODE:-false}" != "true" ]] || return 0
  while read -r manifest; do
    python3 /opt/rag-system/scripts/assets-dist.py unpack "$manifest" \
      --cache "$ASSETS_CACHE" --into /opt/rag-system || return 1
  done < <(asset_manifests /opt/rag-system)
}

# The data directory holds every user's files, metadata.db (names, owners,
# ACLs, share tokens), the settings DB (OIDC and API keys, Drive credentials)
# and Qdrant's data. The backend runs as root with UMask=0077, so what it
# creates now is 0600 / 0700; what an earlier backend made with the default
# umask is 0644 / 0755, and for that only the directories decide who may read
# it (security-review-2026-10-06.md SR-16). They are root's and 0700, and an
# earlier setup's 0755 ones are narrowed here as well. The processes that run
# as other users reach what they need another way: Docker's services get their
# directories as bind mounts, the rag-index unit gets its own bound
# into an otherwise empty data directory (index_unit_sandbox_lines). tmp/ and
# logs/ hold that unit's directories, so they are narrowed only after the unit
# is rewritten (secure_data_work_dirs).
prepare_data_dirs() {
  local dir="$RAG_CONTAINER_DATA_DIR" sub
  log "Preparing persistent data directories under $dir"
  mkdir -p \
    "$dir/identity/postgresql" \
    "$dir/identity/data" \
    "$dir/identity/certs" \
    "$dir/identity/templates"
  for sub in files metadata system qdrant identity tmp/uploads; do
    install -d -o root -g root -m 0700 "$dir/$sub"
  done
  # The databases themselves too, with their -wal / -shm. Not the blobs under
  # files/: there can be millions, and the directory already shuts them in.
  # A -wal or a temporary file that a running service removes meanwhile fails
  # the chmod, which is no harm: what counts is that none is left open.
  find "$dir/metadata" "$dir/system" -maxdepth 1 -ignore_readdir_race -type f -perm /077 -exec chmod go-rwx {} + || true
  [[ -z "$(find "$dir/metadata" "$dir/system" -maxdepth 1 -ignore_readdir_race -type f -perm /077 -print -quit)" ]] ||
    die "$dir の metadata/ か system/ に、root 以外が読めるファイルが残っています"
}

# 秘密の写し (0600)。ホストの <設定名>.secrets.env が失われても、次のセットアップが
# ここから読み戻す (PA-166)。値は base64 で書く: ホスト側は source せずに読むので、
# 1 行 1 値で引用の規則を持たない形にしておく。
write_setup_secrets_copy() {
  local dir="$RAG_CONTAINER_DATA_DIR/system" tmp name
  [[ -n "${RAG_SECRET_NAMES:-}" ]] || return 0
  mkdir -p "$dir"
  tmp="$(mktemp "$dir/.setup-secrets.XXXXXX")"
  {
    printf '# GENERATED by rag-container-install.sh -- setup secrets, base64 (async-setup.sh reads them back)\n'
    for name in $RAG_SECRET_NAMES; do
      [[ -n "${!name:-}" ]] || continue
      printf '%s=%s\n' "$name" "$(printf '%s' "${!name}" | base64 -w0)"
    done
  } >"$tmp"
  chmod 0600 "$tmp"
  mv -f "$tmp" "$dir/setup-secrets.env" || { rm -f "$tmp"; die "秘密の写しを置けません ($dir/setup-secrets.env)"; }
}
