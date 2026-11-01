# shellcheck shell=bash
# The systemd units.

# PrivatePIDs=yes (systemd 257) is what keeps the converter broker's runs, which
# share one dynamic uid, from seeing each other in /proc. An older systemd only
# logs "Unknown key name" and starts the run without it; the run checks that it
# is alone in its PID namespace and refuses otherwise, but the setup stops
# before it comes to that (security-review-fixes-2026-10-10.md SD-62). The version is
# the one in the container, where the units run.
require_private_pids() {
  local version
  version="$(systemctl --version 2>/dev/null | awk 'NR==1 { print $2 }')"
  if ! [[ "$version" =~ ^[0-9]+$ ]] || (( version < 257 )); then
    die "systemd ${version:-?} では rag-convert@.service の PrivatePIDs=yes が効きません (257 以上が要ります)。LXD_IMAGE を ubuntu:26.04 のような新しい版にしてください"
  fi
}

# The install step: the users the units name, the units, what they may see of
# the storage, the guard, then each unit enabled and started.
write_systemd_services() {
  log "Writing systemd services"
  require_private_pids
  ensure_ai_service_user
  # AI-Router starts its converters (ffmpeg, yt-dlp, the picture child) and its
  # stdio MCP servers from root, as these users, like the backend.
  if [[ "${RAG_NODE_ROLE:-full}" != "ai" ]] || ai_router_installed; then
    ensure_converter_user
    ensure_mcp_user
  fi
  if [[ "${RAG_NODE_ROLE:-full}" == "ai" ]]; then
    # An AI node has no backend: the units of one that was here stop.
    systemctl disable --now rag-backend rag-index-worker >/dev/null 2>&1 || true
  fi
  embedding_server_installed || systemctl disable --now rag-llama-embedding >/dev/null 2>&1 || true
  ai_router_installed || systemctl disable --now rag-ai-router >/dev/null 2>&1 || true
  if [[ "${DEV_MODE:-false}" == "true" ]]; then
    ensure_frontend_dev_user
    ensure_dev_build_user
  else
    systemctl disable --now rag-frontend-dev >/dev/null 2>&1 || true
  fi
  mkdir -p "$AI_WORKER_RUNTIME_DIR"
  prepare_ai_router_data_dir
  write_app_units

  # What lies outside the data directory, hidden from these units by a drop-in
  # of each (SD-54). The backend runs the same code again, through the tool,
  # when storage is added in the settings; the units are started below.
  [[ "${RAG_NODE_ROLE:-full}" == "ai" ]] || install_storage_hide_tool
  apply_storage_hide
  install_ai_router_cli

  write_loopback_guard require
  start_loopback_guard
  # A dev setup builds what the units run in its dev phase, from the tree
  # mounted after this one, and starts them there.
  [[ "${DEV_MODE:-false}" == "true" ]] || start_app_units
}

# The units of the app (backend, index worker, embedding server, AI services,
# whisper, the converter broker, the dev frontend), written and nothing else:
# write_systemd_services starts them, apply_config restarts the ones whose
# file changed.
write_app_units() {
  local ai_user_lines index_user_lines
  ai_user_lines="$(ai_service_user_lines "$RAG_AI_USER")"
  index_user_lines="$(ai_service_user_lines "$RAG_INDEX_USER")"
  local data="$RAG_CONTAINER_DATA_DIR"
  local rag_ai_after rag_ai_wants backend_exec ai_workdir ai_exec
  local rag_index_after rag_index_wants rag_index_workdir rag_index_exec
  local llama_embedding_exec convert_run_exec convert_clients
  rag_ai_after="rag-backend.service docker.service network-online.target"
  rag_ai_wants="network-online.target"
  # The index worker's converters run through the converter broker (SC-18).
  rag_index_after="rag-backend.service rag-llama-embedding.service rag-convert.socket docker.service network-online.target"
  rag_index_wants="rag-backend.service rag-llama-embedding.service rag-convert.socket network-online.target"
  if [[ "${RAG_NODE_ROLE:-full}" == "ai" ]]; then
    # AI ノードにはバックエンドも Docker も無い
    rag_ai_after="network-online.target"
  fi
  if [[ "$INSTALL_OLLAMA" == "true" ]]; then
    rag_ai_after="ollama.service ${rag_ai_after}"
    rag_ai_wants="ollama.service ${rag_ai_wants}"
  fi
  backend_exec="$BACKEND_TARGET_DIR/release/fs"
  ai_workdir="$AI_WORKER_RUNTIME_DIR"
  ai_exec="$AI_WORKER_VENV/bin/python /opt/rag-system/apps/ai-worker/main.py"
  rag_index_workdir="/opt/rag-system/apps/backend-rs"
  rag_index_exec="$BACKEND_TARGET_DIR/release/rag_index_worker"
  whisper_service_exec="$BACKEND_TARGET_DIR/release/whisper_service"
  convert_run_exec="$BACKEND_TARGET_DIR/release/rag_convert_run"
  llama_embedding_exec="$BACKEND_TARGET_DIR/release/llama-native-launcher"
  if [[ "${RAG_NODE_ROLE:-full}" == "ai" ]]; then
    # AI ノード: バックエンド系ユニットは書かない
    drop_file /etc/systemd/system/rag-backend.service \
      /etc/systemd/system/rag-index-worker.service
  fi
  if embedding_server_installed; then
  emit_file /etc/systemd/system/rag-llama-embedding.service 0644 <<EOF
[Unit]
Description=RAG System llama.cpp Embedding Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
${ai_user_lines}
WorkingDirectory=/opt/rag-system/apps/backend-rs
EnvironmentFile=/etc/rag-system/embedding.env
# Loaded at every start: only this unit's own listener may take its port (41).
ExecStartPre=+/usr/sbin/nft -f ${LOOPBACK_GUARD_DIR}/owner-embedding.nft
ExecStart=${llama_embedding_exec} --host ${LLAMA_CPP_EMBEDDING_SERVER_HOST} --port ${LLAMA_CPP_EMBEDDING_SERVER_PORT} --embedding --pooling cls --no-ui --parallel 1 -m ${AI_EMBEDDING_NATIVE_MODEL} -c ${AI_EMBEDDING_NATIVE_CONTEXT} -b ${AI_EMBEDDING_NATIVE_BATCH} -ub ${AI_EMBEDDING_NATIVE_UBATCH} -t ${AI_EMBEDDING_NATIVE_THREADS} --threads-batch ${AI_EMBEDDING_NATIVE_THREADS} -ngl ${AI_EMBEDDING_NATIVE_GPU_LAYERS}
ExecStartPost=/bin/sh -lc 'i=0; while [ \$i -lt 300 ]; do if curl -fsS http://127.0.0.1:${LLAMA_CPP_EMBEDDING_SERVER_PORT}/v1/models >/dev/null; then exit 0; fi; i=\$((i + 1)); sleep 1; done; echo "llama embedding server did not become ready" >&2; exit 1'
Restart=always
RestartSec=5
# Hardening: no key in its environment but its own (LLAMA_API_KEY), nothing
# of the data directory, and it writes only the launcher's record
# (security-review-2026-10-06.md SR-16 / SR-37 / SR-74). A PID namespace of
# its own, so the parsers that share its user cannot signal it (SE-38), and the
# port is turned away from any other listener (owner-embedding.nft, 41).
$(ai_unit_sandbox_lines "$RAG_AI_HOME" "" "-/run/rag-system/native-backends/llama")

[Install]
WantedBy=multi-user.target
EOF
  else
    drop_file /etc/systemd/system/rag-llama-embedding.service
  fi

  if [[ "${RAG_NODE_ROLE:-full}" != "ai" ]]; then
  # Root, with UMask=0077: what it writes is root's alone, inside the data
  # directory (prepare_data_dirs) and outside it (the photo preview caches in
  # /tmp, scratch files). The two things others read are opened explicitly:
  # run_code's code and inputs are made 0644 for the sandbox's uid 65534 on
  # the run's own mount, and the FUSE mount point (and any directory made on
  # the way to it, here and in the backend) is 0755 for Samba and the host's
  # users. No mount namespace for the backend itself: the FUSE mount it makes
  # has to be seen by everyone (security-review-2026-10-06.md SR-16). The
  # converters it starts on uploaded files are handed the files as
  # descriptors, with a workspace of their own each (ensure_converter_user,
  # SR-44), as a uid of that workspace's own above 3000000 (no account: root
  # may become it; security-review-2026-10-07.md SC-12), and each in a mount
  # namespace of its own: the FUSE mount's parent, the data directory and the
  # storage are covered, and the workspace is its /tmp, /var/tmp and /dev/shm
  # (common/converter_sandbox.rs, security-review-2026-10-10.md SD-15, SD-21).
  # Only a converter that uses the GPU (ffmpeg's hardware conversion and its
  # probe, the upscaler) keeps rag-convert's groups (video, render) and the
  # container's /dev, where the GPU's nodes are open to every uid; the others
  # have a /dev of their own and no group but their own
  # (security-review-2026-10-12.md SE-40).
  emit_file /etc/systemd/system/rag-backend.service 0644 <<EOF
[Unit]
Description=RAG System Backend
After=rag-llama-embedding.service docker.service network-online.target sssd.service
Wants=rag-llama-embedding.service network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/rag-system/apps/backend-rs
EnvironmentFile=/etc/rag-system/backend.env
UMask=0077
ExecStartPre=/bin/sh -lc 'umask 022; mkdir -p "$FS_MOUNT_POINT"; fusermount3 -uz "$FS_MOUNT_POINT" 2>/dev/null || umount -l "$FS_MOUNT_POINT" 2>/dev/null || true'
ExecStart=${backend_exec}
ExecStopPost=/bin/sh -lc 'fusermount3 -uz "$FS_MOUNT_POINT" 2>/dev/null || umount -l "$FS_MOUNT_POINT" 2>/dev/null || true'
Restart=always
RestartSec=5
# The backend splits its cgroup: itself in main, the converters in a cgroup
# with their own task and memory caps (FS_CONVERTER_TASKS_MAX /
# FS_CONVERTER_MEMORY_MAX, security-review-2026-10-07.md SC-17).
Delegate=yes

[Install]
WantedBy=multi-user.target
EOF

  emit_file /etc/systemd/system/rag-index-worker.service 0644 <<EOF
[Unit]
Description=RAG System Index Worker
After=${rag_index_after}
Wants=${rag_index_wants}

[Service]
Type=simple
${index_user_lines}
WorkingDirectory=${rag_index_workdir}
EnvironmentFile=/etc/rag-system/index-worker.env
ExecStart=${rag_index_exec}
Restart=always
RestartSec=5
# Hardening: a user of its own (rag-index), since it holds the full token and
# the AI services must not reach it in /proc/<pid>/environ (SR-37). It talks
# HTTP to the backend and the AI services, and writes its scratch directory
# and the whisper.cpp log (logs/native-index, bound over logs/native, so it
# shares no writable directory with rag-ai). /run/rag-system stays read-only:
# it only reads the launcher's record there (SR-16).
$(ai_unit_sandbox_lines "$RAG_INDEX_HOME" "${data}/tmp/index ${data}/logs/native-index:${data}/logs/native" "")

[Install]
WantedBy=multi-user.target
EOF
  fi

  # One unit per mode of the AI worker (the list's entries it runs: runtime
  # `ai-worker`, whatever protocol each speaks). The worker reads its port
  # from the list by its mode.
  local ai_service ai_unit ai_install ai_runtime
  while read -r ai_service _ ai_unit ai_install _ _ ai_runtime; do
    [[ "$ai_runtime" == "ai-worker" ]] || continue
    emit_file "/etc/systemd/system/${ai_unit}.service" 0644 <<EOF
[Unit]
Description=RAG System AI service (${ai_service})
After=${rag_ai_after}
Wants=${rag_ai_wants}

[Service]
Type=simple
${ai_user_lines}
WorkingDirectory=${ai_workdir}
EnvironmentFile=/etc/rag-system/ai-worker.env
Environment=AI_WORKER_MODE=${ai_service}
# Only this unit's own listener may take its port (41); loaded at every start.
ExecStartPre=+/usr/sbin/nft -f ${LOOPBACK_GUARD_DIR}/owner-${ai_service}.nft
ExecStart=${ai_exec}
Restart=always
RestartSec=5
# Hardening: model caches live under the service user's HOME (/var/lib/rag-ai:
# ~/.cache, ~/.insightface), so HOME stays writable; the rest of the system
# does not, and the data directory is empty to them (SR-16).
$(ai_unit_sandbox_lines "$RAG_AI_HOME" "" "")

[Install]
WantedBy=multi-user.target
EOF
  done < <(ai_services)

  emit_file /etc/systemd/system/rag-whisper.service 0644 <<EOF
[Unit]
Description=RAG System AI service (whisper)
After=rag-backend.service rag-convert.socket network-online.target rag-loopback-guard.service
Wants=rag-convert.socket network-online.target
Requires=rag-loopback-guard.service

[Service]
Type=simple
${ai_user_lines}
WorkingDirectory=${rag_index_workdir}
EnvironmentFile=/etc/rag-system/whisper.env
# The table that keeps whisper-server's port (SD-17) to this service's own
# user: loaded at every start, as the cgroup it names is new each time.
ExecStartPre=+/usr/sbin/nft -f ${LOOPBACK_GUARD_DIR}/whisper.nft
# And the one that keeps the port itself to this unit's own listener (41).
ExecStartPre=+/usr/sbin/nft -f ${LOOPBACK_GUARD_DIR}/owner-whisper.nft
ExecStart=${whisper_service_exec}
Restart=always
RestartSec=5
# Hardening: it holds no key (SR-37). It writes the media it is
# sent (tmp/whisper), the whisper.cpp log (logs/native) and whisper's state
# (SR-16).
$(ai_unit_sandbox_lines "$RAG_AI_HOME" "${data}/tmp/whisper ${data}/logs/native" "-/run/rag-system/native-backends/whisper")

[Install]
WantedBy=multi-user.target
EOF

  # The converter broker (security-review-2026-10-07.md SC-18): the index
  # worker (rag-index) and the Whisper service (rag-ai) are not root, so their
  # ffmpeg, ffprobe, pdftotext and soffice get a uid from systemd instead. One
  # rag-convert@ unit per connection, with no network, a /tmp of its own, the
  # data directory out of sight and nothing else it can write; systemd removes
  # it all, with what the converter left running, when the run ends. Runs at
  # the same time share the dynamic user (systemd shares one per name; a name
  # per run would pass the 31 characters a user name may have), so each has a
  # PID namespace of its own and cannot see, signal or trace another. The
  # name is not rag-convert: systemd takes a static user of the name over a
  # dynamic one, and that one is the backend's converters'. The socket belongs
  # to the group of the two that call it (rag-convert-clients, mode 0660), and
  # the run checks the peer again, before it reads a byte (--clients): a
  # socket open to every local user let any of them hold the 32 connections
  # and stop every document's conversion (security-review-2026-10-10.md SD-16).
  # No more than 24 of the 32 for one user, so that neither of the two can take
  # the other's.
  convert_clients="$RAG_AI_USER"
  [[ "${RAG_NODE_ROLE:-full}" == "ai" ]] || convert_clients="$RAG_INDEX_USER,$RAG_AI_USER"
  emit_file /etc/systemd/system/rag-convert.socket 0644 <<EOF
[Unit]
Description=RAG System converter broker (index worker, whisper)

[Socket]
ListenStream=${RAG_CONVERT_SOCKET}
Accept=yes
SocketUser=root
SocketGroup=${RAG_CONVERT_CLIENTS_GROUP}
SocketMode=0660
MaxConnections=32
MaxConnectionsPerSource=24

[Install]
WantedBy=sockets.target
EOF

  emit_file /etc/systemd/system/rag-convert@.service 0644 <<EOF
[Unit]
Description=RAG System converter run
CollectMode=inactive-or-failed

[Service]
Type=simple
ExecStart=${convert_run_exec} --clients ${convert_clients}
StandardInput=socket
StandardOutput=journal
StandardError=journal
DynamicUser=yes
User=rag-convert-run
PrivatePIDs=yes
PrivateNetwork=yes
PrivateTmp=yes
PrivateDevices=yes
PrivateIPC=yes
ProtectSystem=strict
ProtectHome=yes
ProtectProc=invisible
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
NoNewPrivileges=yes
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
RestrictAddressFamilies=AF_UNIX
LockPersonality=yes
SystemCallArchitectures=native
SystemCallFilter=@system-service
SystemCallErrorNumber=EPERM
CapabilityBoundingSet=
UMask=0077
LimitCORE=0
# Per run (the backend's converters share these as one cgroup).
TasksMax=${FS_CONVERTER_TASKS_MAX:-2048}
MemoryMax=${FS_CONVERTER_MEMORY_MAX:-8G}
RuntimeMaxSec=4h
TemporaryFileSystem=${data}:ro
# What lies outside the data directory: storage-hide.conf (SD-54).
EOF

  if [[ "${DEV_MODE:-false}" == "true" ]]; then
    # Nothing in the tree is written by root here. The tree is the host's
    # repository, which the container's uid 1000 can write: a root that wrote
    # in it (install -d on node_modules/.vite-temp, which follows a symlink
    # that uid put there, or pnpm install reading its .npmrc) was a way to
    # root (security-review-fixes-2026-10-10.md SD-93).
    #  - The first ExecStartPre is root's and touches only the state outside
    #    the tree: the pnpm store and home and Vite's cache are the Vite user's.
    #  - The install is the Vite user's (no `+`): node_modules is its, which
    #    the setup hands over once (prepare_dev_frontend), and the install
    #    runs no script and no pnpmfile of the tree's (SC-79).
    #  - Vite loads its config in memory (--configLoader runner) rather than
    #    writing a bundled copy to node_modules/.vite-temp, and the preview
    #    runtime's cache goes to XDG_CACHE_HOME/tsx-preview-runtime (the config
    #    follows it), so the tree is only read.
    #  - The tree is one pnpm workspace: the install writes the root's
    #    node_modules and each app's, which ReadWritePaths= names one by one
    #    (the apps are apps/*, as prepare_dev_frontend hands them over; a test
    #    reads the apps, so a new one is named here).
    # ReadWritePaths= entries carry a `-` (a path that is missing is left out),
    # since systemd sets the namespace up even for the root step, and the cache
    # is made by that step: without it a first start stops at NAMESPACE.
    # A cache Vite wrote while it ran as root starts anew (emptied, rather
    # than chown -R as root over a tree another user can write; the directory
    # itself stays, as the unit binds it). The marker of the installed lock
    # files sits in that cache: a `%s` in a unit is the user's shell, so the
    # marker used to hold "/bin/bash" and the install ran at every start.
    emit_file /etc/systemd/system/rag-frontend-dev.service 0644 <<EOF
[Unit]
Description=RAG System Frontend Vite Dev Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${RAG_FRONTEND_DEV_USER}
Group=${RAG_FRONTEND_DEV_USER}
WorkingDirectory=/opt/rag-system/apps/frontend-web
Environment=CHOKIDAR_USEPOLLING=true
Environment=INTERNAL_COLLABORA_URL=${APP_PUBLIC_URL%/}
Environment=FS_API_PORT=${FS_API_PORT}
Environment=PNPM_HOME=/var/lib/rag-system/dev/pnpm-home
Environment=XDG_CACHE_HOME=/var/lib/rag-system/dev/frontend-cache
ExecStartPre=+/bin/sh -lc 'mkdir -p /var/lib/rag-system/dev/pnpm-store /var/lib/rag-system/dev/pnpm-home && if [ -n "\$(find /var/lib/rag-system/dev/frontend-cache -maxdepth 2 -user root 2>/dev/null | head -1)" ]; then find /var/lib/rag-system/dev/frontend-cache -mindepth 1 -delete; fi && install -d -o ${RAG_FRONTEND_DEV_USER} -g ${RAG_FRONTEND_DEV_USER} -m 0700 /var/lib/rag-system/dev/frontend-cache && if [ -n "\$(find /var/lib/rag-system/dev/pnpm-store /var/lib/rag-system/dev/pnpm-home -maxdepth 2 ! -user ${RAG_FRONTEND_DEV_USER} 2>/dev/null | head -1)" ]; then chown -R -h ${RAG_FRONTEND_DEV_USER}:${RAG_FRONTEND_DEV_USER} /var/lib/rag-system/dev/pnpm-store /var/lib/rag-system/dev/pnpm-home; fi'
ExecStartPre=/bin/sh -lc 'cd /opt/rag-system && lock_hash="\$(sha256sum package.json pnpm-workspace.yaml pnpm-lock.yaml .npmrc apps/*/package.json 2>/dev/null | sha256sum | cut -d" " -f1)" && marker=/var/lib/rag-system/dev/frontend-cache/pnpm-lock.sha256 && if [ ! -x apps/frontend-web/node_modules/.bin/vite ] || [ "\$(cat "\$marker" 2>/dev/null)" != "\$lock_hash" ]; then CI=true pnpm install --frozen-lockfile --prefer-offline --ignore-scripts --ignore-pnpmfile --store-dir /var/lib/rag-system/dev/pnpm-store && printf "%%s\n" "\$lock_hash" >"\$marker"; fi'
ExecStart=/bin/sh -lc 'exec pnpm dev --configLoader runner --host 127.0.0.1 --port ${DEV_FRONTEND_PORT}'
Restart=always
RestartSec=5
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=-/var/lib/rag-system/dev/frontend-cache -/var/lib/rag-system/dev/pnpm-store -/var/lib/rag-system/dev/pnpm-home -/opt/rag-system/node_modules -/opt/rag-system/apps/frontend-web/node_modules -/opt/rag-system/apps/ai-router-admin/node_modules -/opt/rag-system/apps/ui-kit/node_modules -/opt/rag-system/apps/chat-ui/node_modules -/opt/rag-system/apps/ai-types/node_modules -/opt/rag-system/apps/ai-router-sdk-ts/node_modules -/opt/rag-system/apps/example-minimal-chat/node_modules

[Install]
WantedBy=multi-user.target
EOF
  else
    drop_file /etc/systemd/system/rag-frontend-dev.service
  fi
  write_ai_router_unit
}

# Each unit of this node (app_units) enabled and started again; the AI
# services the settings leave out are stopped.
start_app_units() {
  local unit ai_unit ai_install
  systemctl daemon-reload
  # AI-Router's first table, while no router runs on an empty one.
  ai_router_first_table
  while read -r unit; do
    systemctl enable "$unit" </dev/null
    systemctl restart "$unit" </dev/null
  done < <(app_units)
  while read -r ai_unit ai_install; do
    if ai_service_installed "$ai_install"; then
      systemctl enable "$ai_unit" </dev/null
      systemctl restart "$ai_unit" </dev/null
    else
      systemctl disable --now "$ai_unit" </dev/null >/dev/null 2>&1 || true
    fi
  done < <(ai_services | awk '$7 == "ai-worker" || $7 == "whisper" {print $3, $4}')
}

quiet_container_units() {
  systemctl disable --now console-getty.service >/dev/null 2>&1 || true
  systemctl reset-failed console-getty.service >/dev/null 2>&1 || true
}
