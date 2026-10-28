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
    local gateway_url service
    gateway_url="http://$PUBLIC_BIND_ADDRESS:$AI_GATEWAY_PORT"
    cat <<EOF

AI node deployment complete (RAG_NODE_ROLE=ai).

AI gateway:    $gateway_url   (GET /healthz is open; everything else needs an API key)
API keys:      AI_GATEWAY_API_KEYS in $(host_secrets_file) (or your config)
$data_summary

Register these on the MAIN node (管理画面 → AI設定 → AIサービス エンドポイント),
one row per service, with a group name that is NOT used by the main node's GPU (e.g. remote1),
and one of the keys above in the row's API key:
EOF
    while read -r service _; do
      [[ -n "$service" ]] || continue
      printf '  %-9s %s/%s\n' "$service" "$gateway_url" "$service"
    done < <(ai_gateway_services)
    cat <<EOF

Check from the main node:
  curl -fsS $gateway_url/healthz
  curl -fsS -H "Authorization: Bearer <key>" $gateway_url/ollama/api/version

Useful commands:
  lxc exec $LXD_CONTAINER_NAME -- systemctl status caddy ollama $(ai_service_units | tr '\n' ' ')

EOF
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
  print_plain_http_warning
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
