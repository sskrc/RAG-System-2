# shellcheck shell=bash
# The app's own units on this node: the converter broker's socket, the
# backend and the index worker, and the Vite server of a dev setup. The
# installer starts them (start_app_units); a dev setup's host stops them before
# it mounts the tree again (stop_dev_units). RAG-System runs no AI service:
# AI-Router is another machine's.
app_units() {
  printf '%s\n' rag-convert.socket
  if [[ "${INSTALL_BACKEND:-true}" == "true" ]]; then
    printf '%s\n' rag-backend rag-index-worker
  fi
  if [[ "${DEV_MODE:-false}" == "true" && "${INSTALL_FRONTEND:-true}" == "true" ]]; then
    printf '%s\n' rag-frontend-dev
  fi
  return 0
}
