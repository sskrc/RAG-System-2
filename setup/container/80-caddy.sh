# shellcheck shell=bash
# Caddy: the routes, the policies, the Caddyfile.

# Caddy が公開サイト (APP_SERVICE_PORT) から中継する経路は deploy/proxy-routes.json の
# 1 つ (dev の Vite も同じ表から server.proxy を作る。architecture-review-proxy-routes-2026-10-30.md。
# 前は 2 つの表で、片方にだけ抜けた経路は dev で動いて本番で壊れた: PA-163 の /api/google-drive)。
# 経路ごとの違いは caddy_proxy_handle の case だけ。
# 表の外: /share は本番だけ (frontend_handle。dev は Vite が SPA を返す)。
# PROXY_ROUTES_MANIFEST は束ねたインストーラの頭にある (setup/bundle-container.sh)。

# 表を 1 経路 1 行で出す: "<パス> <行き先 backend|collabora> <本文の上限 (- は無し)>"。
caddy_proxy_routes() {
  python3 - "$PROXY_ROUTES_MANIFEST" <<'PY'
import json, sys
for r in json.load(open(sys.argv[1]))["routes"]:
    print(r["path"], r["target"], r["body_limit"] or "-")
PY
}

# Collabora (coolwsd) の入口のうち、公開サイトから届いてよいもの (許可リスト。
# security-review-fixes-2026-10-12.md SE-51・SE-52)。1 行 1 入口で "<メソッド (, 区切り)> <正規表現>"。
# 表に無い /browser・/hosting・/cool の要求は、coolwsd が何を持っていても 403 にする。
# 前は「危険な名前だけを 403 にする」拒否リストで、get-thumbnail が抜けていた。coolwsd は
# WOPI を通らずに文書を受ける REST (convert-to・get-thumbnail・extract-*・
# transform-document-structure・render-search-result) を送信元のアドレスでしか絞らず、
# Caddy と docker を通ると誰でも private に見える。拒否リストでは、版が上がって増えた入口も
# 自動で公開されるので、アプリが使うものだけを通す。
# 照合するのは、パーセント復号した後の、整理していない要求パス ({http.request.uri.path})。
# Caddy の path マッチャは整理した後のパスを見る一方、coolwsd には生のパスが渡る
# (/cool/convert-to/../ws は /cool/ws に整理されて拒否リストを抜ける。SE-52) ので使わない。
# 正規表現に { } を書かない (Caddy が置換の印と読む)。
# 入口は、dev の coolwsd (COLLABORA_IMAGE と同じ像) で表計算を読み取りで開き、書き出しと
# 画像の挿入まで試したときにクライアントが送ったものと、bundle.js・global.js の URL の組み立て:
#   WebSocket   GET       /cool/ws?WOPISrc=...
#   貼り付け     GET/POST  /cool/clipboard
#   画像の挿入   POST      /cool/<WOPISrc>/insertfile
#   書き出し     GET       /cool/<WOPISrc>/download/<id>
#   静的資材     GET       /browser/<版のハッシュ>/...  (cool.html だけは上の表でバックエンド)
#   死活         GET       /hosting/discovery  (バックエンドの /system/office-status)
# <WOPISrc> は encodeURIComponent した URL (復号すると http://host/api/wopi/files/<id>)。
# /hosting/capabilities・/cool/relateddocument・/cool/signature・/cool/status は、
# アプリが使わないので通さない。
CADDY_COLLABORA_ALLOWED=(
  'GET,HEAD ^/hosting/discovery$'
  'GET ^/cool/ws$'
  'GET,POST ^/cool/clipboard$'
  'POST ^/cool/https?://[A-Za-z0-9._:-]+/api/wopi/files/[A-Za-z0-9_-]+/insertfile$'
  'GET,HEAD ^/cool/https?://[A-Za-z0-9._:-]+/api/wopi/files/[A-Za-z0-9_-]+/download/[A-Za-z0-9_.~-]+$'
  'GET,HEAD ^/browser/[0-9a-f]+(/[A-Za-z0-9_@-][A-Za-z0-9_@.-]*)+$'
)

# 許可の中から取り除くもの (許可を先に評価せず、これを先に 403 にする)。
#   (^|/)[.]                      . と .. の段と、隠しファイル。coolwsd は整理しない
#   ^/browser/[0-9a-f]+/[Aa][Dd]..  管理画面 (admin/・admin-bundle.js・adminIntegratorSettings.html)。
#                                   大文字小文字を問わない (RE2 の (?i) は grep -E で検査できない)
CADDY_COLLABORA_DENIED=(
  '(^|/)[.]'
  '^/browser/[0-9a-f]+/[Aa][Dd][Mm][Ii][Nn]'
)

# caddy_proxy_routes の 1 行を handle ブロックにする。呼び手が app_scheme /
# app_hostport / strip_client_auth_headers を用意する。経路ごとの違いはここの case だけ。
caddy_proxy_handle() {
  local path="$1" target="$2" limit="$3" body="" pre="" upstream_block
  if [[ "$limit" != "-" ]]; then
    body="        request_body {
            max_size ${limit}
        }
"
  fi
  case "$path" in
    /api/setup)
      # 初回セットアップは、サーバーの上 (か SSH のトンネル) から開いたときだけ。
      # LXD の proxy は PROXY protocol で本当の送信元を渡すので、外からは
      # 127.0.0.1 に見えない。ワンタイムトークン (setup.rs) と二重にかける (SR-7)。
      # 同じホストに置いた前段のプロキシを通った要求は、誰のものでも 127.0.0.1 から来る。
      # プロキシの付ける X-Forwarded-For を持つ要求は、直に開いたものではないので断る。
      pre="        @setup_remote not remote_ip 127.0.0.1/32 ::1/128
        respond @setup_remote \"setup is only reachable from the server itself\" 403
        @setup_forwarded header X-Forwarded-For *
        respond @setup_forwarded \"setup is only reachable from the server itself\" 403
"
      ;;
    /api/v1/public)
      # 未認証の入口なので本文は小さく (PA-13)。共有へのアップロードだけは
      # ファイルの中身なので外す (バックエンドがルートごとに上限を持つ)。
      body="        @public_small not path /api/v1/public/shares/*/upload
        request_body @public_small {
            max_size ${limit}
        }
"
      ;;
  esac
  if [[ "$target" == "collabora" ]]; then
    # Collabora (plain HTTP on loopback; no dedicated public port). Cookies are
    # stripped: Collabora never uses them (WOPI auth travels in access_token)
    # and oversized cookies (e.g. Authentik sessions, shared per-host across
    # ports) exceed coolwsd's header size limit, which makes it hang.
    # 通すのは CADDY_COLLABORA_ALLOWED の入口だけ。route は書いた順に評価され、
    # 許可を外した denied が先、最後の respond 403 が「表に無いもの」(SE-51・SE-52)。
    local family="${path#/}" proxy_headers="" rule methods regex denied="" n=0
    if [[ "$path" == "/cool" ]]; then
      # coolwsd (ssl.termination=true) validates the websocket Origin against
      # https://<Host>; normalize it so any public scheme/host works.
      proxy_headers="
                header_up Origin \"https://{http.request.hostport}\""
    fi
    proxy_headers+="
                header_up -Cookie"
    for regex in "${CADDY_COLLABORA_DENIED[@]}"; do
      denied+="${denied:+|}${regex}"
    done
    upstream_block="        route {
            @${family}_denied vars_regexp {http.request.uri.path} ${denied}
            respond @${family}_denied 403
"
    for rule in "${CADDY_COLLABORA_ALLOWED[@]}"; do
      methods="${rule%% *}"
      regex="${rule#* }"
      [[ "$regex" == "^${path}/"* || "$regex" == "^${path}\$" ]] || continue
      n=$((n + 1))
      upstream_block+="
            @${family}_${n} {
                method ${methods//,/ }
                vars_regexp {http.request.uri.path} ${regex}
            }
            reverse_proxy @${family}_${n} ${collabora_upstream} {${proxy_headers}
            }
"
    done
    upstream_block+="
            respond 403
        }"
  elif [[ "$path" == "/browser/dist/cool.html" ]]; then
    # cool.html goes through the backend so WOPISrc and data-host get
    # rewritten for whatever host/scheme the browser is using; it reads the
    # request's own Host, so the forwarded headers are left to Caddy.
    upstream_block="        reverse_proxy 127.0.0.1:${FS_API_PORT} {
${strip_client_auth_headers}
        }"
  else
    upstream_block="        reverse_proxy 127.0.0.1:${FS_API_PORT} {
            header_up X-Forwarded-Proto ${app_scheme}
            header_up X-Forwarded-Host ${app_hostport}
${strip_client_auth_headers}
        }"
  fi
  # Collabora's three paths are directories (/browser/<hash>/..., /hosting/..., /cool/...), so
  # their handles take "<path>/*": "/browser*" would also catch an app file whose name begins so.
  local glob="${path}*"
  [[ "$target" == "collabora" ]] && glob="${path}/*"
  printf '    handle %s {\n%s%s%s\n    }\n\n' "$glob" "$pre" "$body" "$upstream_block"
}

# Caddy's admin API listens on a Unix socket in a directory only the caddy
# user can enter (security-review-2026-10-06.md SR-42). By default it listens
# on localhost:2019 without authentication, so any process in the container
# (a service, a user's code) could POST /load a config of its own for the
# public site, or read the proxy's secret from GET /config/.
# `systemctl reload caddy` keeps working: its ExecReload runs `caddy reload`
# as the caddy user, which takes the admin address from the Caddyfile.
CADDY_ADMIN_SOCKET=/run/caddy/admin.sock

# /run/caddy comes from the unit (RuntimeDirectory, owned by User=caddy) and
# goes away when Caddy stops, taking a stale socket with it.
write_caddy_admin_socket_dropin() {
  emit_file /etc/systemd/system/caddy.service.d/admin-socket.conf 0644 <<EOF
# GENERATED by rag-container-install.sh: the admin API's socket directory
# (${CADDY_ADMIN_SOCKET}, set in the Caddyfile's global options).
[Service]
RuntimeDirectory=caddy
RuntimeDirectoryMode=0700
EOF
}

# The Caddyfile holds the secret that marks a request as the proxy's
# (FS_PROXY_SECRET), so only root and the caddy group (Caddy reads it as the
# caddy user) may read it (SR-42). The contents come on stdin.
write_caddyfile_contents() {
  emit_file /etc/caddy/Caddyfile 0640 root caddy
}

# Reload Caddy after writing the Caddyfile. The first setup with the admin
# socket gets a failed reload (the running Caddy still listens on
# localhost:2019 and has no /run/caddy), and the restart starts it with both.
reload_caddy() {
  systemctl daemon-reload
  systemctl enable --now caddy
  systemctl reload caddy || systemctl restart caddy
}

# The ports Caddy has for the LXD proxy devices, next to the public ones:
# CADDY_PROXY_PORT_* of setup/constants.json, which the host's proxy devices
# connect to. A public port reads no PROXY header; these read one from
# 127.0.0.1, the address the devices connect from, and the guard
# (write_loopback_guard) lets only root connect to them
# (security-review-2026-10-10.md SD-89).

# The ports above that this node's Caddy has, one per line.
caddy_proxy_ports() {
  printf '%s\n%s\n' "$CADDY_PROXY_PORT_APP" "$CADDY_PROXY_PORT_AUTH"
}

# Global options of every Caddyfile the setup writes (PA-164). The LXD proxy
# devices connect to Caddy from 127.0.0.1 and send a PROXY protocol header
# with the real client address (configure_lxd_proxies); Caddy takes the
# address from it, so X-Forwarded-For and the backend's per-client limits
# (client_ip) see the client instead of 127.0.0.1 for everyone. Only the
# ports of caddy_proxy_ports read the header, and only from 127.0.0.1. On the
# public ports 127.0.0.1 is anyone on this host: a local process that put a
# header in front of its request named whatever client address it liked, and
# so started every per-client limit over (SD-89). There the header is not read
# (the request is refused as malformed).
caddy_global_options() {
  # grep reads the whole list: `grep -q` stops at the match, caddy then dies
  # of SIGPIPE, and under pipefail the module counted as missing.
  rendering || caddy list-modules 2>/dev/null | grep -x 'caddy.listeners.proxy_protocol' >/dev/null ||
    die "この Caddy ($(caddy version 2>/dev/null | awk '{print $1}')) には proxy_protocol の listener wrapper がありません (2.7 以降が要る。Caddy の apt リポジトリから入れる: ensure_caddy_repo)"
  # A proxy that ends TLS in front of the host (FRONT_PROXY_ADDRESSES, single
  # addresses the host checked) is the one whose X-Forwarded-For names the client: read
  # from the right, up to the first address that is not one of them, so that what a client
  # wrote into the header itself is never taken. Only on the ports whose peer the PROXY
  # header names; with no such address, the peer is the client.
  local port front_proxies=""
  if [[ -n "${FRONT_PROXY_ADDRESSES:-}" ]]; then
    front_proxies="        trusted_proxies static ${FRONT_PROXY_ADDRESSES}"$'\n'
    front_proxies+="        trusted_proxies_strict"$'\n'"        client_ip_headers X-Forwarded-For"$'\n'
  fi
  printf '{\n    admin unix/%s\n' "${CADDY_ADMIN_SOCKET}"
  while read -r port; do
    [[ -n "$port" ]] || continue
    printf '    servers :%s {\n        listener_wrappers {\n            proxy_protocol {\n                allow 127.0.0.1/32\n            }\n        }\n%s    }\n' "$port" "$front_proxies"
  done < <(caddy_proxy_ports)
  printf '}\n'
}

# The policies (deploy/content-security-policies.env, the copy the backend and
# Vite read too), from the unpacked tree. write_caddyfile reads them: the
# bootstrap phase runs before the tree is unpacked, and the installer has no
# SCRIPT_DIR (it read "$SCRIPT_DIR/deploy/…" when it was loaded, which would
# have stopped it at the start with an unbound variable;
# architecture-review-setup-split-2026-10-18.md).
CONTENT_SECURITY_POLICIES="${RAG_TREE:-/opt/rag-system}/deploy/content-security-policies.env"

# Files of the frontend served under a policy other than the app's: "<path>
# <variable holding the policy, or - for none> [isolated]". `isolated` adds the
# headers for a page that runs what a model wrote: no DNS prefetch (a name in a
# <link rel=dns-prefetch> reaches a resolver outside the policy's connect rules)
# and no Referer. No page is sent COOP/COEP: with COEP on the app, the frames of
# Collabora, Scratch and WebVensim would stop loading. The separate apps (v86,
# EmulatorJS, Scratch, Netron) bring their own scripts and are left as they
# are; the preview frames and the STEP, 3DM and Typst workers have policies of their own. Each
# is a handle of its own with no fallback, so a missing file there is a 404.
# WebVensim's editor is vendored too but has a policy (no network, eval only in
# its simulation worker); Caddy puts the longer path's handle first.
# Under one handle with the app's try_files, a missing path was rewritten to
# /index.html after its header had already been chosen by the original path,
# and the app went out without its policy (SC-23).
FRONTEND_OWN_POLICY_FILES=(
  "/preview-frame.html PREVIEW_FRAME_CONTENT_SECURITY_POLICY"
  "/simulation-host.html SIMULATION_HOST_CONTENT_SECURITY_POLICY isolated"
  "/simulation-frame.html SIMULATION_FRAME_CONTENT_SECURITY_POLICY isolated"
  "/swf-frame.html SWF_FRAME_CONTENT_SECURITY_POLICY"
  "/assets/stepImport.worker-* STEP_WORKER_CONTENT_SECURITY_POLICY"
  "/assets/rhino3dm.worker-* STEP_WORKER_CONTENT_SECURITY_POLICY"
  "/assets/typstRender.worker-* STEP_WORKER_CONTENT_SECURITY_POLICY"
  "/v86.html -"
  "/lib/v86/* -"
  "/emulator.html -"
  "/emulatorjs/* -"
  "/libs/scratch/* -"
  "/libs/webvensim/assets/sim-worker-* WEBVENSIM_WORKER_CONTENT_SECURITY_POLICY"
  "/libs/webvensim/* WEBVENSIM_CONTENT_SECURITY_POLICY"
  "/netron/* NETRON_CONTENT_SECURITY_POLICY"
)

# How the frontend's files are served (frontend-static-cache-2026-12-26.md): the copy
# compressed when the site was built (precompress.mjs) for a browser that takes it, and
# how long a browser may keep one without asking.
#
# - A file the build names by its content (`/assets/<name>-<hash>.<ext>`) never changes:
#   kept for a year. Only the ones that are there: a missing one is a 404 that is not
#   kept, never the app's page under a script's name.
# - Everything else (the page, theme-init.js, /libs/*, /assets/workers/*) has the same
#   name in the next version: asked for again each time, which costs a 304.
FRONTEND_FILE_SERVER="file_server {
            precompressed br gzip
        }"
FRONTEND_ASSET_CACHE='@missing not file
        handle @missing {
            header Cache-Control no-store
            respond 404
        }
        @hashed path_regexp ^/assets/[^/]+-[A-Za-z0-9_-]{8}\.[a-z0-9]+$
        @unhashed not path_regexp ^/assets/[^/]+-[A-Za-z0-9_-]{8}\.[a-z0-9]+$
        header @unhashed Cache-Control no-cache
        header @hashed Cache-Control "public, max-age=31536000, immutable"'

# The handles for FRONTEND_OWN_POLICY_FILES.
frontend_own_policy_handles() {
  local entry path policy_var flags
  for entry in "${FRONTEND_OWN_POLICY_FILES[@]}"; do
    flags=""
    read -r path policy_var flags <<<"$entry"
    printf '    handle %s {\n        root * %s/current\n' "$path" "$FRONTEND_STATE_DIR"
    if [[ "$policy_var" != "-" ]]; then
      printf '        header Content-Security-Policy "%s"\n' "${!policy_var}"
    fi
    if [[ " $flags " == *" isolated "* ]]; then
      printf '        header X-DNS-Prefetch-Control "off"\n        header Referrer-Policy "no-referrer"\n'
    fi
    if [[ "$path" == /assets/* ]]; then
      printf '        %s\n' "$FRONTEND_ASSET_CACHE"
    else
      printf '        header Cache-Control no-cache\n'
    fi
    printf '        %s\n    }\n\n' "$FRONTEND_FILE_SERVER"
  done
}

write_caddyfile() {
  local global_options
  # shellcheck source=deploy/content-security-policies.env
  source "$CONTENT_SECURITY_POLICIES" || return 1
  # die inside $(...) only ends the subshell.
  global_options="$(caddy_global_options)" || exit 1
  write_caddy_admin_socket_dropin
  log "Writing Caddy reverse proxy"
  local app_hostport app_scheme auth_hostport auth_scheme frontend_handle
  # 内部トークンは管理者 (uid 0) として振る舞う万能鍵で、クライアントが送って
  # よいものではないので、公開サイトを通る要求からは必ず剥がす。バックエンド側の
  # 送信元ガードとの二重防御。身元はバックエンドが要求の内側に持ち、ヘッダには
  # 載せない (architecture-review-identity-2026-10-17.md)。
  local strip_client_auth_headers
  strip_client_auth_headers='            header_up -X-Internal-Token'
  # Caddy の中継の印。バックエンドはこれを持つ要求の X-Forwarded-For だけを
  # 送信元として信じ、ほかは TCP の相手を使う (SC-31)。header_up はクライアントが
  # 同じ名前で送った値を置き換える。X-Forwarded-For は、Caddy が決めた利用者の
  # アドレス 1 つだけにする (前段のプロキシのアドレスを後ろに足さない)。
  strip_client_auth_headers+="
            header_up X-Rag-Proxy \"${FS_PROXY_SECRET:?FS_PROXY_SECRET is not set}\"
            header_up X-Forwarded-For {client_ip}"
  app_hostport="$(url_hostport "$APP_PUBLIC_URL")"
  app_scheme="$(url_scheme "$APP_PUBLIC_URL")"
  # Where the allowed Collabora requests go: the upstream the backend fetches
  # cool.html from too, so that changing it moves both (caddy_proxy_handle).
  local collabora_upstream
  collabora_upstream="$(url_scheme "$FS_COLLABORA_UPSTREAM_URL")://$(url_hostport "$FS_COLLABORA_UPSTREAM_URL")"
  auth_hostport="$(url_hostport "$AUTHENTIK_PUBLIC_URL")"
  auth_scheme="$(url_scheme "$AUTHENTIK_PUBLIC_URL")"
  local proxy_handles="" route routes
  # Read whole first: a table that cannot be read must not become a site with no API.
  routes="$(caddy_proxy_routes)" && [[ -n "$routes" ]] || die "中継する経路の表 ($PROXY_ROUTES_MANIFEST) を読めません"
  while read -r route; do
    # shellcheck disable=SC2086 # the row is "<path> <target> <limit>"
    proxy_handles+="$(caddy_proxy_handle $route)"$'\n\n'
  done <<<"$routes"
  if [[ "${DEV_MODE:-false}" == "true" ]]; then
    frontend_handle="$(cat <<EOF
    handle {
        reverse_proxy 127.0.0.1:${DEV_FRONTEND_PORT}
    }
EOF
)"
  else
    frontend_handle="$(caddy_proxy_handle /share backend -)

$(frontend_own_policy_handles)
$(cat <<EOF
    # The build's own files. No index.html in the place of one that is gone: an
    # open page of the version before learns that it is out of date.
    handle /assets/* {
        root * ${FRONTEND_STATE_DIR}/current
        header Content-Security-Policy "${SPA_CONTENT_SECURITY_POLICY}"
        ${FRONTEND_ASSET_CACHE}
        ${FRONTEND_FILE_SERVER}
    }

    # Everything else is the app, or index.html in its place: the policy goes
    # on whatever this handle serves, with no matcher to judge it by the path
    # before the rewrite (SC-23).
    handle {
        root * ${FRONTEND_STATE_DIR}/current
        header Content-Security-Policy "${SPA_CONTENT_SECURITY_POLICY}"
        header Cache-Control no-cache
        try_files {path} /index.html
        ${FRONTEND_FILE_SERVER}
    }
EOF
)"
  fi
  # Browser-side hardening headers. HSTS only makes sense when the public URL
  # is https (Caddy here terminates plain HTTP behind whatever fronts it).
  # The chat's voice input and camera ask for the microphone and the camera,
  # for the app's own origin only (no frame of another origin gets them); the
  # browser offers them only on a secure context, so over plain HTTP the
  # buttons stay off (chat-media-input-2026-10-24.md).
  local security_headers
  security_headers='        X-Content-Type-Options nosniff
        Referrer-Policy strict-origin-when-cross-origin
        Permissions-Policy "camera=(self), microphone=(self), geolocation=()"'
  if [[ "$app_scheme" == "https" ]]; then
    security_headers+='
        Strict-Transport-Security "max-age=31536000; includeSubDomains"'
  fi
  write_caddyfile_contents <<EOF
${global_options}

http://:${APP_SERVICE_PORT}, http://:${CADDY_PROXY_PORT_APP} {
    # Caddy's encoder buffers streaming responses before it has enough data to
    # emit a compressed block. EventSource requests advertise
    # Accept: text/event-stream, so keep them out of the encode handler while
    # retaining compression for regular API and frontend responses.
    @not_sse not header Accept *text/event-stream*
    encode @not_sse gzip zstd

    # Applied to every response, including proxied ones (published pages and
    # Collabora carry their own CSP; these headers only add, never override
    # a frame-ancestors policy the backend already set).
    header {
${security_headers}
        defer
    }

    # X-Frame-Options SAMEORIGIN everywhere except the chat simulation's
    # frame: it is framed by simulation-host.html, a sandbox whose origin is
    # opaque, and the browser refuses a SAMEORIGIN page under such a parent
    # (simulation-frame-xfo-2026-10-25.md). That page holds nothing and takes
    # only what its parent hands it.
    @frame_guarded not path /simulation-frame.html
    header @frame_guarded {
        X-Frame-Options SAMEORIGIN
        defer
    }

    # The .tsx preview imports its React runtime from an opaque-origin
    # (sandboxed) frame, and module scripts are always fetched in CORS mode
    # (PA-176; vite.config.ts sends the same header in dev).
    header /libs/tsx-preview/* Access-Control-Allow-Origin *
    # Ruffle's wasm, read from the .swf preview's opaque-origin frame (SC-1;
    # vite.config.ts sends the same header in dev).
    header /libs/ruffle/* Access-Control-Allow-Origin *

    # ワーカー用の API (内部トークンだけが通る) は公開サイトからは届かない
    # (architecture-review-routers-2026-10-17.md)。
    handle /api/v1/worker* {
        respond 404
    }

${proxy_handles}

${frontend_handle}
}

http://:${AUTHENTIK_SERVICE_PORT}, http://:${CADDY_PROXY_PORT_AUTH} {
    reverse_proxy 127.0.0.1:${AUTHENTIK_HTTP_PORT} {
        header_up Host ${auth_hostport}
        header_up X-Forwarded-Proto ${auth_scheme}
        header_up X-Forwarded-Host ${auth_hostport}
        header_up X-Forwarded-For {client_ip}
    }
}
EOF
}
