# shellcheck shell=bash
# The loopback guard: which uids may reach which local ports (nftables).

# A uid, or nothing when there is no such user (yet). Rendering, a stand-in.
guard_uid() {  # <user>
  if rendering; then
    rendered_uid "$1"
    return 0
  fi
  id -u "$1" 2>/dev/null || true
}

# "0, 993, ..." for the users of <names> that exist, after root.
guard_uid_list() {  # <user>...
  local list="0" user uid
  for user in "$@"; do
    uid="$(guard_uid "$user")"
    [[ -n "$uid" ]] && list+=", $uid"
  done
  printf '%s' "$list"
}

# The input chain's rules for the sockets of one service.
guard_cgroup_rules() {  # <mark> <cgroup path from /sys/fs/cgroup> [<port the service itself serves>]
  local mark="$1" path="$2" served="${3:-}" depth level except=""
  depth="$(awk -F/ '{ print NF }' <<<"$path")"
  [[ -n "$served" ]] && except="tcp dport != ${served} "
  for level in $(seq "$depth" "$((depth + 3))"); do
    printf '    iifname "lo" tcp flags & (syn | ack) == syn meta mark & %s != 0 %ssocket cgroupv2 level %s "%s" reject with tcp reset\n' \
      "$mark" "$except" "$level" "$path"
  done
}

# The table of one service: <table> <mark> <cgroup path> <uids that may connect> [<served port>]
guard_service_table() {
  local table="$1" mark="$2" path="$3" uids="$4" served="${5:-}"
  cat <<EOF
add table inet ${table}
delete table inet ${table}
table inet ${table} {
  chain output {
    type filter hook output priority filter; policy accept;
    tcp flags & (syn | ack) == syn meta skuid != { ${uids} } meta mark set meta mark | ${mark}
  }
  chain input {
    type filter hook input priority filter; policy accept;
$(guard_cgroup_rules "$mark" "$path" "$served")
  }
}
EOF
}

# Who may LISTEN on an AI service's port (open-research-priority-fixes-2026-10-26.md).
# The tables above say who may connect; the units that share the rag-ai
# user could still bind a port while its unit is down (before it starts, after
# an OOM, in RestartSec) and be sent every user's chunks and queries. A new
# connection to the port whose listening socket is not in the owner unit's
# cgroup is turned away. The cgroup is matched at the levels the other tables
# use, and the mark is set where it is the owner's: a wrong level never
# matches, and must not turn the owner away either. Loaded at every start of
# the unit, as its cgroup is new each time: until then the last one's is
# named, which no listener is in.
# Arguments: <table> <cgroup path from /sys/fs/cgroup> <port>
guard_owner_table() {
  local table="$1" path="$2" port="$3" depth level
  depth="$(awk -F/ '{ print NF }' <<<"$path")"
  printf 'add table inet %s\ndelete table inet %s\ntable inet %s {\n  chain input {\n' "$table" "$table" "$table"
  printf '    type filter hook input priority filter; policy accept;\n'
  for level in $(seq "$depth" "$((depth + 3))"); do
    printf '    iifname "lo" tcp flags & (syn | ack) == syn tcp dport %s socket cgroupv2 level %s "%s" meta mark set meta mark | %s\n' \
      "$port" "$level" "$path" "$LOOPBACK_GUARD_MARK_OWNER"
  done
  printf '    iifname "lo" tcp flags & (syn | ack) == syn tcp dport %s meta mark & %s == 0 reject with tcp reset\n' \
    "$port" "$LOOPBACK_GUARD_MARK_OWNER"
  printf '  }\n}\n'
}

# The unit of an owner table's service, from the file's tail ("<name>.nft", the
# argument).
guard_owner_unit() {
  local name="${1%.nft}"
  # AI-Router is not one of the list's services: its table is owner-router.nft.
  if [[ "$name" == "router" ]]; then
    printf '%s\n' rag-ai-router
    return 0
  fi
  # Nor is Ollama (owner-ollama.nft).
  if [[ "$name" == "ollama" ]]; then
    printf '%s\n' ollama
    return 0
  fi
  ai_services | awk -v name="$name" '$1 == name { print $3 }'
}

# The owner tables of the AI services this node's units serve: <dir>/owner-<name>.nft
# for each of the list's services that has a unit of ours (the ai-worker and
# whisper runtimes), the embedding server where there is one, and AI-Router
# (owner-router.nft: its port is the one the callers of this machine connect to).
write_owner_guards() {  # <dir>
  local dir="$1" name unit port runtime
  while read -r name _ unit _ port _ runtime; do
    [[ "$runtime" == "ai-worker" || "$runtime" == "whisper" ]] || continue
    guard_owner_table "rag_own_${name//-/_}" "system.slice/${unit}.service" "$port" |
      emit_file "$dir/owner-${name}.nft" 0644
  done < <(ai_services)
  if embedding_server_installed; then
    guard_owner_table rag_own_embedding system.slice/rag-llama-embedding.service "$LLAMA_CPP_EMBEDDING_SERVER_PORT" |
      emit_file "$dir/owner-embedding.nft" 0644
  else
    drop_file "$dir/owner-embedding.nft"
  fi
  if ai_router_installed; then
    guard_owner_table rag_own_router system.slice/rag-ai-router.service "$AI_ROUTER_LISTEN_PORT" |
      emit_file "$dir/owner-router.nft" 0644
  else
    drop_file "$dir/owner-router.nft"
  fi
  # Ollama's API port, as the others': while ollama.service is down no other uid takes it, and AI-Router (root)
  # would otherwise connect to whoever listens there first (ai-router-security-review-2026-11-01.md RS-11).
  # What its runners listen on is not fixed, and is not covered here (ollama.nft covers who may connect).
  if [[ "${INSTALL_OLLAMA:-true}" == "true" ]]; then
    local ollama_port="${OLLAMA_HOST##*:}"
    [[ "$ollama_port" =~ ^[0-9]+$ ]] || die "OLLAMA_HOST のポートが分かりません: $OLLAMA_HOST"
    guard_owner_table rag_own_ollama system.slice/ollama.service "$ollama_port" |
      emit_file "$dir/owner-ollama.nft" 0644
  else
    drop_file "$dir/owner-ollama.nft"
  fi
}

# The Docker network of Authentik's subnet, or nothing.
identity_network_subnet() {
  local subnet
  if rendering; then
    printf '%s' "$RENDERED_IDENTITY_SUBNET"
    return 0
  fi
  command -v docker >/dev/null 2>&1 || return 0
  subnet="$(docker network inspect ragstack_identity --format '{{(index .IPAM.Config 0).Subnet}}' 2>/dev/null || true)"
  [[ "$subnet" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/[0-9]+$ ]] && printf '%s' "$subnet"
  return 0
}

# The bridge of Collabora's Docker network, or nothing: the name set when the
# setup made the network, else the br-<id> Docker gave one that compose made.
office_network_bridge() {
  local name id
  if rendering; then
    printf '%s' "$RENDERED_OFFICE_BRIDGE"
    return 0
  fi
  command -v docker >/dev/null 2>&1 || return 0
  name="$(docker network inspect ragstack_office --format '{{index .Options "com.docker.network.bridge.name"}}' 2>/dev/null || true)"
  if [[ -z "$name" ]]; then
    id="$(docker network inspect ragstack_office --format '{{.Id}}' 2>/dev/null || true)"
    [[ "$id" =~ ^[0-9a-f]{12,} ]] && name="br-${id:0:12}"
  fi
  [[ "$name" =~ ^[A-Za-z0-9_.-]{1,15}$ ]] && printf '%s' "$name"
  return 0
}

# What a new connection from Collabora's network may reach (security-review-2026-10-12.md
# SE-53): the app's port (WOPI calls back to it) and nothing else. Collabora
# parses documents, and a crafted one that takes it over (or one whose content
# makes it fetch, which net.lok_allow now stops at the engine) would otherwise
# go through Docker's NAT to the other listeners of this container, the LXD
# bridge and the LAN; the compose network is neither internal nor filtered.
# The app is reached at host.docker.internal, which is this container's own
# address (host-gateway), so that one is an input rule: only that port, only to
# an address of this container. A WOPI host that is another machine (named in
# FS_WOPI_CALLBACK_URL) is forwarded, to its addresses and that port only.
# Established replies are not touched: a connection Caddy opens to Collabora's
# published port is not one that comes in from the bridge.
# Arguments: <bridge> <app port> [<forwarded address>,<forwarded address>...]
guard_office_table() {
  local bridge="$1" port="$2" forwarded="${3:-}" list=""
  if [[ -n "$forwarded" ]]; then
    list="    iifname \"${bridge}\" ct state new ip daddr { ${forwarded//,/, } } tcp dport ${port} accept"$'\n'
  fi
  cat <<EOF
add table inet rag_office_guard
delete table inet rag_office_guard
table inet rag_office_guard {
  chain input {
    type filter hook input priority filter; policy accept;
    iifname "${bridge}" ct state new tcp dport ${port} fib daddr type local accept
    iifname "${bridge}" ct state new reject
  }
  chain forward {
    type filter hook forward priority filter; policy accept;
${list}    iifname "${bridge}" ct state new reject
  }
}
EOF
}

# The host and the port of FS_WOPI_CALLBACK_URL, "<host> <port>": the port of
# the scheme when the URL has none. Brackets and user info are not the host.
wopi_callback_target() {
  python3 - "$FS_WOPI_CALLBACK_URL" <<'PY'
from urllib.parse import urlparse
import sys
parsed = urlparse(sys.argv[1])
print(parsed.hostname or "", parsed.port or (443 if parsed.scheme == "https" else 80))
PY
}

# The one IPv4 address of a WOPI host that is another machine, or nothing (the
# host is host.docker.internal, or does not resolve; loopback does not count).
# Collabora's network reaches a name only through /etc/hosts (extra_hosts), not
# through Docker's resolver: that asks the outside from the container's side of
# the bridge, where the guard's forward rules turn it away (security-review-2026-10-12.md
# SE-53). The compose and the guard both take it from here, so the name is the
# address the guard lets through.
wopi_host_address() {
  local host="$1"
  [[ -n "$host" && "$host" != "host.docker.internal" ]] || return 0
  { getent ahostsv4 "$host" 2>/dev/null || true; } | awk '$1 !~ /^127\./ { print $1 }' | sort -u | sed -n 1p
}

# guard_office_table for this setup's Collabora network, or nothing where there
# is no such network (an AI node has no Docker). The WOPI host's port is the
# app's; its address is forwarded only when it is not host.docker.internal.
# With "require" (the callers after write_support_compose made the network) a
# network that cannot be found stops the setup: an empty table would be written
# to static.nft, and the guard loaded without it (a reload leaves the table that
# is there, and the next start has none), leaving Collabora's way out open.
# install_ollama, in the parallel phase, may come before the network is made and
# does not ask for it.
guard_office_table_for_setup() {
  local require="${1:-}" bridge target host port address=""
  [[ "${RAG_NODE_ROLE:-full}" == "ai" ]] && return 0
  bridge="$(office_network_bridge)"
  if [[ -z "$bridge" ]]; then
    [[ "$require" == "require" ]] &&
      die "Collabora の docker ネットワーク ragstack_office のブリッジが分かりません (docker が止まっているか、ネットワークがありません)。Collabora の出口の規則 (rag_office_guard) を落としたまま進めないよう止めます"
    return 0
  fi
  target="$(wopi_callback_target)" || die "FS_WOPI_CALLBACK_URL が読めません: $FS_WOPI_CALLBACK_URL"
  read -r host port <<<"$target"
  [[ "$port" =~ ^[0-9]+$ ]] || die "FS_WOPI_CALLBACK_URL のポートが分かりません: $FS_WOPI_CALLBACK_URL"
  if [[ "$host" != "host.docker.internal" ]]; then
    address="$(wopi_host_address "$host")"
    [[ -n "$address" ]] ||
      log "WARNING: FS_WOPI_CALLBACK_URL のホスト ${host} の IPv4 アドレスが引けません。Collabora のネットワークからは、このコンテナ自身のアドレスのポート ${port} にしか出られません" >&2
  fi
  guard_office_table "$bridge" "$port" "$address"
}

# The ports of Caddy that the LXD proxy devices connect to (see
# caddy_proxy_ports), as an nft set body.
guard_caddy_proxy_ports() {
  local ports=() port
  while read -r port; do
    [[ -n "$port" ]] && ports+=("$port")
  done < <(caddy_proxy_ports)
  local IFS=,
  printf '%s' "${ports[*]}"
}

# What may reach the app's ports of Caddy, which listens on every address of
# the container (the Docker bridges' gateway is where Collabora calls back to
# the app). With no authentication every request is the administrator's, so
# where that can be, only the loopback (the LXD proxy devices connect from
# there) and the Docker bridges are let in: not eth0 on the LXD bridge, where
# any local user of the host and any container on the bridge can connect
# (security-review-fixes-2026-10-10.md SD-40). The Docker bridges are docker0 and the
# br-* of the compose networks, and Collabora's, which the setup names itself
# (rag-office, not a br-*): without it the WOPI calls back to the app were
# reset, and coolwsd showed "unauthorized WOPI host" for every document.
# Where no-auth cannot be (RAG_NO_AUTH_ALLOWED), the sign-in is what keeps
# others out and nothing is added.
guard_app_input_chain() {
  [[ "${RAG_NO_AUTH_ALLOWED:-false}" == "true" && "${RAG_NODE_ROLE:-full}" != "ai" ]] || return 0
  local interfaces='"lo", "docker0", "br-*"' office
  office="$(office_network_bridge)"
  [[ -z "$office" || "$office" == br-* ]] || interfaces+=", \"${office}\""
  cat <<EOF
  chain input {
    type filter hook input priority filter; policy accept;
    tcp dport { ${APP_SERVICE_PORT}, ${CADDY_PROXY_PORT_APP} } iifname != { ${interfaces} } reject with tcp reset
  }
EOF
}

# Who may connect to the backend's port and to Caddy's app port, where there
# can be no authentication (security-review-2026-10-12.md SE-14). There the
# administrator is whoever reaches the backend, and the backend asks no key of
# a connection on the loopback but Caddy's (X-Rag-Proxy, SE-14 in
# api/util.rs, which only Caddy and root hold). So the services whose parsers
# a crafted file may have taken over - Ollama and its runners, the MCP
# servers, the dev build and the dev frontend - are turned away at the
# connection too, before they can try the port. The backend's port is open to
# its callers: root, Caddy and the index worker (rag-index, with the full
# token). The AI services (rag-ai) call it no more: they hold no key, and the
# route they had went on 10-17 (ai-backend-api-keys-2026-10-28.md). Caddy's app port is
# reached by root only, the LXD proxy devices and the backend's own call to
# Office; Collabora's way back comes from a Docker bridge, which this chain
# does not see. Where there can be no no-auth mode, the sign-in is the key.
guard_app_output_rules() {
  [[ "${RAG_NO_AUTH_ALLOWED:-false}" == "true" && "${RAG_NODE_ROLE:-full}" != "ai" ]] || return 0
  printf '    tcp dport %s fib daddr type local meta skuid != { %s } reject with tcp reset\n' \
    "$FS_API_PORT" "$(guard_uid_list caddy "$RAG_INDEX_USER")"
  printf '    tcp dport %s fib daddr type local meta skuid != 0 reject with tcp reset\n' "$APP_SERVICE_PORT"
}

# The uids a converter runs as: `CONVERTER_UID_BASE` and the `CONVERTER_UID_COUNT - 1`
# above it, which rag_core::converter hands out (a test holds these two numbers to
# its constants).
# shellcheck disable=SC2034 # used by write_loopback_guard
CONVERTER_UID_FIRST=3000000
# shellcheck disable=SC2034
CONVERTER_UID_LAST=3004095

# With "require", Collabora's network has to be there (guard_office_table_for_setup).
write_loopback_guard() {
  local dir="$LOOPBACK_GUARD_DIR" rules="" uids port subnet ai_uid office_table
  ai_uid="$(guard_uid "$RAG_AI_USER")"

  # A converter has the empty network of its own but for one: yt-dlp keeps the
  # host's, and reaches the world through the proxy of the router, which holds it
  # to public addresses (`--proxy`). yt-dlp is held to that by nothing but its own
  # word, and it parses what any site sends it. So no converter's uid may send
  # anything out of the machine: the loopback is all its network, whatever it
  # does with the proxy's address (ai-router-security-review-2026-11-01.md RS-5).
  rules+="    meta skuid ${CONVERTER_UID_FIRST}-${CONVERTER_UID_LAST} oifname != \"lo\" drop
"

  if [[ "${INSTALL_OLLAMA:-true}" == "true" ]]; then
    port="${OLLAMA_HOST##*:}"
    [[ "$port" =~ ^[0-9]+$ ]] || die "OLLAMA_HOST のポートが分かりません: $OLLAMA_HOST"
    uids="$(guard_uid_list ollama)"
    rules+="    tcp dport ${port} fib daddr type local meta skuid != { ${uids} } reject with tcp reset
"
    guard_service_table rag_guard_ollama "$LOOPBACK_GUARD_MARK_OLLAMA" system.slice/ollama.service "$uids" |
      emit_file "$dir/ollama.nft" 0644
  else
    drop_file "$dir/ollama.nft"
  fi

  if [[ "${INSTALL_AI_WHISPER:-true}" == "true" && -n "$ai_uid" ]]; then
    # The Whisper service's own port (the list's; whisper-server's is picked
    # at random).
    guard_service_table rag_guard_whisper "$LOOPBACK_GUARD_MARK_WHISPER" system.slice/rag-whisper.service \
      "$(guard_uid_list "$RAG_AI_USER")" "$(ai_service_port whisper)" | emit_file "$dir/whisper.nft" 0644
  else
    drop_file "$dir/whisper.nft"
  fi

  # AI-Router's port: its callers on this machine are root (the backend, the
  # setup's tools), Caddy (the opened port) and the index worker, which will
  # call it for the embeddings. It checks a token, but whatever a crafted file
  # has taken over (the AI services, the converters, Ollama, the MCP servers,
  # yt-dlp) has no business with it, so they are turned away at the connection.
  if ai_router_installed; then
    rules+="    tcp dport ${AI_ROUTER_LISTEN_PORT} fib daddr type local meta skuid != { $(guard_uid_list "$RAG_INDEX_USER" caddy) } reject with tcp reset
"
  fi

  # The AI services this node runs (the ai-worker's modes and the Whisper
  # service) ask for no key: they bind the loopback and who may connect is
  # decided here (ai-backend-api-keys-2026-10-28.md). Their one caller is AI-Router
  # (root): the backend and the index worker ask AI-Router, not these (the
  # index worker is no caller of theirs since ai-removed-from-rag-system-2026-11-01.md);
  # Caddy opens AI-Router only, and
  # reaches none of them (the AI gateway that passed them through is gone). The
  # services themselves (rag-ai) call none, nor do the converters, Ollama or the
  # MCP servers.
  local -a ai_ports=()
  mapfile -t ai_ports < <(ai_local_service_ports)
  if ((${#ai_ports[@]} > 0)); then
    local ai_port_list
    ai_port_list="$(printf '%s, ' "${ai_ports[@]}")"
    rules+="    tcp dport { ${ai_port_list%, } } fib daddr type local meta skuid != { $(guard_uid_list) } reject with tcp reset
"
  fi

  if [[ "${RAG_NODE_ROLE:-full}" != "ai" ]]; then
    subnet="$(identity_network_subnet)"
    rules+="    ip daddr { 127.0.0.0/8${subnet:+, $subnet} } tcp dport { ${AUTHENTIK_HTTP_PORT}, ${AUTHENTIK_HTTPS_PORT} } meta skuid != { $(guard_uid_list caddy) } reject with tcp reset
"
  fi

  rules+="    tcp dport { $(guard_caddy_proxy_ports) } meta skuid != 0 reject with tcp reset
"
  local app_rules
  app_rules="$(guard_app_output_rules)"
  [[ -z "$app_rules" ]] || rules+="${app_rules}"$'\n'
  write_owner_guards "$dir"
  # In a variable, not in the file's heredoc: a failure in it stops the setup.
  office_table="$(guard_office_table_for_setup "${1:-}")" || die "Collabora のネットワークの規則を作れません"
  # An AI node has no Collabora: the table an earlier setup loaded there guards
  # nothing, and the file drops it. (Elsewhere an empty answer only means the
  # network is not made yet, and what is loaded stays.)
  if [[ -z "$office_table" && "${RAG_NODE_ROLE:-full}" == "ai" ]]; then
    office_table=$'add table inet rag_office_guard\ndelete table inet rag_office_guard'
  fi
  emit_file "$dir/static.nft" 0644 <<EOF
add table inet rag_loopback_guard
delete table inet rag_loopback_guard
table inet rag_loopback_guard {
  chain output {
    type filter hook output priority filter; policy accept;
${rules}  }
$(guard_app_input_chain)
}
${office_table}
EOF
  emit_file /etc/systemd/system/rag-loopback-guard.service 0644 <<EOF
[Unit]
Description=RAG System: who may connect to the services on the loopback
Before=ollama.service rag-whisper.service rag-backend.service rag-index-worker.service rag-ai-router.service caddy.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f ${dir}/static.nft
ExecReload=/usr/sbin/nft -f ${dir}/static.nft
ExecStop=-/usr/sbin/nft delete table inet rag_loopback_guard
ExecStop=-/usr/sbin/nft delete table inet rag_office_guard

[Install]
WantedBy=multi-user.target
EOF
  # Caddy does not start without the guard (its ports for the proxy devices
  # take a PROXY header from 127.0.0.1), nor does Ollama; both load
  # their cgroup rules again at every start.
  emit_file /etc/systemd/system/caddy.service.d/loopback-guard.conf 0644 <<EOF
[Unit]
Requires=rag-loopback-guard.service
After=rag-loopback-guard.service
EOF
  if [[ "${INSTALL_OLLAMA:-true}" == "true" ]]; then
    emit_file /etc/systemd/system/ollama.service.d/guard.conf 0644 <<EOF
[Unit]
Requires=rag-loopback-guard.service
After=rag-loopback-guard.service

[Service]
ExecStartPre=+/usr/sbin/nft -f ${dir}/ollama.nft
ExecStartPre=+/usr/sbin/nft -f ${dir}/owner-ollama.nft
EOF
  else
    drop_file /etc/systemd/system/ollama.service.d/guard.conf
  fi
}

# The guard goes in before Caddy is written and started: its ports for the LXD
# proxy devices read a PROXY header from 127.0.0.1, and are open to every local
# user until it does. The users it names are made here (write_systemd_services
# makes them again, and writes the guard again for the ones it adds).
write_loopback_guard_early() {
  ensure_ai_service_user
  write_loopback_guard require
  start_loopback_guard
}

# Whether `nft list table inet <table>` shows <needle>. Not a pipe into
# grep -q: under pipefail, grep leaves at the first match and nft, still
# writing, dies of SIGPIPE, so the table looked empty (found on dev).
guard_table_has() {  # <table> <needle>
  local listing
  listing="$(nft list table inet "$1" 2>/dev/null)" || return 1
  [[ "$listing" == *"$2"* ]]
}

# Loads what write_loopback_guard wrote, and stops the setup if a table is not
# there afterwards: a oneshot unit that failed, or one that succeeded on a
# kernel that took the file without the rule, both leave the services open.
start_loopback_guard() {
  local dir="$LOOPBACK_GUARD_DIR" entry unit file table
  systemctl daemon-reload
  systemctl enable rag-loopback-guard >/dev/null 2>&1 || true
  systemctl reload-or-restart rag-loopback-guard ||
    die "rag-loopback-guard が読み込めません (journalctl -u rag-loopback-guard)。このホストの核か nftables が表を作れないので、サービスを誰からでも使える状態のままにしないよう止めます"
  guard_table_has rag_loopback_guard 'reject with tcp reset' ||
    die "nft list table inet rag_loopback_guard に規則がありません。サービスを誰からでも使える状態のままにしないよう止めます"
  # Collabora's network, where there is one: its rules are in the same file.
  if grep -q 'table inet rag_office_guard' "$dir/static.nft" 2>/dev/null; then
    guard_table_has rag_office_guard 'reject' ||
      die "nft list table inet rag_office_guard に規則がありません。Collabora を、コンテナの外へ出られる状態のままにしないよう止めます"
  fi
  # The tables of the services that run now (the others load theirs when they
  # start). Their cgroup is there to be named only while they run.
  for entry in "ollama:ollama.service:rag_guard_ollama" "whisper:rag-whisper.service:rag_guard_whisper"; do
    file="$dir/${entry%%:*}.nft"
    unit="${entry#*:}"
    table="${unit#*:}"
    unit="${unit%%:*}"
    [[ -f "$file" ]] || continue
    systemctl is-active --quiet "$unit" || continue
    nft -f "$file" ||
      die "$file が読み込めません。核が socket cgroupv2 (Linux 5.13 以降) に対応していないと、$unit のポートを守れないので止めます"
    guard_table_has "$table" 'socket cgroupv2' ||
      die "nft list table inet $table に規則がありません"
  done
  # The owner tables of the units that run now (a unit loads its own at each
  # start; this puts the new cgroup in for the ones this run did not restart).
  for file in "$dir"/owner-*.nft; do
    [[ -f "$file" ]] || continue
    unit="$(guard_owner_unit "${file##*/owner-}")"
    [[ -n "$unit" ]] && systemctl is-active --quiet "$unit" || continue
    nft -f "$file" || die "$file が読み込めません。$unit のポートを、ほかのユニットが待ち受けられないようにできないので止めます"
  done
}
