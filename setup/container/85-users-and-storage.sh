# shellcheck shell=bash
# The services' users, and what each unit may see of the storage.

# The process that reads the files the users uploaded for the index (the
# index worker) runs as a user of its own instead of root (PA-178). It opens no
# database or storage pool: files reach it over HTTP. It holds the full token
# (FS_INTERNAL_API_TOKEN) and so runs as rag-index, and nothing else of the
# node shares its uid (security-review-2026-10-06.md SR-37): a process can read
# the environment (/proc/<pid>/environ) of any other process of its uid,
# ProtectProc= or not. What it writes is its HOME and
# $RAG_CONTAINER_DATA_DIR/tmp/index and logs/native-index. RAG-System runs no
# AI service: what the index asks of one it asks of AI-Router, on another
# machine.
RAG_INDEX_USER=rag-index
RAG_INDEX_HOME=/var/lib/rag-index

ensure_service_user() {  # <user> <home>
  if ! id "$1" >/dev/null 2>&1; then
    useradd --system --user-group --home-dir "$2" --shell /usr/sbin/nologin "$1"
  fi
}

# The user the backend runs its converters as: ffmpeg, ffprobe, ImageMagick,
# exiftool, heif-thumbnailer, JxrDecApp and rsvg-convert (apps/backend-rs/core/src/converter.rs,
# security-review-2026-10-06.md SR-44). The backend is root and starts them on
# whatever was uploaded. As this user they cannot open the data directory
# (root's, 0700) and are handed the files as descriptors. No login and no
# home: a converter's HOME is its workspace, a directory the backend makes
# under RAG_CONVERT_WORKSPACES (root's 0711) and gives this user (0700).
# video / render for a GPU whose device nodes are not 0666 (the LXD ones are,
# ensure_lxd_gpu_device). The name and the place (RAG_CONVERT_USER,
# RAG_CONVERT_WORKSPACES) are setup/constants.json's, which the backend reads too.

# The group that may connect to the converter broker's socket (rag-convert.socket,
# mode 0660): rag-index, which calls it. Open to every local
# user, the socket let any of them hold its 32 connections and stop the
# conversions of every document (security-review-2026-10-10.md SD-16). The name
# (RAG_CONVERT_CLIENTS_GROUP) is setup/constants.json's.

ensure_convert_clients_group() {
  getent group "$RAG_CONVERT_CLIENTS_GROUP" >/dev/null 2>&1 || groupadd --system "$RAG_CONVERT_CLIENTS_GROUP"
  usermod -a -G "$RAG_CONVERT_CLIENTS_GROUP" "$RAG_INDEX_USER"
}

# dev only: the user the Vite dev server runs as (security-review-2026-10-07.md
# SC-79). The source tree is the host's repository, writable by the
# container's uid 1000; root ran pnpm and Vite from it.
RAG_FRONTEND_DEV_USER=rag-frontend-dev

ensure_frontend_dev_user() {
  if ! id "$RAG_FRONTEND_DEV_USER" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$RAG_FRONTEND_DEV_USER"
  fi
}

# dev only: BUILD_USER, the user that builds what the tree holds (the backend
# with cargo, the pnpm version)
# in place of root (as_build_user). It owns the build outputs and its own
# home; the tree only reads. Its home is under the dev state directory, as the
# cargo target is.
ensure_dev_build_user() {
  if ! id "$BUILD_USER" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir "$BUILD_HOME" --shell /usr/sbin/nologin "$BUILD_USER"
  fi
  # root touches only the home itself (its parent is root's). What is inside
  # is the user's, so the temporary directory is made as that user: an
  # `install -d` as root would follow a link the user put there.
  install -d -o "$BUILD_USER" -g "$BUILD_USER" -m 0700 "$BUILD_HOME"
  as_build_user mkdir -p -m 0700 "$BUILD_HOME/tmp"
}

ensure_converter_user() {
  local group
  if ! id "$RAG_CONVERT_USER" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$RAG_CONVERT_USER"
  fi
  for group in video render; do
    if getent group "$group" >/dev/null 2>&1; then
      usermod -a -G "$group" "$RAG_CONVERT_USER"
    fi
  done
  install -d -o root -g root -m 0711 "$RAG_CONVERT_WORKSPACES"
}

# The stdio MCP servers of the chat (the harness's `mcp`): there is no user of
# theirs. Each server runs as a uid of its own from the pool
# RAG_SYSTEM_MCP_UID_FIRST..LAST, no account's, and the backend makes it a home,
# RAG_SYSTEM_MCP_HOME/<name>, which that uid owns (0700): the same uid each time the
# server starts. This is the directory of the homes: root's, and 0711, so that a
# server reaches its own home by name and cannot list the others'. The uids are
# claimed in RAG_SYSTEM_MCP_UID_CLAIMS (under /run/rag-system, which tmpfiles
# makes). The pool is held to the egress proxy by the loopback guard
# (write_loopback_guard). (`ai_chat_base::confine`,
# ai-chat-move-back-c11b-2026-11-21.md.)
ensure_mcp_home() {
  install -d -o root -g root -m 0711 "$RAG_SYSTEM_MCP_HOME"
}

# The chat's browsers (a Chromium for each user, `ai_chat_base::confine::BROWSER`,
# browser-server-chromium-2026-11-29.md): as the MCP servers, no user of theirs.
# Each user's browser runs as a uid of its own from RAG_SYSTEM_BROWSER_UID_FIRST..LAST,
# and its home RAG_SYSTEM_BROWSER_HOME/<the user's uid> (that uid's, 0700) is the
# browser's profile: the user's logins stay there. RAG_SYSTEM_BROWSER_STATE is root's
# alone (0700): what the backend carries over a browser's restart (its session cookies),
# out of the browser's reach. The pool is held to its egress proxy by the loopback guard.
ensure_browser_homes() {
  install -d -o root -g root -m 0711 "$RAG_SYSTEM_BROWSER_HOME"
  install -d -o root -g root -m 0700 "$RAG_SYSTEM_BROWSER_STATE"
}

# A directory of one of these users under the data directory: 0700 and theirs,
# with whatever an earlier run (as another user) left in it.
service_work_dir() {  # <user> <path under the data directory>
  local path="$RAG_CONTAINER_DATA_DIR/$2"
  install -d -o "$1" -g "$1" -m 0700 "$path"
  # Only what is not theirs yet: the running worker's own files come and go
  # under this, and a chown of one that has just gone is a failure.
  find "$path" -ignore_readdir_race \( ! -user "$1" -o ! -group "$1" \) -exec chown -h "$1:$1" {} +
}

ensure_parser_users() {
  ensure_service_user "$RAG_INDEX_USER" "$RAG_INDEX_HOME"
  install -d -m 0700 -o "$RAG_INDEX_USER" -g "$RAG_INDEX_USER" "$RAG_INDEX_HOME"
  service_work_dir "$RAG_INDEX_USER" tmp/index
  service_work_dir "$RAG_INDEX_USER" logs/native-index
  write_tmpfiles_conf
  systemd-tmpfiles --create /etc/tmpfiles.d/rag-system.conf
  # The user above, in the group of the converter broker's socket. A service
  # picks the group up when it starts (the restarts below).
  ensure_convert_clients_group
  ensure_mcp_home
  ensure_browser_homes
}

# /run/rag-system, the runtime directory of the setup's units.
write_tmpfiles_conf() {
  emit_file /etc/tmpfiles.d/rag-system.conf 0644 <<EOF
d /run/rag-system 0755 root root -
EOF
}

# tmp/ and logs/ hold the rag-index unit's directories, which systemd
# binds into its otherwise empty data directory (parser_unit_sandbox_lines), so
# that user never walks tmp/ or logs/ themselves; root's work there (uploads,
# conversions, the chat's files, ai_chat_trace.log) is nobody else's
# (security-review-2026-10-06.md SR-16). Narrowed only once the units are
# rewritten: the units of an earlier setup reach their directories through
# these.
secure_data_work_dirs() {
  local sub
  for sub in tmp logs; do
    install -d -o root -g root -m 0700 "$RAG_CONTAINER_DATA_DIR/$sub"
  done
}

# The data mount's top directory is the host's RAG_DATA_DIR, the same inode,
# so its mode is what the host's other users get (security-review-2026-10-06.md
# SR-41). Everything under it is written 0755/0644, so a host account could
# read every user's files, metadata.db and Qdrant's data. Only root may list
# it. Docker's services get their directories as bind mounts, and systemd binds
# the rag-index unit's directories into an empty data directory of its own
# (SR-16), so none of them walks this one. The host side (claim_data_mount_root)
# has already made the directory root's.
secure_data_mount_top() {
  local dir="$RAG_CONTAINER_DATA_DIR"
  # Data kept in LXD's storage is out of the host users' reach.
  mountpoint -q "$dir" || return 0
  chown 0:0 "$dir" || die "$dir を root の物にできない (claim_data_mount_root はホストで済んだはず)"
  chmod 0700 "$dir" || die "$dir を 0700 にできない"
  # --set replaces the whole ACL and -k drops a default ACL someone put on the
  # host directory. A file system without POSIX ACLs has none to drop.
  setfacl -k --set "u::rwx,g::---,o::---" "$dir" || true
}

# User= lines for the index worker's unit. The GPU nodes are 0666
# (ensure_lxd_gpu_device); video / render are added for devices passed in some
# other way.
service_user_lines() {  # <user>
  local groups="" group
  for group in video render; do
    if rendering || getent group "$group" >/dev/null 2>&1; then
      groups+="${groups:+ }$group"
    fi
  done
  printf 'User=%s\nGroup=%s\n' "$1" "$1"
  [[ -n "$groups" ]] && printf 'SupplementaryGroups=%s\n' "$groups"
  return 0
}

# True when a unit may hide <path>: a plain absolute path (systemd splits these
# settings on blanks, and reads ':' and '%' itself) that neither is nor holds
# anything the units run from or write to.
unit_may_hide() {
  local path="$1" needed
  [[ "$path" =~ ^/[A-Za-z0-9._@+/-]+$ ]] || return 1
  for needed in "$RAG_CONTAINER_DATA_DIR" /opt/rag-system "$RAG_STATE_DIR" \
    "$RAG_INDEX_HOME" /run /usr /etc /bin /sbin /lib /lib64 /proc /sys /dev /tmp /var/tmp; do
    [[ "$needed" == "$path" || "$needed" == "$path"/* ]] && return 1
  done
  return 0
}

# Storage and databases that FS_BACKENDS and FS_SYSTEM_CONFIG_DB put outside
# the data directory, one per line: "d <directory>" for a backend's directory,
# a pool or a cache, "f <file>" for a database (with its -wal / -shm /
# -journal).
storage_paths_outside_data_dir() {
  python3 - "${FS_BACKENDS:-[]}" "${FS_SYSTEM_CONFIG_DB:-}" "$RAG_CONTAINER_DATA_DIR" <<'PY'
import json, os, sys

data = os.path.normpath(sys.argv[3])
found = []


def add(path, database=False):
    if not isinstance(path, str) or not os.path.isabs(path):
        return
    path = os.path.normpath(path)
    if path == data or path.startswith(data + "/"):
        return
    if database:
        found.extend(("f", path + suffix) for suffix in ("", "-wal", "-shm", "-journal"))
    else:
        found.append(("d", path))


try:
    backends = json.loads(sys.argv[1] or "[]")
except ValueError:
    backends = []
for backend in backends if isinstance(backends, list) else []:
    if not isinstance(backend, dict):
        continue
    add(backend.get("path"))
    add(backend.get("google_cache_dir"))
    for pool in backend.get("storage_pools") or []:
        if isinstance(pool, dict):
            add(pool.get("path"))
config_db = sys.argv[2]
add(config_db, database=True)
for kind, path in dict.fromkeys(found):
    print(kind, path)
PY
}

# The sandbox of the rag-index unit (security-review-2026-10-06.md SR-16).
# ProtectSystem=strict leaves it its HOME and the paths given here. The data
# directory is an empty read-only tmpfs with only the directories the process
# writes bound into it, so the storage pool, metadata.db, the settings DB and
# Qdrant's data are not there at all, whatever modes the backend gave them.
# What lies outside the data directory is hidden by the drop-in
# storage-hide.conf (parser_unit_hide_lines), not here: it changes when the
# admin adds storage, and the backend writes that file again then
# (apply_storage_hide).
# ProtectProc=invisible hides other users' processes; between processes of one
# uid it does nothing (SR-37 gives the index worker a user of its own), and
# PrivatePIDs=yes (systemd 257: require_private_pids) gives the unit a PID
# namespace of its own.
parser_unit_sandbox_lines() {  # <home> <BindPaths= value, or ""> <more ReadWritePaths=, or "">
  local home="$1" binds="$2" writable="$3"
  printf '%s\n' NoNewPrivileges=yes PrivateTmp=yes ProtectSystem=strict ProtectProc=invisible PrivatePIDs=yes
  # What this unit runs reads files that anyone could have made. A taken-over
  # parser had the whole of the kernel's system calls and could make itself a
  # user namespace: now the calls of a service (@system-service: no mount, no
  # ptrace, no bpf, no perf, no module, no reboot), none in another
  # architecture, and no new namespace; a refused call is an error, not a kill
  # (SD-61).
  printf '%s\n' SystemCallFilter=@system-service SystemCallErrorNumber=EPERM SystemCallArchitectures=native RestrictNamespaces=yes
  printf 'ReadWritePaths=%s\n' "$home${writable:+ $writable}"
  printf 'TemporaryFileSystem=%s:ro\n' "$RAG_CONTAINER_DATA_DIR"
  [[ -n "$binds" ]] && printf 'BindPaths=%s\n' "$binds"
  return 0
}

# True when a unit may hide the directory <path> as a whole, which only a place
# in the table below may be: where storage is put (a mount, a disk, a share,
# a home), not the system's own directories. It may be hidden (unit_may_hide),
# it is not inside what the units run from or write to either, it is there
# (systemd makes a mount point that is missing, on the host's disk), and it is
# in one of these.
unit_may_hide_parent() {
  local path="$1" needed place
  unit_may_hide "$path" && [[ -d "$path" ]] || return 1
  for needed in "$RAG_CONTAINER_DATA_DIR" /opt/rag-system "$RAG_STATE_DIR" \
    "$RAG_INDEX_HOME" /run /usr /etc /bin /sbin /lib /lib64 /proc /sys /dev /tmp /var/tmp; do
    [[ "$path" == "$needed"/* ]] && return 1
  done
  # (RAG_STORAGE_HIDE_PLACES replaces the table: the test of this function.)
  for place in ${RAG_STORAGE_HIDE_PLACES:-/mnt /media /srv /data /storage /home}; do
    [[ "$path" == "$place" || "$path" == "$place"/* ]] && return 0
  done
  return 1
}

# The lines of storage-hide.conf: what lies outside the data directory, out of
# the sight of the index worker and the converters. The FUSE mount's parent; the storage set elsewhere
# (FS_BACKENDS, FS_SYSTEM_CONFIG_DB), by the directory that holds it, which a
# place the table allows (unit_may_hide_parent) hides whole, so that storage
# put beside it later is hidden too (security-review-2026-10-10.md SD-54), else
# by its own name; a database by its own name. One that cannot be hidden at all
# is said so. Worked out once for all the units.
parser_unit_hide_lines() {
  local mount_point="${FS_MOUNT_POINT:-/mnt/rag}" mount_parent entry kind path parent line pass
  local -a covered=() entries=()
  mount_parent="$(dirname "$mount_point")"
  if [[ "$mount_point" == "$RAG_CONTAINER_DATA_DIR"/* ]]; then
    :
  elif unit_may_hide "$mount_parent"; then
    printf 'TemporaryFileSystem=%s:ro\n' "$mount_parent"
    covered+=("$mount_parent")
  else
    log "WARNING: FS_MOUNT_POINT の親 ($mount_parent) は隠せないので、index worker から FUSE のマウントが見える" >&2
  fi
  mapfile -t entries < <(storage_paths_outside_data_dir)
  # The directories first, so that a database file inside one that is hidden
  # whole is not named again.
  for pass in d f; do
    for entry in "${entries[@]}"; do
      kind="${entry%% *}"
      path="${entry#* }"
      [[ "$kind" == "$pass" ]] || continue
      # Under a directory that is hidden whole already.
      for parent in "${covered[@]}"; do
        [[ "$path" == "$parent" || "$path" == "$parent"/* ]] && continue 2
      done
      parent="$(dirname "$path")"
      if [[ "$kind" == d ]] && unit_may_hide_parent "$parent"; then
        line="TemporaryFileSystem=${parent}:ro"
        covered+=("$parent")
      elif unit_may_hide "$path"; then
        line="InaccessiblePaths=-${path}"
      else
        log "WARNING: $path は index worker から隠せない (サービスが使う場所を含むか、systemd が読めない文字がある)" >&2
        continue
      fi
      printf '%s\n' "$line"
    done
  done
  return 0
}

# The units that hide the storage (parser_unit_hide_lines): the index worker
# and the converter broker's run.
parser_hiding_units() {
  printf '%s\n' rag-index-worker 'rag-convert@'
}

# Write storage-hide.conf (a drop-in) for each of those units, or for the ones
# named. With --restart, a unit whose file changed and that is running is
# restarted: systemd reads a drop-in when it starts the unit, so storage the
# admin adds to the settings is hidden from the index worker only then. The
# broker's run starts anew each time, and needs none. Run by the setup, and by
# the backend whenever its settings are saved or it starts
# (/usr/local/lib/rag-system/apply-storage-hide, install_storage_hide_tool),
# from the same functions.
# shellcheck disable=SC2120 # the tool install_storage_hide_tool writes passes its arguments
apply_storage_hide() {  # [--restart] [unit...]
  local restart=false
  if [[ "${1:-}" == "--restart" ]]; then
    restart=true
    shift
  fi
  (
    flock 9
    apply_storage_hide_locked "$restart" "$@"
  ) 9>"${RAG_STORAGE_HIDE_LOCK:-/run/rag-storage-hide.lock}"
}

apply_storage_hide_locked() {  # <restart: true|false> [unit...]
  local restart="$1" unit_dir="${RAG_UNIT_DIR:-/etc/systemd/system}" hide unit conf new
  shift
  local -a units=("$@") changed=()
  [[ ${#units[@]} -gt 0 ]] || mapfile -t units < <(parser_hiding_units)
  hide="$(parser_unit_hide_lines)"
  new="[Service]"$'\n'"${hide:+$hide$'\n'}"
  for unit in "${units[@]}"; do
    [[ -e "$unit_dir/$unit.service" ]] || continue
    conf="$unit_dir/$unit.service.d/storage-hide.conf"
    if [[ -f "$conf" && "$(cat "$conf"; echo x)" == "${new}x" ]]; then
      continue
    fi
    install -d -o root -g root -m 0755 "$unit_dir/$unit.service.d"
    printf '%s' "$new" >"$conf.new"
    chmod 0644 "$conf.new"
    mv -f "$conf.new" "$conf"
    changed+=("$unit")
  done
  [[ ${#changed[@]} -gt 0 ]] || return 0
  systemctl daemon-reload
  [[ "$restart" == "true" ]] || return 0
  for unit in "${changed[@]}"; do
    [[ "$unit" == *@ ]] && continue
    systemctl try-restart "$unit.service" ||
      log "WARNING: $unit を起動し直せなかった。次の起動から、足した置き場が隠れる"
  done
  return 0
}

# What the backend runs after its settings are saved (and when it starts): the
# functions above as they are, with the paths of this setup. The backend hands
# it FS_BACKENDS (the directories and databases of the storage), FS_MOUNT_POINT
# and FS_SYSTEM_CONFIG_DB in its environment.
install_storage_hide_tool() {
  local dir tool="$RAG_STORAGE_HIDE_TOOL"
  dir="$(dirname "$tool")"
  install -d -o root -g root -m 0755 "$dir"
  {
    printf '#!/usr/bin/env bash\n# Written by async-setup.sh (install_storage_hide_tool); the next setup writes it again.\nset -euo pipefail\n'
    printf 'RAG_CONTAINER_DATA_DIR=%q\nRAG_STATE_DIR=%q\nRAG_INDEX_HOME=%q\n' \
      "$RAG_CONTAINER_DATA_DIR" "$RAG_STATE_DIR" "$RAG_INDEX_HOME"
    # shellcheck disable=SC2016 # the line is written into the tool as it is
    printf ': "${FS_MOUNT_POINT:=%s}"\n' "${FS_MOUNT_POINT:-/mnt/rag}"
    printf 'log() { printf "%%s\\n" "$*" >&2; }\n'
    declare -f unit_may_hide unit_may_hide_parent storage_paths_outside_data_dir parser_unit_hide_lines \
      parser_hiding_units apply_storage_hide apply_storage_hide_locked
    printf 'apply_storage_hide "$@"\n'
  } >"$tool.new"
  chown root:root "$tool.new"
  chmod 0755 "$tool.new"
  mv -f "$tool.new" "$tool"
}
