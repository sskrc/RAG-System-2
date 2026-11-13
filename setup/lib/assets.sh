# shellcheck shell=bash
# The manifests of the bundles and files a node takes (scripts/assets-dist.py):
# every *.manifest.json at the root of the tree <dir>, one path per line. The
# host fetches them (it is where gh and GITHUB_TOKEN are: the container holds
# no token and reads no private repository), pushes them to the container's
# cache, and the container's installer unpacks the same files from the cache.
# Today: web-assets.manifest.json (the frontend's vendored runtimes) and the
# three of the other products' Releases, which cargo and pnpm read from
# vendor/: ai-router-assets.manifest.json (AI-Router's crates and its types),
# ai-chat-assets.manifest.json (the chat's crate and screen packages) and
# ui-kit-assets.manifest.json (the screen kit). A manifest added at the root is
# taken by every step. The vendored runtimes are the frontend's alone; the
# crates are needed by the backend's build as well.
asset_manifests() {  # <tree directory>
  local manifest
  for manifest in "$1"/*.manifest.json; do
    [[ -f "$manifest" ]] || continue
    [[ "${manifest##*/}" == web-assets.manifest.json && "${INSTALL_FRONTEND:-true}" != "true" ]] && continue
    printf '%s\n' "$manifest"
  done
  return 0
}
