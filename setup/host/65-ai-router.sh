# shellcheck shell=bash
# AI-Router's first tokens, made once the container is installed. The router's
# own database is the container's; these go through its command line there
# (`ai_router`, the link the installer makes), not through the network.

# The admin's token, the one thing the summary shows once. It lives in this
# variable only: no file, no log (the container's installer does not make it).
FIRST_AI_ROUTER_ADMIN_TOKEN=""

ai_router_in_container() {
  lxc exec -T "$LXD_CONTAINER_NAME" -- ai_router "$@"
}

# Whether a live token of this name is in the router's database.
ai_router_token_live() {  # <name>
  ai_router_in_container token list 2>/dev/null |
    awk -v name="$1" 'NR > 1 && $2 == name && $3 == "live" { found = 1 } END { exit !found }'
}

# The token's name, made with the policy on stdin; the token alone on stdout.
ai_router_make_token() {  # <name>
  local token
  token="$(ai_router_in_container token create --name "$1" --policy - 2>/dev/null)" || return 1
  [[ "$token" == air_* ]] || return 1
  printf '%s' "$token"
}

# The tokens the setup made for the programs of this machine, each given again the
# policy this setup says (a field added to it since, `skip_confirmation`, is not
# left off the token of an earlier install). The token and its secret stay.
# Nothing when the node has no RAG-System or the token is not there yet (it is
# made with its policy by make_first_ai_router_tokens).
apply_ai_router_app_policy() {
  ai_router_installed || return 0
  [[ "${INSTALL_BACKEND:-true}" == "true" ]] || return 0
  local name
  for name in rag-system rag-index; do
    ai_router_token_live "$name" || continue
    "ai_router_$([[ "$name" == rag-system ]] && echo app || echo index)_policy" | ai_router_in_container token set-policy "$name" --policy - >/dev/null 2>&1 ||
      die "$name のトークンの方針を当て直せません (lxc exec $LXD_CONTAINER_NAME -- ai_router token set-policy $name --policy <file>。AI-Router が古いと、このコマンドがありません)"
  done
}

# The tokens a node starts with:
#  - admin: for the admin screen and CLI-less admin work (policy {"admin": true}
#    and nothing else). Made when no live one is there; shown once, by the
#    summary. Lost, it is made again by hand (docs/setup.md): the router keeps
#    only its hash.
#  - rag-index: the index workers of this machine (their own, that may use only what
#    the indexing calls), kept and applied as rag-system's is (AI_ROUTER_WORKER_TOKEN).
#  - rag-system: the RAG-System of this machine (a node with the backend). Kept
#    in AI_ROUTER_TOKENS_DIR (root's, 0600), from which the container's installer
#    fills AI_ROUTER_TOKEN of backend.env (ai_router_token_for_backend); one
#    that is live and has no file (the file was lost) is revoked and made again.
#    One that is live and has its file keeps its secret and is given the policy
#    of this setup again (`token set-policy`) on each run.
#    The backend started before the token was made, so a token made now is
#    applied: the configuration is written again and the backend restarts.
make_first_ai_router_tokens() {
  ai_router_installed || return 0
  if ! ai_router_token_live admin; then
    FIRST_AI_ROUTER_ADMIN_TOKEN="$(printf '%s' '{"admin": true}' | ai_router_make_token admin)" ||
      die "AI-Router の最初の管理トークンを作れません (lxc exec $LXD_CONTAINER_NAME -- ai_router token list で、データベースを開けるか確かめてください。形の違う router.db は消して作り直します: docs/ai-router.md)"
  fi
  ensure_ai_router_app_tokens
}

# The tokens of the programs of this machine (rag-system, rag-index): made when one
# is not there (or is live with no file, lost), given the policy this setup says,
# and applied to backend.env when one was made. Run by the setup and by apply-config.
ensure_ai_router_app_tokens() {
  ai_router_installed || return 0
  [[ "${INSTALL_BACKEND:-true}" == "true" ]] || return 0
  local made=false name
  for name in rag-system rag-index; do
    local file="$AI_ROUTER_TOKENS_DIR/$name" token policy
    policy="ai_router_$([[ "$name" == rag-system ]] && echo app || echo index)_policy"
    if ai_router_token_live "$name" && lxc exec -T "$LXD_CONTAINER_NAME" -- test -s "$file"; then
      continue
    fi
    if ai_router_token_live "$name"; then
      ai_router_in_container token revoke "$name" >/dev/null 2>&1 || die "$name のトークンを取り消せません"
    fi
    token="$("$policy" | ai_router_make_token "$name")" || die "$name のトークンを作れません"
    printf '%s\n' "$token" |
      lxc exec -T "$LXD_CONTAINER_NAME" -- sh -c 'umask 077 && install -d -m 0700 "$1" && cat >"$1/$2"' sh "$AI_ROUTER_TOKENS_DIR" "$name" ||
      die "$name のトークンをコンテナに置けません"
    made=true
  done
  apply_ai_router_app_policy
  [[ "$made" == "true" ]] || return 0
  # backend.env was written before these tokens existed: write it again, and the
  # backend (the one reader of the file) starts again with them. Only the files
  # that changed are acted on, so it is this one.
  lxc exec -T "$LXD_CONTAINER_NAME" -- bash /root/rag-container-install.sh --phase config ||
    die "AI-Router のトークンを backend.env に当てられません (./async-setup.sh apply-config で当て直せます)"
}
