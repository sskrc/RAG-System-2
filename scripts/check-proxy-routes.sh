#!/usr/bin/env bash
# 本番の Caddy が中継する経路 (async-setup.sh の CADDY_PROXY_ROUTES) と、dev の Vite が
# 中継する経路 (apps/frontend-web/vite.config.ts の server.proxy) を突き合わせる。
#
#   scripts/check-proxy-routes.sh
#
# dev は Vite を通して動くので、Caddy の表にだけ抜けた経路は dev では動いて本番で
# だけ壊れる (PA-163: /api/google-drive が Caddy の静的配信に落ちて 405 になった)。
# 片方にしか無いのが正しい経路は、下の only_caddy / only_vite に理由付きで書く。
#
# 依存は bash / awk / grep / sed だけ (CI の registry ジョブで回す)。
set -uo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
setup_sh="$root/async-setup.sh"
vite_config="$root/apps/frontend-web/vite.config.ts"

# Caddy にだけあってよい経路: <パス> <理由>
only_caddy=(
  "/api/wopi Collabora の WOPI 呼び出しは host.docker.internal 経由で Caddy に直に来る (Vite を通らない)"
)
# Vite にだけあってよい経路: <パス> <理由>
only_vite=()

for f in "$setup_sh" "$vite_config"; do
  [[ -f "$f" ]] || { printf 'not found: %s\n' "$f" >&2; exit 2; }
done

caddy_routes="$(sed -n '/^CADDY_PROXY_ROUTES=(/,/^)/p' "$setup_sh" |
  sed -n 's/^[[:space:]]*"\(\/[^ "]*\) .*/\1/p' | sort -u)"
# server.proxy のキー: `'/api/fs': {` / `'^/browser/dist/cool\\.html': {`
vite_routes="$(sed -n '/^    server: {/,/^    }/p' "$vite_config" |
  sed -n "s/^[[:space:]]*'\\([^']*\\)':[[:space:]]*{.*/\\1/p" |
  sed -e 's/^\^//' -e 's/\\\\\././g' | sort -u)"

if [[ -z "$caddy_routes" ]]; then
  printf 'CADDY_PROXY_ROUTES を async-setup.sh から読めませんでした\n' >&2
  exit 2
fi
if [[ -z "$vite_routes" ]]; then
  printf 'server.proxy のキーを vite.config.ts から読めませんでした\n' >&2
  exit 2
fi

allowed() {
  local path="$1" entry
  shift
  for entry in "$@"; do
    [[ "${entry%% *}" == "$path" ]] && return 0
  done
  return 1
}

rc=0
printf '== 中継の経路 (Caddy の CADDY_PROXY_ROUTES <-> Vite の server.proxy)\n'
printf '   Caddy %s 経路 / Vite %s 経路\n' "$(wc -l <<<"$caddy_routes")" "$(wc -l <<<"$vite_routes")"
while IFS= read -r path; do
  grep -qxF -- "$path" <<<"$vite_routes" && continue
  if ((${#only_caddy[@]})) && allowed "$path" "${only_caddy[@]}"; then continue; fi
  rc=1
  printf 'NG Caddy にだけある: %s (dev の Vite の server.proxy に足すか、only_caddy に理由を書く)\n' "$path"
done <<<"$caddy_routes"
while IFS= read -r path; do
  grep -qxF -- "$path" <<<"$caddy_routes" && continue
  if ((${#only_vite[@]})) && allowed "$path" "${only_vite[@]}"; then continue; fi
  rc=1
  printf 'NG Vite にだけある: %s (async-setup.sh の CADDY_PROXY_ROUTES に足す。本番ではこの経路が静的配信に落ちる)\n' "$path"
done <<<"$vite_routes"
for entry in "${only_caddy[@]}" "${only_vite[@]}"; do
  path="${entry%% *}"
  if grep -qxF -- "$path" <<<"$caddy_routes" && grep -qxF -- "$path" <<<"$vite_routes"; then
    rc=1
    printf 'NG 両方にあるのに例外に書いてある (例外から消す): %s\n' "$path"
  fi
done
if ((rc == 0)); then
  printf 'OK Caddy と Vite の中継の経路は一致する (Caddy だけ: %s)\n' \
    "$(printf '%s\n' "${only_caddy[@]}" | cut -d' ' -f1 | tr '\n' ' ' | sed 's/ $//')"
fi
exit "$rc"
