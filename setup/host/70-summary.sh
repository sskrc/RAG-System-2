# shellcheck shell=bash
# What the setup prints when it is done.

print_summary() {
  local data_summary
  if [[ -n "${RAG_DATA_DIR:-}" ]]; then
    data_summary="Data directory: $RAG_DATA_DIR (mounted at $RAG_CONTAINER_DATA_DIR)"
  else
    data_summary="Data directory: inside LXD container at $RAG_CONTAINER_DATA_DIR"
  fi

  if [[ "$DEV_MODE" == "true" ]]; then
    cat <<EOF

Dev deployment is using a host source mount.

App URL:       $APP_PUBLIC_URL
Authentik URL: $AUTHENTIK_PUBLIC_URL
App upstream:  $PUBLIC_BIND_ADDRESS:$APP_SERVICE_PORT
Auth upstream: $PUBLIC_BIND_ADDRESS:$AUTHENTIK_SERVICE_PORT
$data_summary

Useful commands:
  lxc exec $LXD_CONTAINER_NAME -- systemctl status rag-backend
  lxc exec $LXD_CONTAINER_NAME -- systemctl status rag-index-worker
  lxc exec $LXD_CONTAINER_NAME -- systemctl status rag-frontend-dev

EOF
    print_ai_router_summary
    print_ai_chat_summary
    print_plain_http_warning
    return
  fi

  cat <<EOF

Deployment files were pushed into LXD; no host directory was mounted.

Generated secrets are in $(host_secrets_file) (host), with a copy at
$(container_secrets_file) in the container. Keep the host file (back it up
if you remove this directory): Authentik's database was created with these
secrets. If it is lost, the next setup reads them back from the container copy
as long as the container and its data still exist.

App URL:       $APP_PUBLIC_URL
Authentik URL: $AUTHENTIK_PUBLIC_URL
App upstream:  $PUBLIC_BIND_ADDRESS:$APP_SERVICE_PORT
Auth upstream: $PUBLIC_BIND_ADDRESS:$AUTHENTIK_SERVICE_PORT
$data_summary

Initial Authentik admin:
  username: $AUTHENTIK_BOOTSTRAP_USERNAME
  password: see AUTHENTIK_BOOTSTRAP_PASSWORD in $(host_secrets_file)

Useful commands:
  lxc exec $LXD_CONTAINER_NAME -- systemctl status rag-backend
  lxc exec $LXD_CONTAINER_NAME -- systemctl status rag-index-worker
  lxc exec $LXD_CONTAINER_NAME -- docker compose -p ragstack -f /etc/rag-system/support-services/docker-compose.yml ps

EOF
  print_ai_router_summary
  print_ai_chat_summary
  print_plain_http_warning
}

# Where the AI features come from: AI-Router runs in a container of its own
# (the sskrc/ai-router repository's installer), never in this one. The setup
# only passes on the address and the tokens it was given.
print_ai_router_summary() {
  if [[ -z "${AI_ROUTER_URL:-}" ]]; then
    cat <<EOF
AI-Router:     not set (AI_ROUTER_URL is empty): the files, the photos and the
               conversions work; the AI features are not offered. AI-Router is
               installed apart (docs/setup.md, "AI-Router につなぐ").

EOF
    return 0
  fi
  cat <<EOF
AI-Router:     $AI_ROUTER_URL  (token: $([[ -n "${AI_ROUTER_TOKEN:-}" ]] && echo set || echo "not set"), index worker's token: $([[ -n "${AI_ROUTER_WORKER_TOKEN:-}" ]] && echo set || echo "not set"))

EOF
}

# The chat server (ai-chat), apart from AI-Router, when one is set: its origin
# only, since a path may hold a key of a proxy in front of it, and whether a
# token is set, never the token (ai-chat-settings-s1-2026-11-12.md). The
# address was checked (validate_service_url): no user name, query or fragment.
print_ai_chat_summary() {
  [[ -n "${AI_CHAT_URL:-}" ]] || return 0
  local rest="${AI_CHAT_URL#*://}"
  cat <<EOF
Chat server:   ${AI_CHAT_URL%%://*}://${rest%%[/?#]*}  (token: $([[ -n "${AI_CHAT_TOKEN:-}" ]] && echo set || echo "not set"))

EOF
}

# With a plain-HTTP APP_PUBLIC_URL (the default), the session cookie has no
# Secure attribute (FS_COOKIE_SECURE follows the scheme), so it crosses the
# network in the clear, and since cookies are not kept apart by port, the
# browser also sends it to whatever listens on another port of the same host
# (security-review-fixes-2026-10-06.md SR-10). HTTPS cannot be forced from here, so
# the summary says so and how to switch.
print_plain_http_warning() {
  [[ "${APP_PUBLIC_URL,,}" == http://* ]] || return 0
  local host="${APP_PUBLIC_URL#*://}"
  host="${host%%/*}"
  if [[ "$host" == \[* ]]; then host="${host%%]*}]"; else host="${host%:*}"; fi
  cat <<EOF
WARNING: APP_PUBLIC_URL ($APP_PUBLIC_URL) が平文の http です。
  - ログインのセッションの Cookie が暗号化されずに流れ、経路の途中で読めます。
  - Cookie はポートで分けられないので、ブラウザーは同じホスト ($host) の
    別のポートにも Cookie を送ります。そのホストにログインできる人が空いたポートで
    待ち受ければ、利用者のセッションを受け取ってそのまま使えます。
  https にするには:
  1. TLS を終端するプロキシをこのホストの前に置く (例: tailscale serve、証明書を
     持った Caddy や nginx)。中継先はアプリが $PUBLIC_BIND_ADDRESS:$APP_SERVICE_PORT、
     Authentik が $PUBLIC_BIND_ADDRESS:$AUTHENTIK_SERVICE_PORT。
  2. $CONFIG_FILE の APP_PUBLIC_URL と AUTHENTIK_PUBLIC_URL を、そのプロキシの
     https:// の URL にする。
  3. ./async-setup.sh を流し直す。https の URL なら、Cookie に Secure が付き、
     HSTS のヘッダも送ります。
  詳しくは docs/setup.md の「HTTPS で公開する」。

EOF
}
