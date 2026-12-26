# shellcheck shell=bash
# The installer's start: the settings the host wrote (/root/rag-dev.env), the
# phase to run, and how the configuration files are written.
#
# Phases:
#   bootstrap / workers / all  install (the host runs bootstrap, then workers)
#   dev                        a dev setup's builds and units, from the
#                              host's tree the host mounted after workers
#   config                     write the configuration again from the settings
#                              and restart what reads a file that changed
#                              (./async-setup.sh apply-config)
#   render --root DIR          write the configuration under DIR and nothing
#                              else: no container, no service touched
#                              (./async-setup.sh render, and the tests)
# (architecture-review-setup-render-2026-10-18.md)

  export DEBIAN_FRONTEND=noninteractive
  set -a
  # shellcheck source=/dev/null # written by the host's setup
  source "${RAG_SETTINGS_ENV:-/root/rag-dev.env}"
  set +a

INSTALL_PHASE="all"
RENDER_ROOT=""
if [[ $# -gt 0 ]]; then
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --phase)
        [[ $# -ge 2 ]] || die "--phase requires a value"
        INSTALL_PHASE="$2"
        shift 2
        ;;
      --phase=*)
        INSTALL_PHASE="${1#*=}"
        shift
        ;;
      --root)
        [[ $# -ge 2 ]] || die "--root requires a directory"
        RENDER_ROOT="$2"
        shift 2
        ;;
      -h|--help)
        cat <<'EOF'
Usage: rag-container-install.sh [--phase bootstrap|workers|all|dev|config]
       rag-container-install.sh --phase render --root DIR
EOF
        exit 0
        ;;
      *)
        die "Unknown argument: $1"
        ;;
    esac
  done
fi

case "$INSTALL_PHASE" in
  bootstrap|workers|all|config) [[ -z "$RENDER_ROOT" ]] || die "--root is for --phase render" ;;
  dev) [[ "${DEV_MODE:-false}" == "true" ]] || die "--phase dev is for a dev setup (./async-setup.sh --dev)" ;;
  render) [[ "$RENDER_ROOT" == /* ]] || die "--phase render needs --root <absolute directory>" ;;
  *) die "Unsupported install phase: $INSTALL_PHASE" ;;
esac

  : "${SSSD_WAIT_TIMEOUT_SECONDS:=900}"
  : "${CONTAINER_TIMEZONE:=UTC}"
  [[ "$SSSD_WAIT_TIMEOUT_SECONDS" =~ ^[0-9]+$ ]] || die "SSSD_WAIT_TIMEOUT_SECONDS must be numeric seconds: $SSSD_WAIT_TIMEOUT_SECONDS"

# Rendering: the files go under RENDER_ROOT, and what the container would
# answer (a user's uid, a Docker network, Caddy's modules) comes from
# rendered_* below, since there is no container.
rendering() {
  [[ "$INSTALL_PHASE" == render ]]
}

# Writes stdin to <path> (under RENDER_ROOT when rendering), whole: a temporary
# file beside it, then a rename. Its mode is set before anything is in it, and
# its owner when there is a container to own it. A file that is already so
# (the same bytes, mode and owner) is left as it is: a unit or a drop-in
# replaced by an equal one still has systemd ask for a daemon-reload.
# One that cannot be written whole (a full disk) stops the setup and leaves the
# file that was there: half a Caddyfile or half a table of rules never goes in.
emit_file() {  # <path> <mode> [owner] [group]
  local path="$1" mode="$2" owner="${3:-root}" group="${4:-root}" dest tmp
  dest="${RENDER_ROOT}${path}"
  mkdir -p "$(dirname "$dest")" || die "$path の置き場を作れません"
  tmp="$(mktemp "$dest.XXXXXX")" || die "$path の隣に一時ファイルを作れません"
  if ! { chmod "$mode" "$tmp" && { rendering || chown "$owner:$group" "$tmp"; } && cat >"$tmp"; }; then
    rm -f "$tmp"
    die "$path を書けません (空き容量を確かめてください)。前のファイルはそのままです"
  fi
  if [[ -f "$dest" && ! -L "$dest" ]] && cmp -s "$tmp" "$dest" &&
    [[ "$(stat -c '%a %u %g' "$tmp")" == "$(stat -c '%a %u %g' "$dest")" ]]; then
    rm -f "$tmp"
    return 0
  fi
  mv -f "$tmp" "$dest" || { rm -f "$tmp"; die "$path を置けません"; }
}

# Removes a file the configuration no longer has (under RENDER_ROOT when
# rendering, where it was never written).
drop_file() {  # <path>...
  local path
  for path in "$@"; do
    rm -f "${RENDER_ROOT}${path}"
  done
}

# What a rendered configuration says where the container would answer. The
# uids are stand-ins: the rendered files are read for their shape (the tests,
# a look before applying), never loaded.
rendered_uid() {  # <user>
  case "$1" in
    caddy) printf '9001' ;;
    *) printf '%s' "$(( 9100 + $(printf '%s' "$1" | cksum | cut -d' ' -f1) % 800 ))" ;;
  esac
}
RENDERED_IDENTITY_SUBNET=172.30.0.0/16
RENDERED_IDENTITY_GATEWAY=172.30.0.1
RENDERED_OFFICE_BRIDGE=rag-office
