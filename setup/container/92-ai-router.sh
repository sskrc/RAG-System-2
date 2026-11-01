# shellcheck shell=bash
# AI-Router (apps/backend-rs/router, docs/ai-router.md): its configuration, its
# environment, its unit, the screen it serves, and the first table of its
# endpoints. Whether the node runs it is INSTALL_AI_ROUTER (ai_router_installed).

AI_ROUTER_CONFIG=/etc/rag-system/ai-router.toml
AI_ROUTER_ENV=/etc/rag-system/ai-router.env
# The admin screen, built from apps/ai-router-admin and published as a new
# directory with `current` pointed at it, as the frontend's site is. AI-Router
# (root) reads it and serves it at /ui/.
AI_ROUTER_ADMIN_STATE_DIR=$BUILD_STATE_DIR/ai-router-admin
AI_ROUTER_ADMIN_UI_DIR=$AI_ROUTER_ADMIN_STATE_DIR/current

# A string for a TOML file: quoted, with the backslash and the quote escaped.
toml_string() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  printf '"%s"' "$value"
}

# The directory of the database and the files: root's, 0700 (AI-Router makes it
# so too). Converters do not see it: the router hides its `data_dir` from them
# at its start.
prepare_ai_router_data_dir() {
  ai_router_installed || return 0
  install -d -o root -g root -m 0700 "$AI_ROUTER_DATA_DIR"
}

# The token the backend asks AI-Router with: the one the operator wrote
# (AI_ROUTER_TOKEN), else the one the setup made for this machine's RAG-System
# (make_first_ai_router_tokens, root's file in the container). The file is
# root's and 0600 and the backend is not root, so it is carried into backend.env
# (also 0600), which systemd reads as root. Empty when there is none yet: the
# token is made after the units start, and make_first_ai_router_tokens applies
# the configuration again once it has made it.
ai_router_token_for_backend() {
  if [[ -n "${AI_ROUTER_TOKEN:-}" ]]; then
    printf '%s' "$AI_ROUTER_TOKEN"
    return 0
  fi
  local file="$AI_ROUTER_TOKENS_DIR/rag-system"
  [[ -s "$file" ]] && tr -d '\n' <"$file"
  return 0
}

# The token the index workers ask AI-Router with (AI_ROUTER_WORKER_TOKEN of the
# settings): the operator's, else the one the setup made for them
# (make_first_ai_router_tokens, `rag-index`), as ai_router_token_for_backend. Empty
# when there is none: the workers then ask no router (the backend's token is not
# theirs: it may use the chat's tools, ai-router-finishing-2026-11-01.md).
ai_router_token_for_workers() {
  if [[ -n "${AI_ROUTER_WORKER_TOKEN:-}" ]]; then
    printf '%s' "$AI_ROUTER_WORKER_TOKEN"
    return 0
  fi
  local file="$AI_ROUTER_TOKENS_DIR/rag-index"
  [[ -s "$file" ]] && tr -d '\n' <"$file"
  return 0
}

# The `ai_router` command for whoever works in the container (the first tokens,
# the admin's CLI): it reads the configuration at its default place.
install_ai_router_cli() {
  ai_router_installed || { rm -f /usr/local/bin/ai_router; return 0; }
  ln -sfn "$BACKEND_TARGET_DIR/release/ai_router" /usr/local/bin/ai_router
}

# The places of the RAG-System beside AI-Router that its converters (ffmpeg,
# yt-dlp, the picture child, the upscaler) and its stdio MCP servers do not see:
# the data directory, and what ai_unit_hide_lines hides from the AI units (the
# FUSE mount's parent, the places the storage is put in, the pools outside the
# data directory), one directory to a line. AI-Router knows nothing of the
# RAG-System's settings, so the setup says; it is as of this setup, and storage
# the admin adds later under another place is covered by the next one
# (ai-router-security-review-2026-11-01.md RS-4). A node without the backend has
# none.
ai_router_hide_paths() {
  [[ "${INSTALL_BACKEND:-true}" == "true" ]] || return 0
  printf '%s\n' "$RAG_CONTAINER_DATA_DIR"
  ai_unit_hide_lines | sed -n -e 's/^TemporaryFileSystem=\(.*\):ro$/\1/p' -e 's/^InaccessiblePaths=-\(.*\)$/\1/p'
}

# What the setup writes of /etc/rag-system/ai-router.toml, and AI_ROUTER_EXTRA_TOML
# merged into it: a table the two both have is merged key by key, and the extra
# text wins where they say the same key (the operator's word over the setup's
# default, e.g. a [harness] searxng_url of their own beside the setup's). The
# file is written again from the merged tables (tomllib reads, a small writer
# writes: the values are strings, numbers, booleans, lists and tables, which is
# all the router's file has), so a text that is not TOML stops the setup here,
# not at the unit's first start. <setup text on stdin> -> the file's text.
ai_router_merged_toml() {
  python3 -c '
import json, os, re, sys, tomllib

def merge(base, extra):
    for key, value in extra.items():
        if isinstance(value, dict) and isinstance(base.get(key), dict):
            merge(base[key], value)
        else:
            base[key] = value

def key(name):
    return name if re.fullmatch(r"[A-Za-z0-9_-]+", name) else json.dumps(name, ensure_ascii=False)

def scalar(value):
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return repr(value)
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, list):
        return "[" + ", ".join(scalar(item) for item in value) + "]"
    if isinstance(value, dict):
        return "{ " + ", ".join(f"{key(k)} = {scalar(v)}" for k, v in value.items()) + " }"
    raise SystemExit(f"a value of the type {type(value).__name__} is not written")

def table(path, values, out):
    plain = {k: v for k, v in values.items() if not isinstance(v, dict)}
    nested = {k: v for k, v in values.items() if isinstance(v, dict)}
    if path and (plain or not nested):
        out.append("\n[" + ".".join(key(part) for part in path) + "]")
    for name, value in plain.items():
        out.append(f"{key(name)} = {scalar(value)}")
    for name, value in nested.items():
        table(path + [name], value, out)

try:
    merged = tomllib.loads(sys.stdin.read())
    fixed = {name: merged.get(name) for name in ("listen", "data_dir")}
    extra = os.environ.get("AI_ROUTER_EXTRA_TOML", "")
    if extra.strip():
        merge(merged, tomllib.loads(extra))
except tomllib.TOMLDecodeError as error:
    sys.exit(str(error))
# Where the router listens and where it keeps its data are the setup'"'"'s (AI_ROUTER_LISTEN_PORT,
# AI_ROUTER_DATA_DIR, which it checks): an extra text that writes them again would put the
# listener outside the rules that turn other users away from its port and Caddy'"'"'s closed paths
# (`listen`), or the data where the converters are not kept from it (`data_dir`,
# ai-router-security-review-2026-11-01.md RS-14).
for name, value in fixed.items():
    if merged.get(name) != value:
        sys.exit(f"AI_ROUTER_EXTRA_TOML は {name} を書き換えられません (セットアップの設定 AI_ROUTER_LISTEN_PORT・AI_ROUTER_DATA_DIR で決めます)")
out = ["# GENERATED by rag-container-install.sh -- do not edit: the setup'"'"'s settings (AI_ROUTER_*, AI_IMAGE_UPSCALE_*, SEARXNG_URL) and AI_ROUTER_EXTRA_TOML in rag-deploy.toml"]
table([], merged, out)
print("\n".join(out))
'
}

# /etc/rag-system/ai-router.toml: what is of this machine (docs/ai-router.md).
# The tokens, the table and the bundles are in AI-Router's database, not here.
# The setup writes [upscale], the SearXNG URL of [harness] and the yt-dlp
# switch of [turns]; AI_ROUTER_EXTRA_TOML is merged over them
# (ai_router_merged_toml).
write_ai_router_config() {
  if ! ai_router_installed; then
    drop_file "$AI_ROUTER_CONFIG"
    return 0
  fi
  local searxng="${AI_ROUTER_SEARXNG_URL:-}" sizes="" size text hide="" place
  while IFS= read -r place; do
    [[ -n "$place" && "$place" == /* && "$place" != *[[:cntrl:]]* ]] || continue
    hide+="${hide:+, }$(toml_string "$place")"
  done < <(ai_router_hide_paths)
  # The SearXNG of this machine, where the support services have one.
  if [[ -z "$searxng" && "${RAG_NODE_ROLE:-full}" != "ai" && "${INSTALL_BACKEND:-true}" == "true" ]]; then
    searxng="${SEARXNG_URL:-}"
  fi
  for size in ${AI_IMAGE_UPSCALE_TILE_SIZES//,/ }; do
    [[ "$size" =~ ^[0-9]+$ ]] || die "AI_IMAGE_UPSCALE_TILE_SIZES は数のカンマ区切りで書いてください: $AI_IMAGE_UPSCALE_TILE_SIZES"
    sizes+="${sizes:+, }$size"
  done
  text="$(
    printf 'listen = "127.0.0.1:%s"\n' "$AI_ROUTER_LISTEN_PORT"
    printf 'data_dir = %s\n' "$(toml_string "$AI_ROUTER_DATA_DIR")"
    if [[ "${AI_ROUTER_PUBLIC:-false}" == "true" ]]; then
      printf 'public_url = %s\n' "$(toml_string "${AI_ROUTER_PUBLIC_URL%/}")"
    fi
    printf 'admin_ui_dir = %s\n' "$(toml_string "$AI_ROUTER_ADMIN_UI_DIR")"
    if [[ -n "$hide" ]]; then
      printf 'hide_paths = [%s]\n' "$hide"
    fi
    printf '\n[upscale]\nbinary = %s\nmodel_dir = %s\nhelper = %s\n' \
      "$(toml_string "$AI_IMAGE_UPSCALE_BINARY")" "$(toml_string "$AI_IMAGE_UPSCALE_MODEL_DIR")" \
      "$(toml_string "$BACKEND_TARGET_DIR/release/ai_router_image")"
    [[ -z "$sizes" ]] || printf 'tile_sizes = [%s]\n' "$sizes"
    if [[ -n "$searxng" ]]; then
      printf '\n[harness]\nsearxng_url = %s\n' "$(toml_string "$searxng")"
    fi
    if [[ "${AI_ROUTER_YT_DLP:-false}" == "true" ]]; then
      printf '\n[turns]\nyt_dlp = true\nyt_dlp_program = "/usr/local/bin/yt-dlp"\n'
    fi
  )"
  text="$(printf '%s\n' "$text" | ai_router_merged_toml)" ||
    die "ai-router.toml が TOML になりません (AI_ROUTER_EXTRA_TOML を確かめてください)"
  printf '%s\n' "$text" | emit_file "$AI_ROUTER_CONFIG" 0600
}

# What the router's process reads from the environment: it reads none for its
# own configuration (the file above), but rag-core's code under it keeps its
# scratch files under RAG_DATA_DIR (`scratch::work_dir`). The place the
# converters are kept from is the file's `data_dir`, passed to rag-core, not
# this (ai-router-client-and-capabilities-2026-11-01.md).
write_ai_router_env() {
  if ! ai_router_installed; then
    drop_file "$AI_ROUTER_ENV"
    return 0
  fi
  {
    printf '# GENERATED by rag-container-install.sh -- 手編集禁止 (次回セットアップで上書きされる)\n'
    env_line RAG_DATA_DIR "$AI_ROUTER_DATA_DIR"
    env_line MALLOC_ARENA_MAX 2
  } | write_env_file "$AI_ROUTER_ENV"
}

# What the unit may not do, for a root process that faces the network and reads
# what strangers send (ai-router-security-review-2026-11-01.md RS-6). Only what
# its children need is left, found by taking each capability away from the unit
# in rag-system-dev and running a converter (yt-dlp) and a stdio MCP server
# under it: becoming a converter's uid (CAP_SETUID, CAP_SETGID), a namespace of
# its own for each (CAP_SYS_ADMIN), the workspaces' files that are the
# converter's (CAP_CHOWN, CAP_DAC_OVERRIDE), and, not shown by those two runs
# but done by the code, stopping a converter of another uid (CAP_KILL) and
# changing what it left (CAP_FOWNER). The system calls are a service's
# (@system-service has unshare and setns), the mounts of the converters and the
# MCP servers' /dev (@mount), and the seccomp filter a converter installs on
# itself (@sandbox). Not set: PrivateDevices (the upscaler keeps the GPU's
# nodes), ProtectControlGroups (the cgroups it delegates), RestrictNamespaces
# and the system calls of user namespaces (an MCP server of this machine may be
# a browser, which makes its own). The writable places are the data directory,
# the converters' workspaces, the MCP servers' home and /run (the converters'
# uid claims, the MCP servers' private /dev).
ai_router_unit_sandbox_lines() {
  printf '%s\n' NoNewPrivileges=yes ProtectSystem=strict ProtectHome=yes PrivateTmp=yes \
    ProtectKernelTunables=yes ProtectKernelModules=yes ProtectKernelLogs=yes ProtectClock=yes ProtectHostname=yes \
    LockPersonality=yes RestrictRealtime=yes RestrictSUIDSGID=yes SystemCallArchitectures=native \
    'RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK' \
    'SystemCallFilter=@system-service @mount @sandbox' SystemCallErrorNumber=EPERM \
    'CapabilityBoundingSet=CAP_CHOWN CAP_DAC_OVERRIDE CAP_FOWNER CAP_KILL CAP_SETGID CAP_SETUID CAP_SYS_ADMIN' \
    "ReadWritePaths=${AI_ROUTER_DATA_DIR} -${RAG_CONVERT_WORKSPACES} -${RAG_MCP_HOME} /run" \
    LimitNOFILE=65536 TasksMax=16384
}

# The unit. Root, like the backend: the converters it starts (ffmpeg, yt-dlp,
# the picture child, the upscaler) and the stdio MCP servers become their own
# users from root (rag_core::converter, harness::mcp), and the upscaler keeps
# the GPU's nodes; the broker (rag-convert@) does none of that. So the unit
# keeps the backend's shape: UMask=0077 (what it writes is root's), Delegate=yes
# (its converters get a cgroup of their own with a task and memory cap:
# rag_core::converter::prepare_cgroup), no PID namespace of its own (it reads
# the AI services' cgroups from outside to measure their memory,
# router/src/vram.rs). The port is turned away from any other listener
# (owner-router.nft, loaded at every start: 41).
write_ai_router_unit() {
  if ! ai_router_installed; then
    drop_file /etc/systemd/system/rag-ai-router.service
    return 0
  fi
  local wants="network-online.target" after="network-online.target rag-loopback-guard.service"
  # The units it calls, when this node has them: it starts after them, and does
  # not need them (its own round says which are up).
  if embedding_server_installed; then
    after+=" rag-llama-embedding.service"
  fi
  [[ "${INSTALL_OLLAMA:-true}" == "true" ]] && after+=" ollama.service"
  [[ "${INSTALL_AI_WHISPER:-true}" == "true" ]] && after+=" rag-whisper.service"
  emit_file /etc/systemd/system/rag-ai-router.service 0644 <<EOF
[Unit]
Description=AI-Router (RAG System)
After=${after}
Wants=${wants}
Requires=rag-loopback-guard.service

[Service]
Type=simple
WorkingDirectory=${AI_ROUTER_DATA_DIR}
EnvironmentFile=${AI_ROUTER_ENV}
UMask=0077
ExecStartPre=+/usr/sbin/nft -f ${LOOPBACK_GUARD_DIR}/owner-router.nft
ExecStart=${BACKEND_TARGET_DIR}/release/ai_router --config ${AI_ROUTER_CONFIG} serve
Restart=always
RestartSec=5
Delegate=yes
LimitCORE=0
$(ai_router_unit_sandbox_lines)

[Install]
WantedBy=multi-user.target
EOF
}

# The first table of the endpoints, from what this node installed: made once,
# while the table has no row (the admin's changes stay). Before the unit starts.
# The key of the embedding server goes in through the environment of this one
# command, not its arguments.
ai_router_first_table() {
  ai_router_installed || return 0
  local binary="$BACKEND_TARGET_DIR/release/ai_router"
  [[ -x "$binary" ]] || die "$binary がありません (AI-Router がビルドされていません)"
  AI_ROUTER_EMBEDDING_KEY="${LLAMA_CPP_EMBEDDING_SERVER_API_KEY:-}" ai_router_default_endpoints |
    "$binary" --config "$AI_ROUTER_CONFIG" endpoints import --if-empty -
}

# A command over the web apps' tree as the user that builds them: root for a
# production tree; for a dev tree the Vite user, which owns the node_modules of
# the workspace and may write nothing else of the tree (setpriv, an emptied
# environment, and the pnpm directories of rag-frontend-dev's unit).
as_web_user() {
  if [[ "${DEV_MODE:-false}" != "true" ]]; then
    "$@"
    return
  fi
  setpriv --reuid="$RAG_FRONTEND_DEV_USER" --regid="$RAG_FRONTEND_DEV_USER" --init-groups --no-new-privs -- \
    env -i HOME=/nonexistent PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 CI=true \
    PNPM_HOME="$BUILD_STATE_DIR/pnpm-home" XDG_CACHE_HOME="$BUILD_STATE_DIR/frontend-cache" "$@"
}

# The screen AI-Router serves, as a build in <dist>, published for the router to
# read: a new directory, and `current` pointed at it in one rename.
publish_ai_router_admin() {  # <dist>
  local dist="$1" site
  as_web_user mkdir -p "$AI_ROUTER_ADMIN_STATE_DIR"
  site="$(as_web_user mktemp -d "$AI_ROUTER_ADMIN_STATE_DIR/site.XXXXXX")"
  as_web_user chmod 0755 "$site"
  as_web_user cp -a "$dist/." "$site/"
  as_web_user ln -sfn "$site" "$AI_ROUTER_ADMIN_STATE_DIR/current.new"
  as_web_user mv -T "$AI_ROUTER_ADMIN_STATE_DIR/current.new" "$AI_ROUTER_ADMIN_UI_DIR"
  as_web_user find "$AI_ROUTER_ADMIN_STATE_DIR" -mindepth 1 -maxdepth 1 -name 'site.*' ! -path "$site" -exec rm -rf {} +
}

# A dev tree's admin screen. The tree is the host's repository, which this
# container's uid 1000 can write and root must not (security-review-fixes-2026-10-10.md
# SD-93), so the install and the build are the Vite user's (as_web_user: it owns
# the workspace's node_modules, prepare_dev_frontend), and the build goes to a
# directory of its own outside the tree. The install is narrowed to the admin
# screen, what it uses, and frontend-web (the admin screen builds from some of
# its sources, as build_web_apps says).
build_ai_router_admin_dev() {
  ai_router_installed || return 0
  log "Building AI-Router's admin screen from the dev tree"
  install_frontend_toolchain
  install -d -o "$RAG_FRONTEND_DEV_USER" -g "$RAG_FRONTEND_DEV_USER" -m 0700 "$BUILD_STATE_DIR/frontend-cache"
  install -d -o "$RAG_FRONTEND_DEV_USER" -g "$RAG_FRONTEND_DEV_USER" -m 0755 "$AI_ROUTER_ADMIN_STATE_DIR"
  cd /opt/rag-system
  as_web_user pnpm install --frozen-lockfile --prefer-offline --ignore-scripts --ignore-pnpmfile \
    --store-dir "$BUILD_STATE_DIR/pnpm-store" --filter 'ai-router-admin...' --filter 'web_ui...'
  # shellcheck disable=SC2016 # $1 is for the shell that sh -c starts
  as_web_user sh -c 'cd apps/ai-router-admin && exec pnpm exec vite build --configLoader runner --outDir "$1" --emptyOutDir' sh "$AI_ROUTER_ADMIN_STATE_DIR/dist"
  publish_ai_router_admin "$AI_ROUTER_ADMIN_STATE_DIR/dist"
}
