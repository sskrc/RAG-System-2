# shellcheck shell=bash
# The services' users, and what each unit may see of the storage.

# The processes that parse files the users uploaded (OCR / face / CLIP, the
# whisper service, the embedding server and the index worker) run as users of
# their own instead of root (PA-178). None of them opens a database or the
# storage pool: files reach them over HTTP. The index worker holds the full
# token (FS_INTERNAL_API_TOKEN) and runs as rag-index, the rest as rag-ai
# (security-review-2026-10-06.md SR-37): a process can read the environment
# (/proc/<pid>/environ) of any other process of its uid, ProtectProc= or not,
# so while the index worker was rag-ai too, an AI service that fell to a
# crafted file had the token. What they write is their HOME (model caches,
# LibreOffice's profile), $RAG_CONTAINER_DATA_DIR/tmp/{index,whisper},
# logs/native, logs/native-index and /run/rag-system/native-backends.
RAG_AI_USER=rag-ai
RAG_AI_HOME=/var/lib/rag-ai
RAG_INDEX_USER=rag-index
RAG_INDEX_HOME=/var/lib/rag-index

ensure_service_user() {  # <user> <home>
  if ! id "$1" >/dev/null 2>&1; then
    useradd --system --user-group --home-dir "$2" --shell /usr/sbin/nologin "$1"
  fi
}

# The user the backend runs its converters as: ffmpeg, ffprobe, ImageMagick,
# exiftool, heif-thumbnailer, JxrDecApp, rsvg-convert, realesrgan-ncnn-vulkan
# and yt-dlp (apps/backend-rs/src/common/converter.rs,
# security-review-2026-10-06.md SR-44). The backend is root and starts them on
# whatever was uploaded. As this user they cannot open the data directory
# (root's, 0700) and are handed the files as descriptors. No login and no
# home: a converter's HOME is its workspace, a directory the backend makes
# under RAG_CONVERT_WORKSPACES (root's 0711) and gives this user (0700).
# video / render for a GPU whose device nodes are not 0666 (the LXD ones are,
# ensure_lxd_gpu_device). The names are fixed in the backend too (a test
# compares them).
RAG_CONVERT_USER=rag-convert
RAG_CONVERT_WORKSPACES=/var/lib/rag-convert

# The group that may connect to the converter broker's socket (rag-convert.socket,
# mode 0660): rag-index and rag-ai, the two that call it. Open to every local
# user, the socket let any of them hold its 32 connections and stop the
# conversions of every document (security-review-2026-10-10.md SD-16). The name
# is fixed in the backend too (common/convert_broker.rs; a test compares it).
RAG_CONVERT_CLIENTS_GROUP=rag-convert-clients

ensure_convert_clients_group() {
  getent group "$RAG_CONVERT_CLIENTS_GROUP" >/dev/null 2>&1 || groupadd --system "$RAG_CONVERT_CLIENTS_GROUP"
  usermod -a -G "$RAG_CONVERT_CLIENTS_GROUP" "$RAG_AI_USER"
  if [[ "${RAG_NODE_ROLE:-full}" != "ai" ]]; then
    usermod -a -G "$RAG_CONVERT_CLIENTS_GROUP" "$RAG_INDEX_USER"
  fi
}

# The user stdio MCP servers run as (security-review-2026-10-07.md SC-60): the
# backend is root, and starts them through setpriv as this user, with its own
# home for what npx and the servers keep. The name and the home are fixed in
# the backend too (ai_chat/mcp.rs; a test compares them).
RAG_MCP_USER=rag-mcp
RAG_MCP_HOME=/var/lib/rag-mcp

ensure_mcp_user() {
  if ! id "$RAG_MCP_USER" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir "$RAG_MCP_HOME" --shell /usr/sbin/nologin "$RAG_MCP_USER"
  fi
  install -d -o "$RAG_MCP_USER" -g "$RAG_MCP_USER" -m 0700 "$RAG_MCP_HOME"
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

# dev only: the user that builds what the tree holds (the Python environment of
# the AI workers and the backend with cargo) in place of root. The tree is the
# host's repository, which the container's uid 1000 can write, and a build
# script, a proc-macro or a setup script in it ran as root
# (security-review-fixes-2026-10-10.md SD-93). It owns the build outputs and its own
# home; the tree only reads. Its home is under the dev state directory, as the
# venv and the cargo target are. configure_dev_runtime and build_dev_backend
# (the host's script, run inside the container) switch to it with setpriv.
RAG_DEV_BUILD_USER=rag-dev-build
RAG_DEV_BUILD_HOME=/var/lib/rag-system/dev/build-home

ensure_dev_build_user() {
  if ! id "$RAG_DEV_BUILD_USER" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir "$RAG_DEV_BUILD_HOME" --shell /usr/sbin/nologin "$RAG_DEV_BUILD_USER"
  fi
  # root touches only the home itself (its parent is root's). What is inside
  # is the user's, so the temporary directory is made as that user: an
  # `install -d` as root would follow a link the user put there.
  install -d -o "$RAG_DEV_BUILD_USER" -g "$RAG_DEV_BUILD_USER" -m 0700 "$RAG_DEV_BUILD_HOME"
  setpriv --reuid="$RAG_DEV_BUILD_USER" --regid="$RAG_DEV_BUILD_USER" --init-groups --no-new-privs -- \
    mkdir -p -m 0700 "$RAG_DEV_BUILD_HOME/tmp"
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

# A directory of one of these users under the data directory: 0700 and theirs,
# with whatever an earlier run (as another user) left in it.
service_work_dir() {  # <user> <path under the data directory>
  local path="$RAG_CONTAINER_DATA_DIR/$2"
  install -d -o "$1" -g "$1" -m 0700 "$path"
  chown -R "$1:$1" "$path"
}

ensure_ai_service_user() {
  ensure_service_user "$RAG_AI_USER" "$RAG_AI_HOME"
  install -d -m 0750 -o "$RAG_AI_USER" -g "$RAG_AI_USER" "$RAG_AI_HOME"
  # Model caches downloaded while the services ran as root move over once,
  # so the switch does not download them again (several GB).
  local cache
  for cache in .cache/huggingface .insightface; do
    if [[ -d "/root/$cache" && ! -e "$RAG_AI_HOME/$cache" ]]; then
      log "Moving /root/$cache to $RAG_AI_HOME/$cache"
      mkdir -p "$(dirname "$RAG_AI_HOME/$cache")"
      mv "/root/$cache" "$RAG_AI_HOME/$cache"
    fi
  done
  chown -R "$RAG_AI_USER:$RAG_AI_USER" "$RAG_AI_HOME"
  service_work_dir "$RAG_AI_USER" tmp/whisper
  service_work_dir "$RAG_AI_USER" logs/native
  if [[ "${RAG_NODE_ROLE:-full}" != "ai" ]]; then
    ensure_service_user "$RAG_INDEX_USER" "$RAG_INDEX_HOME"
    install -d -m 0700 -o "$RAG_INDEX_USER" -g "$RAG_INDEX_USER" "$RAG_INDEX_HOME"
    # The worker ran as rag-ai before, so its scratch directory changes hands.
    # Its whisper.cpp log (the rare run of whisper-cli in the worker itself)
    # gets a directory of its own, bound over logs/native in its unit: in a
    # directory rag-ai can write, rag-ai could plant a symlink for the worker
    # to append through.
    service_work_dir "$RAG_INDEX_USER" tmp/index
    service_work_dir "$RAG_INDEX_USER" logs/native-index
  fi
  # Backend-selection state the backend (root) shares with these processes.
  # The index worker only reads it (o+rx).
  cat >/etc/tmpfiles.d/rag-system.conf <<EOF
d /run/rag-system 0755 root root -
d /run/rag-system/native-backends 0775 root ${RAG_AI_USER} -
d /run/rag-system/native-backends/llama 0775 ${RAG_AI_USER} ${RAG_AI_USER} -
d /run/rag-system/native-backends/whisper 0775 ${RAG_AI_USER} ${RAG_AI_USER} -
EOF
  systemd-tmpfiles --create /etc/tmpfiles.d/rag-system.conf
  # The two users above, in the group of the converter broker's socket. A
  # service picks the group up when it starts (the restarts below).
  ensure_convert_clients_group
}

# tmp/ and logs/ hold the rag-ai / rag-index units' directories, which systemd
# binds into their otherwise empty data directory (ai_unit_sandbox_lines), so
# those users never walk tmp/ or logs/ themselves; root's work there (uploads,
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
# it. ollama opens its models under it, so an ACL names it and lets it pass
# (x) without listing it. Docker's services get their directories as bind
# mounts, and systemd binds the rag-ai / rag-index units' directories into an
# empty data directory of their own (SR-16), so none of them walks this one.
# Runs once ollama exists (install_ollama in the parallel phase); the host side
# (claim_data_mount_root) has already made the directory root's.
secure_data_mount_top() {
  local dir="$RAG_CONTAINER_DATA_DIR" acl="u::rwx,g::---,o::---" named=false
  # Data kept in LXD's storage is out of the host users' reach.
  mountpoint -q "$dir" || return 0
  chown 0:0 "$dir" || die "$dir を root の物にできない (claim_data_mount_root はホストで済んだはず)"
  if id -u ollama >/dev/null 2>&1; then
    acl+=",u:ollama:x,m::x"
    named=true
  fi
  chmod 0700 "$dir" || die "$dir を 0700 にできない"
  # --set replaces the whole ACL (a user dropped since the last setup, rag-ai
  # among them, loses its entry) and -k drops a default ACL someone put on the
  # host directory.
  if ! setfacl -k --set "$acl" "$dir" && [[ "$named" == "true" ]]; then
    chmod 0711 "$dir"
    log "WARNING: $dir に ACL を付けられないので 0711 にした (ファイルシステムが POSIX ACL に対応していない。ZFS なら acltype=posixacl)。ホストのほかの利用者は、名前を知っているパス (files/・metadata/ など) を開ける"
  fi
}

# User= lines for those units. The GPU nodes are 0666 (ensure_lxd_gpu_device);
# video / render are added for devices passed in some other way.
ai_service_user_lines() {  # <user>
  local groups="" group
  for group in video render; do
    getent group "$group" >/dev/null 2>&1 && groups+="${groups:+ }$group"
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
  for needed in "$RAG_CONTAINER_DATA_DIR" /opt/rag-system "$RAG_STATE_DIR" "$RAG_AI_HOME" \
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

# The sandbox of the rag-ai / rag-index units (security-review-2026-10-06.md
# SR-16). ProtectSystem=strict leaves them their HOME and the paths given here.
# The data directory is an empty read-only tmpfs with only the directories the
# process writes bound into it, so the storage pool, metadata.db, the settings
# DB and Qdrant's data are not there at all, whatever modes the backend gave
# them. What lies outside the data directory is hidden by the drop-in
# storage-hide.conf (ai_unit_hide_lines), not here: it changes when the admin
# adds storage, and the backend writes that file again then
# (apply_storage_hide).
# ProtectProc=invisible hides other users' processes; between processes of one
# uid it does nothing (SR-37 gives the index worker a user of its own). The
# units of rag-ai (the parsers of uploaded files, Whisper and the embedding
# server) share one uid, so each has a PID namespace of its own (PrivatePIDs=yes,
# systemd 257: require_private_pids): a taken-over parser sees no other unit's
# process, cannot signal llama-server and take 127.0.0.1:6900 before systemd
# starts it again (security-review-2026-10-12.md SE-38). Only the caller that
# passes keep-pids as the fourth argument keeps the host's: Ollama's drop-in,
# which a user of its own needs no namespace for and which is written before
# the version is checked.
ai_unit_sandbox_lines() {  # <home> <BindPaths= value, or ""> <more ReadWritePaths=, or ""> [keep-pids]
  local home="$1" binds="$2" writable="$3" pids="${4:-}"
  printf '%s\n' NoNewPrivileges=yes PrivateTmp=yes ProtectSystem=strict ProtectProc=invisible
  [[ "$pids" == "keep-pids" ]] || printf '%s\n' PrivatePIDs=yes
  # What these units run parses files that anyone could have made (OCR, face,
  # CLIP, whisper.cpp, the embedding server). A taken-over parser had the whole
  # of the kernel's system calls and could make itself a user namespace: now
  # the calls of a service (@system-service: no mount, no ptrace, no bpf, no
  # perf, no module, no reboot), none in another architecture, and no new
  # namespace; a refused call is an error, not a kill (security-review-2026-10-10.md
  # SD-61). Tried in rag-system-dev on its GPU (CLIP, face, OCR, whisper.cpp
  # and the embedding server, all on CUDA).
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
  for needed in "$RAG_CONTAINER_DATA_DIR" /opt/rag-system "$RAG_STATE_DIR" "$RAG_AI_HOME" \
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
# the AI units' sight. The FUSE mount's parent; the storage set elsewhere
# (FS_BACKENDS, FS_SYSTEM_CONFIG_DB), by the directory that holds it, which a
# place the table allows (unit_may_hide_parent) hides whole, so that storage
# put beside it later is hidden too (security-review-2026-10-10.md SD-54), else
# by its own name; a database by its own name. One that cannot be hidden at all
# is said so. Worked out once for all the units.
ai_unit_hide_lines() {
  local mount_point="${FS_MOUNT_POINT:-/mnt/rag}" mount_parent entry kind path parent line pass
  local -a covered=() entries=()
  mount_parent="$(dirname "$mount_point")"
  if [[ "$mount_point" == "$RAG_CONTAINER_DATA_DIR"/* ]]; then
    :
  elif unit_may_hide "$mount_parent"; then
    printf 'TemporaryFileSystem=%s:ro\n' "$mount_parent"
    covered+=("$mount_parent")
  else
    log "WARNING: FS_MOUNT_POINT の親 ($mount_parent) は隠せないので、AI のサービスから FUSE のマウントが見える" >&2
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
        log "WARNING: $path は AI のサービスから隠せない (サービスが使う場所を含むか、systemd が読めない文字がある)" >&2
        continue
      fi
      printf '%s\n' "$line"
    done
  done
  return 0
}

# The units that hide the storage (ai_unit_hide_lines): Ollama, the embedding
# server, the index worker, the AI services and the converter broker's run.
# One that this host does not have (an AI node has no index worker) is left out
# when the files are written.
ai_hiding_units() {
  printf '%s\n' ollama rag-llama-embedding rag-index-worker
  ai_service_units
  printf '%s\n' 'rag-convert@'
}

# Write storage-hide.conf (a drop-in) for each of those units, or for the ones
# named. With --restart, a unit whose file changed and that is running is
# restarted: systemd reads a drop-in when it starts the unit, so storage the
# admin adds to the settings is hidden from the AI units only then. The
# broker's run starts anew each time, and needs none. Run by the setup, and by
# the backend whenever its settings are saved or it starts
# (/usr/local/lib/rag-system/apply-storage-hide, install_storage_hide_tool),
# from the same functions.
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
  [[ ${#units[@]} -gt 0 ]] || mapfile -t units < <(ai_hiding_units)
  hide="$(ai_unit_hide_lines)"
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
  local dir=/usr/local/lib/rag-system tool=/usr/local/lib/rag-system/apply-storage-hide
  install -d -o root -g root -m 0755 "$dir"
  {
    printf '#!/usr/bin/env bash\n# Written by async-setup.sh (install_storage_hide_tool); the next setup writes it again.\nset -euo pipefail\n'
    printf 'RAG_CONTAINER_DATA_DIR=%q\nRAG_STATE_DIR=%q\nRAG_AI_HOME=%q\nRAG_INDEX_HOME=%q\n' \
      "$RAG_CONTAINER_DATA_DIR" "$RAG_STATE_DIR" "$RAG_AI_HOME" "$RAG_INDEX_HOME"
    # shellcheck disable=SC2016 # the line is written into the tool as it is
    printf ': "${FS_MOUNT_POINT:=%s}"\n' "${FS_MOUNT_POINT:-/mnt/rag}"
    printf 'log() { printf "%%s\\n" "$*" >&2; }\n'
    printf 'AI_SERVICES_MANIFEST=%q\n' "$AI_SERVICES_MANIFEST"
    declare -f unit_may_hide unit_may_hide_parent storage_paths_outside_data_dir ai_unit_hide_lines \
      ai_hiding_units ai_services ai_service_units apply_storage_hide apply_storage_hide_locked
    printf 'apply_storage_hide "$@"\n'
  } >"$tool.new"
  chown root:root "$tool.new"
  chmod 0755 "$tool.new"
  mv -f "$tool.new" "$tool"
}

# Who may connect to what, on the loopback. The services here ask for no key
# of whoever connects, and a converter or a parser in rag-ai or rag-index that
# a crafted file took over is a local user like any other. The kernel lets
# only those that talk to a service connect: IPAddressDeny= in the units
# cannot, it goes by address, and rag-index and rag-ai reach other services on
# the loopback. The uids are the ones there when the setup runs.
#
# - Ollama (SC-24, SD-91): root (the backend), the index worker, Caddy (the AI
#   gateway) and Ollama itself. Not only the API's port: a model's runner
#   listens on a port of its own that nothing fixes, so every port of a socket
#   in ollama.service's cgroup is covered.
# - whisper-server (SD-17): rag-ai (the Whisper service that starts it) and
#   root. It takes no key; a path of the start's own stands in for one, and
#   that is on its command line, which any user reads in /proc. Its port is
#   not fixed either, so the cgroup again; the Whisper service's own port is
#   left out, the backend, the index worker and Caddy call it.
# - the AI gateway's port (SD-47): rag-ai holds the AI token and would
#   otherwise reach Ollama through it, from this host. Callers from other
#   hosts come through the LXD proxy (root here).
# - Authentik's 9000 and 9443 (SD-90): root (docker-proxy) and Caddy. Anything
#   else that connects, directly or to the container's address, is the
#   gateway of the network to Authentik, the one address it takes
#   X-Forwarded-For from.
# - Caddy's ports for the LXD proxy devices (SD-89): root only. They read a
#   PROXY header from 127.0.0.1, and whoever writes one names the client.
#
# A packet's sender (its uid) is known going out, the receiving socket (its
# cgroup) coming in. So the output chain marks the first packet of a
# connection from a uid that may not connect, and the input chain turns away a
# marked one that is bound for a socket of the service. A cgroup is matched by
# its id, and a restarted service has a new one: the service's own table is
# loaded by its ExecStartPre (a service that started before the table was
# refreshed would be open), and the setup loads it again where it runs. The
# level is the depth of the cgroup, from the root of this container's cgroups
# on the kernels tried; a few more are written, as only the true one matches.
#
# Tables are made in three statements (add, delete, define) because "destroy
# table" is nftables 1.0.8 and Linux 6.3 or newer, and the container runs on
# the host's kernel: where it is not understood, nothing of the file loaded
# and Ollama stayed open to everyone, with the setup saying it was done
# (security-review-2026-10-10.md SD-92). The services need the guard to start,
# and the setup looks at the tables after loading them.
LOOPBACK_GUARD_DIR=/etc/rag-system/loopback-guard
LOOPBACK_GUARD_MARK_OLLAMA=0x10000000
LOOPBACK_GUARD_MARK_WHISPER=0x20000000
