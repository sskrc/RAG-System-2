# shellcheck shell=bash
# The installer's start: the settings the host wrote (/root/rag-dev.env) and
# the phase to run.

  export DEBIAN_FRONTEND=noninteractive
  set -a
  # shellcheck source=/dev/null # written by the host's setup
  source /root/rag-dev.env
  set +a

INSTALL_PHASE="all"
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
      -h|--help)
        cat <<'EOF'
Usage: rag-container-install.sh [--phase bootstrap|workers|all]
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
  bootstrap|workers|all) ;;
  *) die "Unsupported install phase: $INSTALL_PHASE" ;;
esac

  : "${SSSD_WAIT_TIMEOUT_SECONDS:=900}"
  : "${CONTAINER_TIMEZONE:=UTC}"
  [[ "$SSSD_WAIT_TIMEOUT_SECONDS" =~ ^[0-9]+$ ]] || die "SSSD_WAIT_TIMEOUT_SECONDS must be numeric seconds: $SSSD_WAIT_TIMEOUT_SECONDS"
