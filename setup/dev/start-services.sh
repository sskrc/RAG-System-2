#!/usr/bin/env bash
# Run in the container by start_dev_services (setup/host/60-dev.sh): the dev units, enabled and restarted.
# The host pipes it from its own copy (bash -s), never from the mounted tree,
# which the container's uid 1000 can write (SD-93).
set -Eeuo pipefail

systemctl unmask rag-llama-embedding.service >/dev/null 2>&1 || true
systemctl daemon-reload
# shellcheck disable=SC2086 # ユニット名リストは意図的に単語分割する
systemctl enable ${RAG_DEV_UNITS} ${RAG_AI_UNITS_ENABLED:-} >/dev/null 2>&1 || true
if [[ -n "${RAG_AI_UNITS_DISABLED:-}" ]]; then
  # shellcheck disable=SC2086
  systemctl disable --now ${RAG_AI_UNITS_DISABLED} >/dev/null 2>&1 || true
fi
# shellcheck disable=SC2086
systemctl restart ${RAG_DEV_UNITS} ${RAG_AI_UNITS_ENABLED:-}
