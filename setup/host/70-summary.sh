# shellcheck shell=bash
# What the setup prints when it is done.

print_summary() {
  local data_summary
  if [[ -n "${RAG_DATA_DIR:-}" ]]; then
    data_summary="Data directory: $RAG_DATA_DIR (mounted at $RAG_CONTAINER_DATA_DIR)"
  else
    data_summary="Data directory: inside LXD container at $RAG_CONTAINER_DATA_DIR"
  fi

  if [[ "${RAG_NODE_ROLE:-full}" == "ai" ]]; then
    local router_url="${AI_ROUTER_PUBLIC_URL%/}"
    cat <<EOF

AI node deployment complete (RAG_NODE_ROLE=ai). This node runs AI-Router.

AI-Router:     $router_url   (upstream $PUBLIC_BIND_ADDRESS:$AI_ROUTER_PORT; GET /healthz is open; everything else needs a token)
Admin screen:  $([[ "${AI_ROUTER_ADMIN_PUBLIC:-false}" == "true" ]] && printf '%s/ui/   (the admin token below)' "$router_url" || printf 'not opened (AI_ROUTER_ADMIN_PUBLIC); reach it from the container (the admin token below)')
$data_summary

EOF
    print_ai_router_token_notice
    cat <<EOF
Check:
  curl -fsS $router_url/healthz
  curl -fsS -H "Authorization: Bearer <token>" $router_url/v1/capabilities

Useful commands:
  lxc exec $LXD_CONTAINER_NAME -- ai_router token list
  lxc exec $LXD_CONTAINER_NAME -- systemctl status caddy rag-ai-router ollama $(ai_service_units | tr '\n' ' ')

EOF
    print_ai_router_plain_http_warning
    return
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
  lxc exec $LXD_CONTAINER_NAME -- systemctl status rag-yomitoku
  lxc exec $LXD_CONTAINER_NAME -- systemctl status rag-frontend-dev

EOF
    print_ai_router_summary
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
  lxc exec $LXD_CONTAINER_NAME -- systemctl status rag-yomitoku
  lxc exec $LXD_CONTAINER_NAME -- docker compose -p ragstack -f /etc/rag-system/support-services/docker-compose.yml ps

EOF
  print_ai_router_summary
  print_plain_http_warning
}

# The admin's first token, once: it is not kept anywhere, and the router keeps
# only its hash. Nothing when this run made none (an earlier one did).
print_ai_router_token_notice() {
  if [[ -n "$FIRST_AI_ROUTER_ADMIN_TOKEN" ]]; then
    cat <<EOF
AI-Router's admin token (shown this once; only its hash is kept):

  $FIRST_AI_ROUTER_ADMIN_TOKEN

  Paste it into the admin screen. To make another, or if this is lost, in the container:
  echo '{"admin": true}' | ai_router token create --name <name> --policy -

EOF
  else
    cat <<EOF
AI-Router has an admin token from an earlier setup (not shown again). To make another:
  echo '{"admin": true}' | lxc exec -T $LXD_CONTAINER_NAME -- ai_router token create --name <name> --policy -

EOF
  fi
}

# AI-Router on a node that has the backend too: where it is, and its token.
print_ai_router_summary() {
  ai_router_installed || return 0
  local opened="127.0.0.1:$AI_ROUTER_LISTEN_PORT in the container (not opened)"
  [[ "${AI_ROUTER_PUBLIC:-false}" != "true" ]] || opened="${AI_ROUTER_PUBLIC_URL%/}  (upstream $PUBLIC_BIND_ADDRESS:$AI_ROUTER_PORT)"
  cat <<EOF
AI-Router:     $opened
Admin screen:  $([[ "${AI_ROUTER_PUBLIC:-false}" == "true" && "${AI_ROUTER_ADMIN_PUBLIC:-false}" == "true" ]] && printf '%s/ui/' "${AI_ROUTER_PUBLIC_URL%/}" || printf 'not opened (AI_ROUTER_PUBLIC / AI_ROUTER_ADMIN_PUBLIC)')
RAG-System's use of it: AI_ROUTER_URL $AI_ROUTER_URL, token from $AI_ROUTER_TOKENS_DIR/rag-system in the container (into backend.env)

EOF
  print_ai_router_token_notice
  [[ "${AI_ROUTER_PUBLIC:-false}" != "true" ]] || print_ai_router_plain_http_warning
}

# AI-Router has a token on every path but /healthz and the screen, and a plain-http
# URL sends it in the clear.
print_ai_router_plain_http_warning() {
  [[ "${AI_ROUTER_PUBLIC_URL,,}" == http://* ]] || return 0
  cat <<EOF
WARNING: AI_ROUTER_PUBLIC_URL ($AI_ROUTER_PUBLIC_URL) が平文の http です。
  トークンも、AI に送る内容 (利用者のファイルを含みます) も暗号化されずに流れます。
  インターネットや信頼できない経路に開く前に、TLS を終端するプロキシをこのホストの前に置き
  ($PUBLIC_BIND_ADDRESS:$AI_ROUTER_PORT へ中継)、AI_ROUTER_PUBLIC_URL をその https:// の URL にして
  ./async-setup.sh を流し直してください。詳しくは docs/setup.md の「AI-Router を開く」。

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
