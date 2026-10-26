# shellcheck shell=bash
# The support services in Docker (compose: Qdrant, Collabora, Authentik,
# SearXNG, Valkey), run_code's image, and Authentik's configuration.

# coolwsd に渡す --o: の引数 (compose の extra_params)。
# net.post_allow は、WOPI を通らずに文書を受ける REST (convert-to・get-thumbnail・extract-*)
# を、送信元のアドレスで絞る唯一の設定である。イメージの既定は 192.168/16・172.16/12・
# 10/8 とループバックで、Caddy と docker を通った要求は docker のゲートウェイ (172.x)
# から来るので、外の誰でも通ってしまう。アプリはこの REST を呼ばない (WebSocket と
# insertfile・download・clipboard は post_allow の対象でない) ので、ループバックだけにする。
# Caddy の許可表 (CADDY_COLLABORA_ALLOWED) は 1 枚目で、これは coolwsd の側の 2 枚目 (SE-52)。
# 上書きは添字ごとなので、既定の件数 (26.04 では 5 件) を超えて 8 件まで書く。版が上がって
# 既定が増えても、8 件までは閉じたままになる。COLLABORA_IMAGE を上げたら coolwsd.xml の
# net.post_allow の host の数を確かめる。
# 添字なしの host (XML の先頭の 1 件) は host[0] と別の鍵で、既定の 192.168.0.0/16 がこれに
# 入っている。添字つきだけを書くと先頭の 1 件が残り、docker のブリッジが 192.168.x になる配備
# (172.x を使い切った後の既定) では REST が通った。添字なしの鍵も書く (SE-53)。
#
# net.lok_allow は、文書の中身 (リンク画像・外部セル参照・WEBSERVICE) がエンジンに出させる
# 取得の宛先で、既定はプライベート範囲 3 つとループバックと localhost である。コンテナから見ると
# docker のゲートウェイ・LXD コンテナのほかのアドレス・LAN で、署名済み利用者の文書がそこへ GET を
# 出させられた (SE-53)。取得先は WOPI ホスト (storage.wopi。暗黙に許可へ加わる) だけでよいので、
# 全部を何にも一致しない正規表現にする (a の前に行頭は無い)。post_allow の host も暗黙に加わる
# (allow="true") ので、net.post_allow[@allow]=false で外す。REST の送信元の絞りはこの属性と別なので
# 変わらない。上書きの仕方は net.post_allow と同じ (添字なし + 0〜7)。実効値は、起動ログの
# "Adding trusted LOK_ALLOW host" の行で読める。
collabora_extra_params() {
  local params="--o:ssl.enable=false --o:ssl.termination=true" i
  params+=" --o:net.post_allow[@allow]=false"
  params+=" --o:net.post_allow.host=127.0.0.1/32"
  params+=" --o:net.lok_allow.host=a^"
  for i in 0 1 2 3 4 5 6 7; do
    if ((i == 1)); then
      params+=" --o:net.post_allow.host[${i}]=::1/128"
    else
      params+=" --o:net.post_allow.host[${i}]=127.0.0.1/32"
    fi
    params+=" --o:net.lok_allow.host[${i}]=a^"
  done
  printf '%s\n' "$params"
}

# The compose file holds secrets (the Authentik and PostgreSQL passwords), so
# it is root's alone and outside the tree: a dev setup mounts the host's
# repository over /opt/rag-system, which hid it, and the copy in the tree went
# with every unpacking (architecture-review-setup-render-2026-10-18.md).
SUPPORT_COMPOSE=/etc/rag-system/support-services/docker-compose.yml

write_support_compose() {
  log "Writing support-services Docker Compose"
  local qdrant_volume searxng_core_volume searxng_valkey_volume
  local authentik_db_volume authentik_data_volume authentik_certs_volume authentik_templates_volume
  local searxng_config_dir searxng_settings_path
  qdrant_volume="$RAG_CONTAINER_DATA_DIR/qdrant:/qdrant/storage"
  searxng_core_volume="$RAG_CONTAINER_DATA_DIR/search/searxng/core-data:/var/cache/searxng"
  searxng_valkey_volume="$RAG_CONTAINER_DATA_DIR/search/searxng/valkey-data:/data"
  authentik_db_volume="$RAG_CONTAINER_DATA_DIR/identity/postgresql:/var/lib/postgresql/data"
  authentik_data_volume="$RAG_CONTAINER_DATA_DIR/identity/data:/data"
  authentik_certs_volume="$RAG_CONTAINER_DATA_DIR/identity/certs:/certs"
  authentik_templates_volume="$RAG_CONTAINER_DATA_DIR/identity/templates:/templates"
  # The generated SearXNG settings carry secret_key, so they live outside the
  # source tree (a dev setup bind-mounts the repository over /opt/rag-system,
  # and a generated copy once ended up committed) and are readable by root
  # only; SearXNG's entrypoint chowns its config directory to its own user
  # (PA-179).
  searxng_config_dir="/etc/rag-system/searxng"
  local wopi_origin wopi_extra_host="" wopi_target wopi_host wopi_address
  wopi_origin="$(url_scheme "$FS_WOPI_CALLBACK_URL")://$(url_hostport "$FS_WOPI_CALLBACK_URL")"
  # A WOPI host that is another machine, named: its name is given to Collabora
  # as the address the guard lets through (wopi_host_address), as Docker's
  # resolver cannot ask from a network that is filtered (SE-53).
  wopi_target="$(wopi_callback_target)" || die "FS_WOPI_CALLBACK_URL が読めません: $FS_WOPI_CALLBACK_URL"
  read -r wopi_host _ <<<"$wopi_target"
  wopi_address="$(wopi_host_address "$wopi_host")"
  if [[ "$wopi_host" =~ ^[A-Za-z0-9.-]+$ && ! "$wopi_host" =~ ^[0-9.]+$ && "$wopi_address" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    wopi_extra_host="      - \"${wopi_host}:${wopi_address}\""$'\n'
  fi
  searxng_settings_path="$searxng_config_dir/settings.yml"
  # Both files hold secrets (secret_key; the Authentik and PostgreSQL passwords),
  # so each is created 0600 before it is written.
  emit_file "$searxng_settings_path" 0600 <<EOF
use_default_settings: true

search:
  formats:
    - html
    - json

doi_resolvers:
  oadoi.org: 'https://oadoi.org/'
  doi.org: 'https://doi.org/'
  sci-hub.se: 'https://sci-hub.se/'
  sci-hub.st: 'https://sci-hub.st/'
  sci-hub.ru: 'https://sci-hub.ru/'

default_doi_resolver: "oadoi.org"

server:
  port: ${SEARXNG_PORT}
  bind_address: "0.0.0.0"
  base_url: "${SEARXNG_BASE_URL}"
  limiter: false
  public_instance: false
  secret_key: "${SEARXNG_SECRET}"

valkey:
  url: "valkey://valkey:6379/0"
EOF
  # Authentik's network is made here rather than by compose, so that its
  # gateway is known: Caddy (on this host) reaches Authentik through
  # 127.0.0.1:9000 and docker-proxy, i.e. from that address, the one Authentik
  # takes X-Forwarded-For from. Its default trusted every private range, the
  # compose networks among them (security-review-2026-10-07.md SC-80).
  local identity_gateway
  if rendering; then
    identity_gateway="$RENDERED_IDENTITY_GATEWAY"
  else
    docker network inspect ragstack_identity >/dev/null 2>&1 \
      || docker network create --label rag-system.network=identity ragstack_identity >/dev/null
    identity_gateway="$(docker network inspect ragstack_identity --format '{{(index .IPAM.Config 0).Gateway}}')"
    # Collabora's network is made here too, for its bridge: the rules that let
    # it out to the app's port only (guard_office_table, SE-53) name it. A
    # network that compose made before keeps the bridge it has (office_network_bridge).
    docker network inspect ragstack_office >/dev/null 2>&1 \
      || docker network create --label rag-system.network=office -o com.docker.network.bridge.name=rag-office ragstack_office >/dev/null
  fi
  [[ "$identity_gateway" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] \
    || die "ragstack_identity のゲートウェイが分かりません: ${identity_gateway:-なし}"
  emit_file "$SUPPORT_COMPOSE" 0600 <<EOF
# Each service is on the networks of what it talks to and no others: one that
# a crafted file took over (Collabora parses documents) reached Valkey and
# SearXNG, which ask for no key, and Authentik's own port, which trusted
# whatever source it was told (security-review-2026-10-07.md SC-80).
services:
  qdrant:
    image: ${QDRANT_IMAGE}
    restart: unless-stopped
    networks:
      - qdrant
    ports:
      - "127.0.0.1:${QDRANT_PORT}:6333"
    environment:
      # Every client (backend, index worker) sends it; without it anything on
      # the compose network (e.g. Collabora fetching a WOPISrc) could read and
      # write the vectors (PA-297).
      QDRANT__SERVICE__API_KEY: ${QDRANT_API_KEY}
    volumes:
      - "${qdrant_volume}"

  core:
    container_name: searxng-core
    image: docker.io/searxng/searxng:${SEARXNG_VERSION}
    restart: unless-stopped
    networks:
      - search
    ports:
      - "127.0.0.1:${SEARXNG_PORT}:${SEARXNG_PORT}"
    volumes:
      - "${searxng_config_dir}:/etc/searxng"
      - "${searxng_core_volume}"

  valkey:
    container_name: searxng-valkey
    image: ${VALKEY_IMAGE}
    command: valkey-server --save 30 1 --loglevel warning
    restart: unless-stopped
    # No key: on its network there is SearXNG only, which would hold it.
    networks:
      - search
    volumes:
      - "${searxng_valkey_volume}"

  collabora:
    image: ${COLLABORA_IMAGE}
    restart: unless-stopped
    # Alone: it reaches the app through Caddy on this host (host-gateway).
    networks:
      - office
    ports:
      - "127.0.0.1:${COLLABORA_PORT}:9980"
    extra_hosts:
      # Lets Collabora reach the app entry point (Caddy) for WOPI callbacks.
      - "host.docker.internal:host-gateway"
${wopi_extra_host}    environment:
      # The only WOPI host is our own backend, reached at FS_WOPI_CALLBACK_URL
      # (the backend rewrites every WOPISrc to it). Collabora is published
      # through Caddy, so anyone can open /cool/<WOPISrc>/ws: without this list
      # it fetched CheckFileInfo / GetFile from whatever host the WOPISrc named
      # (SSRF into the compose network). The old domain '.*' is ignored by
      # current coolwsd, which then trusted the first host to connect (PA-156).
      aliasgroup1: "${wopi_origin}"
      # ssl の 2 項目と、REST の送信元をループバックに閉じる net.post_allow (SE-52)。
      extra_params: "$(collabora_extra_params)"
      dictionaries: "en_US ja"

  authentik-postgresql:
    image: ${AUTHENTIK_POSTGRES_IMAGE}
    restart: unless-stopped
    environment:
      POSTGRES_DB: authentik
      POSTGRES_USER: authentik
      POSTGRES_PASSWORD: ${AUTHENTIK_PG_PASS}
    networks:
      - identity
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -d \$\${POSTGRES_DB} -U \$\${POSTGRES_USER}"]
      interval: 30s
      timeout: 5s
      retries: 5
      start_period: 20s
    volumes:
      - "${authentik_db_volume}"

  authentik-server:
    image: ${AUTHENTIK_IMAGE}
    command: server
    restart: unless-stopped
    depends_on:
      authentik-postgresql:
        condition: service_healthy
    ports:
      - "127.0.0.1:${AUTHENTIK_HTTP_PORT}:9000"
      - "127.0.0.1:${AUTHENTIK_HTTPS_PORT}:9443"
    environment:
      AUTHENTIK_LISTEN__TRUSTED_PROXY_CIDRS: "${identity_gateway}/32"
      AUTHENTIK_POSTGRESQL__HOST: authentik-postgresql
      AUTHENTIK_POSTGRESQL__NAME: authentik
      AUTHENTIK_POSTGRESQL__USER: authentik
      AUTHENTIK_POSTGRESQL__PASSWORD: ${AUTHENTIK_PG_PASS}
      AUTHENTIK_SECRET_KEY: ${AUTHENTIK_SECRET_KEY}
      AUTHENTIK_BOOTSTRAP_USERNAME: ${AUTHENTIK_BOOTSTRAP_USERNAME}
      AUTHENTIK_BOOTSTRAP_EMAIL: ${AUTHENTIK_BOOTSTRAP_EMAIL}
      AUTHENTIK_BOOTSTRAP_PASSWORD: ${AUTHENTIK_BOOTSTRAP_PASSWORD}
    shm_size: 512mb
    volumes:
      - "${authentik_data_volume}"
      - "${authentik_templates_volume}"
    networks:
      - identity
      # The LDAP outpost reaches it at authentik-server:9000 from its network.
      - ldap

  authentik-worker:
    image: ${AUTHENTIK_IMAGE}
    command: worker
    user: root
    restart: unless-stopped
    depends_on:
      authentik-postgresql:
        condition: service_healthy
    environment:
      AUTHENTIK_POSTGRESQL__HOST: authentik-postgresql
      AUTHENTIK_POSTGRESQL__NAME: authentik
      AUTHENTIK_POSTGRESQL__USER: authentik
      AUTHENTIK_POSTGRESQL__PASSWORD: ${AUTHENTIK_PG_PASS}
      AUTHENTIK_SECRET_KEY: ${AUTHENTIK_SECRET_KEY}
      AUTHENTIK_BOOTSTRAP_USERNAME: ${AUTHENTIK_BOOTSTRAP_USERNAME}
      AUTHENTIK_BOOTSTRAP_EMAIL: ${AUTHENTIK_BOOTSTRAP_EMAIL}
      AUTHENTIK_BOOTSTRAP_PASSWORD: ${AUTHENTIK_BOOTSTRAP_PASSWORD}
    shm_size: 512mb
    networks:
      - identity
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - "${authentik_data_volume}"
      - "${authentik_certs_volume}"
      - "${authentik_templates_volume}"

networks:
  qdrant: {}
  search: {}
  office:
    external: true
    name: ragstack_office
  identity:
    external: true
    name: ragstack_identity
  # The LDAP outpost's network: Authentik's controller makes the outpost on it
  # (docker_network in configure_authentik.py) and publishes 389 / 636 for
  # SSSD and the backend. A port published with no address went to every
  # address of the container, past Caddy and its record of who asked, and
  # the controller has no setting for one; a network sets it for what it
  # publishes (security-review-2026-10-07.md SC-73).
  ldap:
    driver_opts:
      com.docker.network.bridge.host_binding_ipv4: "127.0.0.1"
EOF
}

# SearXNG's cache. Not a setting: it only follows SearXNG.
VALKEY_IMAGE=docker.io/valkey/valkey:9.1.2-alpine@sha256:48332870af354a799964c0012ae1194a0bf2bf894eb508f945810596dc2d8d11

# The compose file's images are pinned by digest (security-review-2026-10-06.md
# SR-80): a tag such as latest is pulled again on every setup, and whatever it
# points to then runs. The defaults carry digests; a value from the config
# without one is pulled by its tag, which the setup points out. Moving to a
# newer image: docs/setup.md (固定した版とハッシュの更新).
warn_unpinned_images() {
  local name value
  for name in QDRANT_IMAGE COLLABORA_IMAGE AUTHENTIK_IMAGE AUTHENTIK_POSTGRES_IMAGE SEARXNG_VERSION; do
    value="${!name:-}"
    [[ "$value" == *@sha256:* ]] && continue
    log "WARNING: $name=$value はダイジェスト (@sha256:...) で固定していないので、タグの指す中身をそのまま pull します (docs/setup.md「固定した版とハッシュの更新」)"
  done
}

# The number of <host> entries in the image's net.post_allow, from the
# coolwsd.xml inside it (nothing when it cannot be read).
collabora_default_post_allow_count() {
  docker run --rm --entrypoint cat "$COLLABORA_IMAGE" /etc/coolwsd/coolwsd.xml 2>/dev/null | python3 -c '
import re, sys
xml = sys.stdin.read()
block = re.search(r"<post_allow\b.*?</post_allow>", xml, re.S)
if block:
    print(len(re.findall(r"<host\b", block.group(0))))
' 2>/dev/null || true
}

# collabora_extra_params overrides net.post_allow by index, 0 to 7: an image
# whose default has more hosts leaves the ninth on, and with it the REST the
# list was written to close (security-review-2026-10-12.md SE-52, SE-53). The
# count is read from the image; one that cannot be read only warns, as the
# image may not be there to run (open-research-priority-fixes-2026-10-26.md).
check_collabora_post_allow_count() {
  local count
  count="$(collabora_default_post_allow_count)"
  if [[ ! "$count" =~ ^[0-9]+$ ]]; then
    log "WARNING: ${COLLABORA_IMAGE} の net.post_allow の host の数が読めません。8 件を超えていないか、手で確かめてください"
    return 0
  fi
  ((count <= 8)) ||
    die "${COLLABORA_IMAGE} の net.post_allow の既定が ${count} 件あります。collabora_extra_params は 8 件 (0〜7) までしか上書きせず、9 件目からは REST が開いたままになります。上書きの添字を増やしてから進めてください"
}

start_support_services() {
  log "Starting Qdrant, SearXNG, Collabora, and Authentik"
  warn_unpinned_images
  docker compose -p ragstack -f "$SUPPORT_COMPOSE" pull
  check_collabora_post_allow_count
  docker compose -p ragstack -f "$SUPPORT_COMPOSE" up -d
}

# AI チャットの run_code が使い捨てで起動する像 (chat-code-execution-2026-09-24.md)。
# 常駐しないので compose には載せず、ローカルに像があることだけを保証する。
# INSTALL_CODE_SANDBOX=false のときは作らない (600MB 級のダウンロードなので)。使うか
# どうか (FS_CODE_SANDBOX_ENABLED) は設定画面のスイッチで、像が無ければ画面が言う。
# 前は FS_CODE_SANDBOX_ENABLED が true のときだけ像を作り、画面で on にしても
# 動かなかった (architecture-review-install-switches-2026-10-17.md)。
ensure_code_sandbox_image() {
  [[ "${INSTALL_CODE_SANDBOX:-false}" == "true" ]] || return 0
  local image="${FS_CODE_SANDBOX_IMAGE:-rag-code-sandbox:1}" source built
  # The image carries the hash of what it was built from, and is built again
  # when that changes: present under its tag, an image from an older
  # Dockerfile (one that installed without hashes, SC-72) stayed for good.
  source="$(cat /opt/rag-system/deploy/code-sandbox/Dockerfile /opt/rag-system/deploy/code-sandbox/requirements.txt | sha256sum | awk '{print $1}')"
  built="$(docker image inspect -f '{{index .Config.Labels "rag-system.source"}}' "$image" 2>/dev/null || true)"
  if [[ "$built" == "$source" ]]; then
    log "Code sandbox image already present: $image"
    return 0
  fi
  log "Building code sandbox image: $image"
  docker build --label "rag-system.source=$source" -t "$image" /opt/rag-system/deploy/code-sandbox
}

configure_authentik() {
  log "Configuring Authentik OIDC, LDAP provider, groups, role, and outpost"
  local token_lines token_key token_identifier
  token_lines="$(authentik_setup_token)" || die "Authentik に、このセットアップの API トークンを作れませんでした (AUTHENTIK_WAIT_TIMEOUT_SECONDS=${AUTHENTIK_WAIT_TIMEOUT_SECONDS})"
  token_key="$(sed -n 's/^RAG_SETUP_TOKEN_KEY=//p' <<<"$token_lines")"
  token_identifier="$(sed -n 's/^RAG_SETUP_TOKEN_IDENTIFIER=//p' <<<"$token_lines")"
  AUTHENTIK_SETUP_TOKEN="$token_key" AUTHENTIK_SETUP_TOKEN_IDENTIFIER="$token_identifier" \
    python3 /opt/rag-system/scripts/setup/configure_authentik.py
  verify_authentik_outpost_image
}

# An API token for this setup's run of configure_authentik.py only: 30
# minutes, and the script deletes it when it is done. Authentik made the old
# one (authentik-bootstrap-token) from AUTHENTIK_BOOTSTRAP_TOKEN in its
# environment, as akadmin's, with no expiry, again on each start; anyone
# holding a copy of the setup's secrets kept the whole admin API, whatever
# akadmin's password became (security-review-2026-10-07.md SC-76). Made with
# `ak shell` in the worker, for the bootstrap user (or a superuser), once
# Authentik has made it. Prints the identifier and the key.
authentik_setup_token() {
  local worker code output attempt attempts
  code='
import os, secrets
from datetime import timedelta
from django.utils.timezone import now
from authentik.core.models import Token, TokenIntents, User
users = User.objects.filter(is_active=True)
user = users.filter(username=os.environ["RAG_SETUP_ADMIN"]).first() or users.filter(ak_groups__is_superuser=True).first()
if user is None:
    raise SystemExit("no admin yet")
token = Token.objects.create(
    identifier="rag-setup-" + secrets.token_hex(8),
    intent=TokenIntents.INTENT_API,
    user=user,
    expiring=True,
    expires=now() + timedelta(minutes=30),
    description="RAG System setup (one run)",
)
print("RAG_SETUP_TOKEN_IDENTIFIER=" + token.identifier)
print("RAG_SETUP_TOKEN_KEY=" + token.key)
'
  attempts=$(( (AUTHENTIK_WAIT_TIMEOUT_SECONDS + 4) / 5 ))
  (( attempts >= 1 )) || attempts=1
  for attempt in $(seq 1 "$attempts"); do
    worker="$(docker ps -q --filter label=com.docker.compose.project=ragstack --filter label=com.docker.compose.service=authentik-worker | head -1)"
    if [[ -n "$worker" ]] \
      && output="$(docker exec -e RAG_SETUP_ADMIN="${AUTHENTIK_BOOTSTRAP_USERNAME:-akadmin}" "$worker" ak shell -c "$code" 2>/dev/null)" \
      && [[ "$output" == *RAG_SETUP_TOKEN_KEY=* ]]; then
      grep '^RAG_SETUP_TOKEN_' <<<"$output"
      return 0
    fi
    (( attempt < attempts )) && sleep 5
  done
  return 1
}

# The LDAP outpost's image is the one the compose file cannot pin: Authentik's
# worker pulls it by the tag AUTHENTIK_OUTPOST_IMAGE (the controller makes the
# container anew when the value is not the running image's tag, so a value
# with a digest would make it anew again and again; security-review-2026-10-06.md
# SR-80). The image that runs is checked here instead, once the outpost exists,
# against AUTHENTIK_OUTPOST_IMAGE_DIGEST. A tag moved to another image, or a
# way to the registry that gave one, is the case: the outpost answers every bind
# of the WebDAV and SMB logins and the user and group lookups of SSSD
# (security-review-fixes-2026-10-10.md SD-94). It warns and goes on: the setup has
# nothing it could do with the container once it has run.
#
# 0: every outpost container runs the digest, 1: one runs another, 2: none yet.
# The digest is what the image was pulled as (RepoDigests) or the image's own
# id (the id is the digest where Docker keeps images in containerd).
authentik_outpost_image_state() {
  local expected="$1" container image_id repo_digests found=0 matched
  for container in $(docker ps -aq --filter label=io.goauthentik.outpost-uuid); do
    found=1
    image_id="$(docker inspect -f '{{.Image}}' "$container" 2>/dev/null || true)"
    repo_digests="$(docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$image_id" 2>/dev/null || true)"
    matched=0
    if [[ "$image_id" == "$expected" ]] || grep -qE -- "@${expected}\$" <<<"$repo_digests"; then
      matched=1
    fi
    (( matched )) || return 1
  done
  (( found )) || return 2
  return 0
}

verify_authentik_outpost_image() {
  local expected="${AUTHENTIK_OUTPOST_IMAGE_DIGEST:-}" waited=0 limit="${OUTPOST_IMAGE_CHECK_SECONDS:-180}" state container actual
  if [[ -z "$expected" ]]; then
    log "WARNING: AUTHENTIK_OUTPOST_IMAGE_DIGEST が空なので、LDAP のアウトポストの像 (${AUTHENTIK_OUTPOST_IMAGE}) のダイジェストは照合しません (docs/setup.md「固定した版とハッシュの更新」)"
    return 0
  fi
  if ! [[ "$expected" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    log "WARNING: AUTHENTIK_OUTPOST_IMAGE_DIGEST=$expected は sha256:<64 桁の 16 進> の形ではないので、アウトポストの像は照合しません"
    return 0
  fi
  # Authentik's worker makes the container some time after the outpost is
  # saved (it pulls the image first), and an older container may still be
  # there until then: wait for one that matches, and say what ran if none does.
  while :; do
    state=0
    authentik_outpost_image_state "$expected" || state=$?
    if (( state == 0 )); then
      log "LDAP outpost image matches the pinned digest ($expected)"
      return 0
    fi
    (( waited >= limit )) && break
    sleep 5
    waited=$(( waited + 5 ))
  done
  if (( state == 2 )); then
    log "WARNING: LDAP のアウトポストのコンテナが ${limit} 秒たっても見つからないので、像のダイジェストを照合できませんでした (Authentik の worker のログを見てください)"
    return 0
  fi
  actual=""
  for container in $(docker ps -aq --filter label=io.goauthentik.outpost-uuid); do
    actual+=" $(docker inspect -f '{{.Config.Image}} {{.Image}}' "$container" 2>/dev/null || true)"
  done
  log "WARNING: 動いている LDAP のアウトポストの像が固定したダイジェストと違います。固定: $expected、動いている像:${actual:- (取得できません)}。配布元か取得の経路で像が差し替わった可能性があります。意図して上げたなら AUTHENTIK_OUTPOST_IMAGE_DIGEST を取り直してください (docs/setup.md「固定した版とハッシュの更新」)"
  return 0
}
