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
# あわせて、Collabora (coolwsd) へ通す入口の許可表 (CADDY_COLLABORA_ALLOWED) と、
# そこから外す表 (CADDY_COLLABORA_DENIED) も検査する (SE-51・SE-52)。表の正規表現は
# Caddy では RE2、ここでは grep -E で当てる (書ける範囲を { } の無い共通部分に絞ってある)。
# 実際の Caddy でどう振り分けるかは cargo の a_real_caddy_passes_what_the_collabora_client_asks_for_and_nothing_else が見る。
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
# The setup is async-setup.sh and the files of setup/: read as one text.
setup_all="$(mktemp)"
trap 'rm -f "$setup_all"' EXIT
cat "$setup_sh" "$root"/setup/lib/*.sh "$root"/setup/host/*.sh "$root"/setup/container/*.sh \
  "$root"/setup/dev/*.sh "$root"/setup/bundle-container.sh >"$setup_all"
setup_sh="$setup_all"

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
# ---- Collabora の許可表
# 表の行 "<メソッド> <正規表現>" と、外す正規表現を読む。
allowed_rows="$(sed -n '/^CADDY_COLLABORA_ALLOWED=(/,/^)/p' "$setup_sh" | sed -n "s/^[[:space:]]*'\(.*\)'[[:space:]]*\$/\1/p")"
denied_rows="$(sed -n '/^CADDY_COLLABORA_DENIED=(/,/^)/p' "$setup_sh" | sed -n "s/^[[:space:]]*'\(.*\)'[[:space:]]*\$/\1/p")"
collabora_paths="$(sed -n '/^CADDY_PROXY_ROUTES=(/,/^)/p' "$setup_sh" | sed -n 's/^[[:space:]]*"\(\/[^ "]*\) collabora .*/\1/p')"

printf '== Collabora の許可表 (CADDY_COLLABORA_ALLOWED / CADDY_COLLABORA_DENIED)\n'
if [[ -z "$allowed_rows" || -z "$denied_rows" || -z "$collabora_paths" ]]; then
  printf 'NG 許可表・外す表・Collabora の経路のどれかを async-setup.sh から読めませんでした\n' >&2
  exit 2
fi
printf '   許可 %s 行 / 外す %s 行 / Collabora の経路 %s\n' \
  "$(wc -l <<<"$allowed_rows")" "$(wc -l <<<"$denied_rows")" "$(tr '\n' ' ' <<<"$collabora_paths" | sed 's/ $//')"

# 1 行ずつ: メソッドが GET/HEAD/POST、正規表現が ^ と $ で閉じている、{ } が無い、
# どれかの Collabora の経路の下 (write_caddyfile が出すのはその経路の handle の中だけ)。
while IFS= read -r row; do
  methods="${row%% *}"
  regex="${row#* }"
  if [[ ! "$methods" =~ ^(GET|HEAD|POST)(,(GET|HEAD|POST))*$ ]]; then
    rc=1
    printf 'NG 許可表のメソッドが読めない: %s\n' "$row"
  fi
  if [[ "$regex" != ^* || "$regex" != *'$' ]]; then
    rc=1
    printf 'NG 許可表の正規表現が ^ と $ で閉じていない: %s\n' "$row"
  fi
  if [[ "$regex" == *'{'* || "$regex" == *'}'* ]]; then
    rc=1
    printf 'NG 許可表の正規表現に { } がある (Caddy が置換の印と読む): %s\n' "$row"
  fi
  under=0
  while IFS= read -r base; do
    [[ "$regex" == "^$base/"* || "$regex" == "^$base\$" ]] && under=1
  done <<<"$collabora_paths"
  if ((under == 0)); then
    rc=1
    printf 'NG 許可表の行がどの Collabora の経路の下にも無い (handle に出ない): %s\n' "$row"
  fi
done <<<"$allowed_rows"

# 通るか: 許可のどれかに当たり、外す表のどれにも当たらない。
passes() {
  local path="$1" row
  while IFS= read -r row; do
    grep -Eq -- "${row#* }" <<<"$path" || continue
    local d_hit=0 deny
    while IFS= read -r deny; do
      grep -Eq -- "$deny" <<<"$path" && d_hit=1
    done <<<"$denied_rows"
    ((d_hit == 0)) && return 0
  done <<<"$allowed_rows"
  return 1
}

# アプリが使う入口 (dev の coolwsd でクライアントが送ったもの。復号した後のパス)。
must_pass=(
  /cool/ws
  /cool/clipboard
  /cool/http://host.docker.internal:28080/api/wopi/files/9b4ec08b-f764-46e4-b69c-16f8d6a3046f/insertfile
  /cool/http://host.docker.internal:28080/api/wopi/files/9b4ec08b-f764-46e4-b69c-16f8d6a3046f/download/T65Q5lmKyF3sgxDS1H4fMnbxOb4ASO3FQWGGHvUhLE8eBWzjKc23Ar61d4RoppoL
  /hosting/discovery
  /browser/825c9caa93/bundle.js
  /browser/825c9caa93/images/dark/lc_shareas.svg
  /browser/825c9caa93/l10n/uno/ja.json
)
# 通してはいけないもの: coolwsd が持つ REST・管理の入口 (版が変わっても増える側にあるので、
# ここに無い名前は表が通さないことで守る) と、Caddy の整理と coolwsd の読みがずれる綴り。
must_not_pass=(
  /cool/convert-to /cool/convert-to/pdf /cool/get-thumbnail /cool/get-thumbnail/png
  /cool/extract-link-targets /cool/extract-document-structure /cool/transform-document-structure
  /cool/render-search-result /cool/adminws /cool/getMetrics /cool/status /cool/relateddocument /cool/signature
  /hosting /hosting/ /hosting/capabilities /cool /cool/ /browser /browser/
  /browser/dist/admin/admin.html /browser/dist/bundle.js
  /browser/825c9caa93/admin/admin.html /browser/825c9caa93/admin-bundle.js
  /browser/825c9caa93/ADMIN/admin.html /browser/825c9caa93/adminIntegratorSettings.html
  /cool/convert-to/../ws /cool/ws/../convert-to /cool/convert-to/./../clipboard
  /browser/825c9caa93/../../cool/getMetrics /browser/825c9caa93/./bundle.js /browser/825c9caa93//bundle.js
  /cool//convert-to /cool/clipboard/ /cool/ws/ /cool/WS /cool/ws\;x=y
  /cool/http://host/api/wopi/files/a/../../../convert-to/insertfile
  /cool/http://host.docker.internal:28080/api/wopi/files/9b4ec08b/../../convert-to
)
for path in "${must_pass[@]}"; do
  passes "$path" || { rc=1; printf 'NG アプリが使う入口を許可表が通さない: %s\n' "$path"; }
done
for path in "${must_not_pass[@]}"; do
  passes "$path" && { rc=1; printf 'NG 通してはいけない入口を許可表が通す: %s\n' "$path"; }
done
if ((rc == 0)); then
  printf 'OK 許可表は、アプリが使う %s 件を通し、REST・管理・整理がずれる綴り %s 件を通さない\n' "${#must_pass[@]}" "${#must_not_pass[@]}"
fi
# coolwsd 側の 2 枚目 (SE-52): REST の送信元 net.post_allow を、compose の extra_params
# (collabora_extra_params) でループバックだけにする。既定 (192.168/16・172.16/12・10/8) だと
# docker のゲートウェイから来る Caddy 経由の要求が通る。添字ごとの上書きなので、既定の件数
# (26.04 で 5 件) より多く書いてあること、全部がループバックであることを見る。
params="$(sed -n '/^collabora_extra_params() {/,/^}/p' "$setup_sh")"
post_allow_ok=1
if [[ -z "$params" ]]; then
  post_allow_ok=0
  printf 'NG collabora_extra_params が async-setup.sh に無い (net.post_allow を閉じていない)\n'
else
  # for の添字の並びから件数を数える (printf の中は値の組み立てなので、ここでは書き方を見る)。
  grep -Eq 'for i in 0 1 2 3 4 5 6 7; do' <<<"$params" || { post_allow_ok=0; printf 'NG net.post_allow の添字が 0〜7 の 8 件でない\n'; }
  grep -Eq -- '--o:net[.]post_allow[.]host\[\$\{i\}\]=(::1/128|127[.]0[.]0[.]1/32)"' <<<"$params" || { post_allow_ok=0; printf 'NG net.post_allow の値がループバックでない\n'; }
  # ループバック以外の値が 1 つでも書かれていたら落とす。
  if grep -E -- 'post_allow[.]host\[[^]]*\]=' <<<"$params" | grep -Evq -- '=(::1/128|127[.]0[.]0[.]1/32)"'; then
    post_allow_ok=0
    printf 'NG net.post_allow にループバック以外の値がある\n'
  fi
  if ! { grep -Eq 'ssl[.]enable=false' <<<"$params" && grep -Eq 'ssl[.]termination=true' <<<"$params"; }; then
    post_allow_ok=0; printf 'NG extra_params の ssl の 2 項目が無い\n'
  fi
fi
grep -Eq 'extra_params: "\$\(collabora_extra_params\)"' "$setup_sh" ||
  { post_allow_ok=0; printf 'NG collabora の extra_params が collabora_extra_params を通っていない\n'; }
if ((post_allow_ok == 1)); then
  printf 'OK coolwsd の net.post_allow は、添字 0〜7 の全部がループバックだけ\n'
else
  rc=1
fi
# 文書の中身が出させる取得 (SE-53): net.lok_allow を、添字なしと 0〜7 の全部、何にも一致しない
# 値 (a^) にし、post_allow の host が取得先に加わる属性 (allow) を外す。post_allow の添字なしの鍵
# (host[0] と別で、既定の 192.168.0.0/16 が入っている) もループバックにする。
external_ok=1
if [[ -z "$params" ]]; then
  external_ok=0
else
  grep -Eq -- '--o:net[.]lok_allow[.]host=a\^"' <<<"$params" || { external_ok=0; printf 'NG net.lok_allow の添字なしの鍵が a^ でない\n'; }
  grep -Eq -- '--o:net[.]lok_allow[.]host\[\$\{i\}\]=a\^"' <<<"$params" || { external_ok=0; printf 'NG net.lok_allow の添字つきの鍵が a^ でない\n'; }
  if grep -E -- 'lok_allow[.]host[^=]*=' <<<"$params" | grep -Evq -- '=a\^"'; then
    external_ok=0
    printf 'NG net.lok_allow に a^ 以外の値がある\n'
  fi
  grep -Eq -- '--o:net[.]post_allow\[@allow\]=false"' <<<"$params" || { external_ok=0; printf 'NG net.post_allow[@allow]=false が無い (REST の host が取得先に加わる)\n'; }
  grep -Eq -- '--o:net[.]post_allow[.]host=127[.]0[.]0[.]1/32"' <<<"$params" || { external_ok=0; printf 'NG net.post_allow の添字なしの鍵がループバックでない\n'; }
fi
# Collabora のネットワークの出口 (SE-53): 新しい接続はアプリのポートだけを通す表を、ガードの
# ファイルに入れる。compose はセットアップが作る ragstack_office を使う。
if ! { grep -Eq '^guard_office_table[(][)] [{]' "$setup_sh" &&
  grep -Eq 'iifname "[$][{]bridge[}]" ct state new tcp dport [$][{]port[}] fib daddr type local accept' "$setup_sh" &&
  grep -Eq 'iifname "[$][{]bridge[}]" ct state new reject' "$setup_sh"; }; then
  external_ok=0; printf 'NG guard_office_table が無いか、アプリのポートだけを通す規則でない\n'
fi
grep -Eq 'office_table="[$][(]guard_office_table_for_setup "[$][{]1:-[}]"[)]"' "$setup_sh" ||
  { external_ok=0; printf 'NG write_loopback_guard が Collabora のネットワークの表を入れていない\n'; }
# ネットワークが引けないとき表を黙って空にしない: compose のあとの 3 か所 (early・systemd・
# 設定の書き出しの render_config) は require で呼ぶ。
if ! { [[ "$(grep -Ec '^  write_loopback_guard require$' "$setup_sh")" == 3 ]] &&
  grep -Eq 'die "Collabora の docker ネットワーク ragstack_office のブリッジが分かりません' "$setup_sh"; }; then
  external_ok=0; printf 'NG compose のあとの write_loopback_guard が require で呼ばれていないか、ブリッジが引けなくても止まらない\n'
fi
if ! { grep -Eq '^  office:$' "$setup_sh" && grep -Eq '^    name: ragstack_office$' "$setup_sh"; }; then
  external_ok=0; printf 'NG compose の office が、セットアップの作る ragstack_office でない\n'
fi
if ((external_ok == 1)); then
  printf 'OK coolwsd の net.lok_allow は何にも一致せず、Collabora のネットワークの出口はアプリのポートだけ\n'
else
  rc=1
fi
exit "$rc"
