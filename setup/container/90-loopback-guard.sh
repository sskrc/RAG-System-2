# shellcheck shell=bash
# The loopback guard: which uids may reach which local ports (nftables).
#
# The services here ask for no key of whoever connects, and a converter that a
# crafted file took over is a local user like any other. The kernel lets only
# those that talk to a service connect: IPAddressDeny= in the units cannot, it
# goes by address.
# - Authentik's 9000 and 9443 (SD-90): root (docker-proxy) and Caddy. Anything
#   else that connects, directly or to the container's address, is the
#   gateway of the network to Authentik, the one address it takes
#   X-Forwarded-For from.
# - Caddy's ports for the LXD proxy devices (SD-89): root only. They read a
#   PROXY header from 127.0.0.1, and whoever writes one names the client.
# The uids are the ones there when the setup runs. The tables are loaded by the
# unit rag-loopback-guard, which the services need to start, and the setup
# looks at the tables after loading them.
LOOPBACK_GUARD_DIR=/etc/rag-system/loopback-guard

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
# is no such network. The WOPI host's port is the
# app's; its address is forwarded only when it is not host.docker.internal.
# With "require" (the callers after write_support_compose made the network) a
# network that cannot be found stops the setup: an empty table would be written
# to static.nft, and the guard loaded without it (a reload leaves the table that
# is there, and the next start has none), leaving Collabora's way out open.
guard_office_table_for_setup() {
  local require="${1:-}" bridge target host port address=""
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
  [[ "${RAG_NO_AUTH_ALLOWED:-false}" == "true" ]] || return 0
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
# a crafted file may have taken over - the converters, the dev build and the
# dev frontend - are turned away at the
# connection too, before they can try the port. The backend's port is open to
# its callers: root, Caddy and the index worker (rag-index, with the full
# token). Caddy's app port is
# reached by root only, the LXD proxy devices and the backend's own call to
# Office; Collabora's way back comes from a Docker bridge, which this chain
# does not see. Where there can be no no-auth mode, the sign-in is the key.
guard_app_output_rules() {
  [[ "${RAG_NO_AUTH_ALLOWED:-false}" == "true" ]] || return 0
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
  local dir="$LOOPBACK_GUARD_DIR" rules="" subnet office_table

  # A converter has an empty network of its own, and no converter's uid may
  # send anything out of the machine: the loopback is all its network. What a
  # converter parses is what any user uploaded.
  rules+="    meta skuid ${CONVERTER_UID_FIRST}-${CONVERTER_UID_LAST} oifname != \"lo\" drop
"

  # The stdio MCP servers' uids (RAG_SYSTEM_MCP_UID_FIRST..LAST, each server its own,
  # a pool apart from the converters'): a server with `network = false` runs in a
  # network namespace with nothing in it, and one with `network = true` keeps the
  # machine's, and reaches the web through the backend's egress proxy on the
  # loopback (RAG_SYSTEM_MCP_EGRESS_PORT; its environment names it). The proxy is
  # the one thing they may send to, whatever the server's own word is: no LAN, no
  # 169.254.169.254, no other service of the loopback, nothing that is not TCP to
  # that port. The proxy holds the rest to the public web's addresses on ports 80
  # and 443. (`ai_chat_base::confine`, ai-chat-move-back-c11b-2026-11-21.md.)
  rules+="    meta skuid ${RAG_SYSTEM_MCP_UID_FIRST}-${RAG_SYSTEM_MCP_UID_LAST} ip daddr 127.0.0.1 tcp dport ${RAG_SYSTEM_MCP_EGRESS_PORT} accept
    meta skuid ${RAG_SYSTEM_MCP_UID_FIRST}-${RAG_SYSTEM_MCP_UID_LAST} drop
"

  # The browsers' uids (RAG_SYSTEM_BROWSER_UID_FIRST..LAST, each user's browser its own):
  # the same, to their own egress proxy (RAG_SYSTEM_BROWSER_EGRESS_PORT), which Chromium is
  # told to use for everything (`--proxy-server`, the loopback not bypassed). No DNS, no
  # QUIC, no WebRTC's UDP, no LAN and no other service of the loopback: a page that took a
  # renderer over reaches the public web's 80 and 443 through the proxy, and nothing else.
  # (browser-server-chromium-2026-11-29.md.)
  rules+="    meta skuid ${RAG_SYSTEM_BROWSER_UID_FIRST}-${RAG_SYSTEM_BROWSER_UID_LAST} ip daddr 127.0.0.1 tcp dport ${RAG_SYSTEM_BROWSER_EGRESS_PORT} accept
    meta skuid ${RAG_SYSTEM_BROWSER_UID_FIRST}-${RAG_SYSTEM_BROWSER_UID_LAST} drop
"

  subnet="$(identity_network_subnet)"
  rules+="    ip daddr { 127.0.0.0/8${subnet:+, $subnet} } tcp dport { ${AUTHENTIK_HTTP_PORT}, ${AUTHENTIK_HTTPS_PORT} } meta skuid != { $(guard_uid_list caddy) } reject with tcp reset
"

  rules+="    tcp dport { $(guard_caddy_proxy_ports) } meta skuid != 0 reject with tcp reset
"
  local app_rules
  app_rules="$(guard_app_output_rules)"
  [[ -z "$app_rules" ]] || rules+="${app_rules}"$'\n'
  # In a variable, not in the file's heredoc: a failure in it stops the setup.
  office_table="$(guard_office_table_for_setup "${1:-}")" || die "Collabora のネットワークの規則を作れません"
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
Before=rag-backend.service rag-index-worker.service caddy.service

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
  # take a PROXY header from 127.0.0.1).
  emit_file /etc/systemd/system/caddy.service.d/loopback-guard.conf 0644 <<EOF
[Unit]
Requires=rag-loopback-guard.service
After=rag-loopback-guard.service
EOF
}

# The guard goes in before Caddy is written and started: its ports for the LXD
# proxy devices read a PROXY header from 127.0.0.1, and are open to every local
# user until it does. The users it names are made here (write_systemd_services
# makes them again, and writes the guard again for the ones it adds).
write_loopback_guard_early() {
  ensure_parser_users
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
  local dir="$LOOPBACK_GUARD_DIR"
  systemctl daemon-reload
  systemctl enable rag-loopback-guard >/dev/null 2>&1 || true
  systemctl reload-or-restart rag-loopback-guard ||
    die "rag-loopback-guard が読み込めません (journalctl -u rag-loopback-guard)。このホストの核か nftables が表を作れないので、サービスを誰からでも使える状態のままにしないよう止めます"
  guard_table_has rag_loopback_guard 'reject with tcp reset' ||
    die "nft list table inet rag_loopback_guard に規則がありません。サービスを誰からでも使える状態のままにしないよう止めます"
  guard_table_has rag_loopback_guard "meta skuid ${RAG_SYSTEM_MCP_UID_FIRST}-${RAG_SYSTEM_MCP_UID_LAST} drop" ||
    die "nft list table inet rag_loopback_guard に MCP のサーバーの規則がありません。MCP のサーバーを外へ出られるままにしないよう止めます"
  guard_table_has rag_loopback_guard "tcp dport ${RAG_SYSTEM_MCP_EGRESS_PORT} accept" ||
    die "nft list table inet rag_loopback_guard に MCP のサーバーの規則がありません (中継の口への accept)。MCP のサーバーを外へ出られるままにしないよう止めます"
  guard_table_has rag_loopback_guard "meta skuid ${RAG_SYSTEM_BROWSER_UID_FIRST}-${RAG_SYSTEM_BROWSER_UID_LAST} drop" ||
    die "nft list table inet rag_loopback_guard にチャットのブラウザの規則がありません。ブラウザを外へ出られるままにしないよう止めます"
  guard_table_has rag_loopback_guard "tcp dport ${RAG_SYSTEM_BROWSER_EGRESS_PORT} accept" ||
    die "nft list table inet rag_loopback_guard にチャットのブラウザの規則がありません (中継の口への accept)。ブラウザを外へ出られるままにしないよう止めます"
  # Collabora's network, where there is one: its rules are in the same file.
  if grep -q 'table inet rag_office_guard' "$dir/static.nft" 2>/dev/null; then
    guard_table_has rag_office_guard 'reject' ||
      die "nft list table inet rag_office_guard に規則がありません。Collabora を、コンテナの外へ出られる状態のままにしないよう止めます"
  fi
}
