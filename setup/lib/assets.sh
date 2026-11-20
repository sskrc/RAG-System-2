# shellcheck shell=bash
# The manifests of the bundles and files a node takes (scripts/assets-dist.py):
# every *.manifest.json at the root of the tree <dir>, one path per line. The
# host fetches them (it is where gh and GITHUB_TOKEN are: the container holds
# no token and reads no private repository), pushes them to the container's
# cache, and the container's installer unpacks the same files from the cache.
# Today: web-assets.manifest.json (the frontend's vendored runtimes),
# fm-audio-assets.manifest.json (the FM viewer's WASM and its sources) and
# ai-router-assets.manifest.json (AI-Router's Release: its crates and its types,
# which cargo and pnpm read from vendor/). A manifest added at the root is
# taken by every step. The vendored runtimes and the FM bundles are the
# frontend's alone; the crates are needed by the backend's build as well.
asset_manifests() {  # <tree directory>
  local manifest
  for manifest in "$1"/*.manifest.json; do
    [[ -f "$manifest" ]] || continue
    case "${manifest##*/}" in
      web-assets.manifest.json | fm-audio-assets.manifest.json)
        [[ "${INSTALL_FRONTEND:-true}" != "true" ]] && continue ;;
    esac
    printf '%s\n' "$manifest"
  done
  return 0
}
