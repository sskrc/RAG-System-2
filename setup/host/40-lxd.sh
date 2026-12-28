# shellcheck shell=bash
# The LXD container: GPUs, launching, the data mount and the proxy devices.

gpu_attach_plan_from_setting() {
  python3 "$SCRIPT_DIR/scripts/setup/gpu_attach_plan.py" "$ENABLE_GPU"
}

ensure_lxd_gpu_device() {  # <device name> <CDI id>
  # mode=0666: the converters (ffmpeg's NVENC / VA-API) run as their own
  # users, and LXD creates /dev/dri/* as root:root 0660 by default, which
  # would leave VA-API on AMD and Intel to root only (/dev/nvidia* is 0666
  # either way). The GPU is for the video conversion; RAG-System runs no AI.
  lxc config device add "$LXD_CONTAINER_NAME" "$1" gpu gputype=physical id="$2" mode=0666 >/dev/null
}

# The names of the GPU devices the setup gave the container: gpu, gpu1, gpu2, ...
lxd_gpu_device_names() {
  local names
  names="$(lxc config device list "$LXD_CONTAINER_NAME")" || return 1
  { grep -xE 'gpu[0-9]*' <<<"$names" || true; } | sort -V
}

# The devices as "<name> <type> <gputype> <id> <mode>", one per line: what the
# container has, and what the plan asks for (gpu_device_plan).
lxd_gpu_devices() {
  local name names key line
  names="$(lxd_gpu_device_names)" || return 1
  for name in $names; do
    line="$name"
    for key in type gputype id mode; do
      line+=" $(lxc config device get "$LXD_CONTAINER_NAME" "$name" "$key")" || return 1
    done
    printf '%s\n' "$line"
  done
}

gpu_device_plan() {  # <CDI id>...
  local index=0 id
  for id in "$@"; do
    printf 'gpu%s gpu physical %s 0666\n' "${index/#0/}" "$id"
    index=$(( index + 1 ))
  done
}

remove_lxd_gpu_devices() {
  local name names
  names="$(lxd_gpu_device_names)" || return 1
  for name in $names; do
    lxc config device remove "$LXD_CONTAINER_NAME" "$name" >/dev/null || return 1
  done
}

upsert_proxy() {
  local container="$1" name="$2" listen_addr="$3" listen_port="$4" connect_port="$5" proxy_protocol="$6"
  # None yet on a first setup; one that stays makes the add below fail.
  lxc config device remove "$container" "$name" >/dev/null 2>&1 || true
  lxc config device add "$container" "$name" proxy \
    "listen=tcp:${listen_addr}:${listen_port}" \
    "connect=tcp:127.0.0.1:${connect_port}" \
    "proxy_protocol=${proxy_protocol}" >/dev/null
}

expected_ubuntu_version() {
  if [[ "$LXD_IMAGE" =~ ^ubuntu:([0-9]+\.[0-9]+)$ ]]; then
    printf '%s\n' "${BASH_REMATCH[1]}"
  fi
}

# Empty for a container that is not running.
container_ubuntu_version() {
  lxc exec "$1" -- bash -lc ". /etc/os-release && printf '%s\n' \"\$VERSION_ID\"" 2>/dev/null || true
}

is_lxd_gpu_start_failure() {
  local start_output="${1:-}"
  local normalized

  normalized="${start_output,,}"
  [[ "$normalized" == *'failed to start device "gpu'* ||
     "$normalized" == *'failed to generate cdi spec'* ||
     "$normalized" == *'libcuda.so'* ||
     "$normalized" == *'libnvidia-ml.so'* ||
     "$normalized" == *'nvidia-container-devices'* ||
     "$normalized" == *'nvidia.com/gpu'* ]]
}

lxd_container_status() {
  local info
  info="$(lxc info "$LXD_CONTAINER_NAME")" || return 1
  sed -n 's/^STATUS: *//p' <<<"${info^^}" | head -n 1
}

# Starts the container, once more without the GPU when it is the GPU that does not
# start (the video conversion then runs on the CPU).
start_lxd_container_with_fallback() {
  local output start_rc=0

  if [[ "$(lxd_container_status)" == RUNNING ]]; then
    return 0
  fi

  output="$(lxc start "$LXD_CONTAINER_NAME" 2>&1)" || start_rc=$?
  (( start_rc != 0 )) || return 0

  # LXC writes why a mount failed to the container's log and not to what `lxc start`
  # prints: a CDI mount of the GPU's that cannot be made left the container stopped
  # (lxd-cdi-gpu-start-fails-2026-11-28.md).
  output+=$'\n'"$(lxc info --show-log "$LXD_CONTAINER_NAME" 2>&1 | tail -n 60 || true)"

  if is_lxd_gpu_start_failure "$output"; then
    log "LXD GPU passthrough failed while starting '$LXD_CONTAINER_NAME'; retrying without GPU devices"
    tail -n 20 <<<"$output" >&2
    # A start that failed may have left nothing to stop.
    lxc stop --force "$LXD_CONTAINER_NAME" >/dev/null 2>&1 || true
    remove_lxd_gpu_devices || die "$LXD_CONTAINER_NAME から GPU のデバイスを外せません"
    start_rc=0
    output="$(lxc start "$LXD_CONTAINER_NAME" 2>&1)" || start_rc=$?
    if (( start_rc == 0 )); then
      log "WARNING: GPU のデバイスを外して $LXD_CONTAINER_NAME を起動しました。動画の変換は CPU で動きます。原因 (上の記録) を直してからインストーラを流し直すと、GPU が付きます"
      return 0
    fi
    log "LXD container failed to start even after removing GPU devices"
  fi

  tail -n 80 <<<"$output" >&2
  die "LXD のコンテナ $LXD_CONTAINER_NAME を起動できません (lxc start の rc=$start_rc)"
}

# Stops the container if it runs: its services are given time to close their
# databases, and only one that does not end is killed.
LXD_STOP_TIMEOUT_SECONDS=120

stop_lxd_container() {  # <why>
  local status
  status="$(lxd_container_status)" || die "$LXD_CONTAINER_NAME の状態を読めません"
  [[ "$status" != STOPPED ]] || return 0
  log "Stopping $LXD_CONTAINER_NAME ($1); it is started again below"
  if ! lxc stop --timeout "$LXD_STOP_TIMEOUT_SECONDS" "$LXD_CONTAINER_NAME"; then
    log "WARNING: $LXD_CONTAINER_NAME が ${LXD_STOP_TIMEOUT_SECONDS} 秒で止まらないので、強制して止めます"
    lxc stop --force "$LXD_CONTAINER_NAME" || die "$LXD_CONTAINER_NAME を止められません"
  fi
}

# What the container is made with: Docker inside it (nesting), and the device nodes
# and extended attributes Docker's images hold.
LXD_CONTAINER_CONFIG=(
  security.nesting=true
  security.syscalls.intercept.mknod=true
  security.syscalls.intercept.setxattr=true
)

launch_container() {
  local setting gpu_plan gpu_now
  local -a gpu_ids=() create=() config=()
  if [[ "$RECREATE_CONTAINER" == "true" ]] && lxc info "$LXD_CONTAINER_NAME" >/dev/null 2>&1; then
    log "Recreating existing LXD container: $LXD_CONTAINER_NAME"
    lxc delete --force "$LXD_CONTAINER_NAME"
  fi
  if lxc info "$LXD_CONTAINER_NAME" >/dev/null 2>&1; then
    local expected_version actual_version
    expected_version="$(expected_ubuntu_version)"
    actual_version="$(container_ubuntu_version "$LXD_CONTAINER_NAME")"
    if [[ -n "$expected_version" && -n "$actual_version" && "$actual_version" != "$expected_version" ]]; then
      die "Existing container '$LXD_CONTAINER_NAME' is Ubuntu $actual_version, but LXD_IMAGE requires Ubuntu $expected_version. Use another LXD_CONTAINER_NAME or set RECREATE_CONTAINER=true to replace it."
    fi
    log "Using existing LXD container: $LXD_CONTAINER_NAME"
  else
    log "Creating LXD container: $LXD_CONTAINER_NAME ($LXD_IMAGE)"
    for setting in "${LXD_CONTAINER_CONFIG[@]}"; do create+=(-c "$setting"); done
    lxc init "$LXD_IMAGE" "$LXD_CONTAINER_NAME" "${create[@]}"
  fi

  # What takes effect only when the container starts is compared first, and a running
  # container is stopped only when some of it differs: a setup that changes nothing of it
  # does not cut off the people who are using it.
  for setting in "${LXD_CONTAINER_CONFIG[@]}"; do
    if [[ "$(lxc config get "$LXD_CONTAINER_NAME" "${setting%%=*}")" != "${setting#*=}" ]]; then config+=("$setting"); fi
  done
  if (( ${#config[@]} > 0 )); then
    stop_lxd_container "${config[*]} を付ける"
    lxc config set "$LXD_CONTAINER_NAME" "${config[@]}"
  fi

  gpu_plan="$(gpu_attach_plan_from_setting)" || die "ENABLE_GPU=${ENABLE_GPU@Q} から、付ける GPU を決められません"
  if [[ -n "$gpu_plan" ]]; then mapfile -t gpu_ids <<<"$gpu_plan"; fi
  gpu_now="$(lxd_gpu_devices)" || die "$LXD_CONTAINER_NAME の GPU のデバイスを読めません"
  # A device of these names that is no GPU is not the setup's to take away.
  if grep -vE '^[^ ]+ gpu ' <<<"$gpu_now" | grep -q .; then
    die "LXD のデバイス gpu* のうちに、GPU でないものがあります。名前を変えるか外してください:"$'\n'"$gpu_now"
  fi
  if [[ "$gpu_now" != "$(gpu_device_plan "${gpu_ids[@]}")" ]]; then
    stop_lxd_container "GPU の構成が変わる: ${gpu_plan:-なし}"
    remove_lxd_gpu_devices || die "$LXD_CONTAINER_NAME から GPU のデバイスを外せません"
    local index=0 id
    for id in "${gpu_ids[@]}"; do
      ensure_lxd_gpu_device "gpu${index/#0/}" "$id"
      index=$(( index + 1 ))
    done
  fi

  if [[ -z "$(lxc config device get "$LXD_CONTAINER_NAME" fuse type 2>/dev/null || true)" ]]; then
    lxc config device add "$LXD_CONTAINER_NAME" fuse unix-char path=/dev/fuse >/dev/null
  fi
  start_lxd_container_with_fallback
}

wait_for_lxd_container_ready() {
  local _ max_attempts
  max_attempts=180
  for _ in $(seq 1 "$max_attempts"); do
    if lxc exec "$LXD_CONTAINER_NAME" -- true >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done

  log "LXD container did not become ready in time"
  lxc info "$LXD_CONTAINER_NAME" || true
  return 1
}

configure_lxd_data_mount() {
  # 既存のデータのマウントを外す・差し替えるのは、明示したときだけ (PA-167)。
  # 設定から RAG_DATA_DIR が消えた (別の設定ファイルを読んだ、など) だけで外すと、
  # 空のデータディレクトリで全サービスが作り直された。
  local existing_source existing_path
  existing_source="$(lxc config device get "$LXD_CONTAINER_NAME" rag-data source 2>/dev/null || true)"
  existing_path="$(lxc config device get "$LXD_CONTAINER_NAME" rag-data path 2>/dev/null || true)"

  if [[ "${RAG_DATA_DIR_HOST_MOUNT:-false}" != "true" ]]; then
    if [[ -n "$existing_source" ]]; then
      [[ "${ALLOW_DATA_MOUNT_CHANGE:-false}" == "true" ]] ||
        die "コンテナ $LXD_CONTAINER_NAME はホストの $existing_source をデータ ($existing_path) としてマウントしていますが、$CONFIG_FILE に RAG_DATA_DIR がありません。外すと、空のデータディレクトリで全サービスが作り直されます。続けるなら RAG_DATA_DIR = \"$existing_source\" を書いてください。本当に外すときだけ ALLOW_DATA_MOUNT_CHANGE = true"
      log "Removing host data mount (ALLOW_DATA_MOUNT_CHANGE=true); data will be kept inside LXD at $RAG_CONTAINER_DATA_DIR"
      lxc config device remove "$LXD_CONTAINER_NAME" rag-data >/dev/null
    fi
    return
  fi

  if ! mkdir -p "$RAG_DATA_DIR"; then
    die "Unable to create RAG_DATA_DIR '$RAG_DATA_DIR'. Create it manually and make it writable, for example: sudo mkdir -p '$RAG_DATA_DIR' && sudo chown \$(whoami) '$RAG_DATA_DIR'"
  fi
  local unsafe
  unsafe="$(data_dir_unsafe_ancestors "$RAG_DATA_DIR")"
  [[ -z "$unsafe" ]] ||
    die "RAG_DATA_DIR ($RAG_DATA_DIR) の上に、root と $(id -un) 以外も書けるディレクトリがあります。そこに書ける人は、データディレクトリを別の名前に移し、自分のディレクトリと差し替えられます。書き込みを絞る (例: sudo chmod go-w <ディレクトリ>) か持ち主を root にしてから、再実行してください:"$'\n'"$unsafe"

  local add_device=true
  if [[ -n "$existing_source" || -n "$existing_path" ]]; then
    if [[ "$existing_source" == "$RAG_DATA_DIR" && "$existing_path" == "$RAG_CONTAINER_DATA_DIR" ]]; then
      log "Using existing RAG data mount: $RAG_DATA_DIR -> $RAG_CONTAINER_DATA_DIR"
      add_device=false
    else
      [[ "${ALLOW_DATA_MOUNT_CHANGE:-false}" == "true" ]] ||
        die "コンテナ $LXD_CONTAINER_NAME のデータのマウントは $existing_source -> $existing_path ですが、設定は $RAG_DATA_DIR -> $RAG_CONTAINER_DATA_DIR です。差し替えるとサービスは新しいディレクトリのデータで動きます。設定の誤りなら直してください。本当に差し替えるときだけ ALLOW_DATA_MOUNT_CHANGE = true"
      log "Replacing existing RAG data mount (ALLOW_DATA_MOUNT_CHANGE=true): $existing_source -> $existing_path"
      lxc config device remove "$LXD_CONTAINER_NAME" rag-data >/dev/null
    fi
  fi

  if [[ "$add_device" == "true" ]]; then
    log "Mounting RAG data directory into LXD: $RAG_DATA_DIR -> $RAG_CONTAINER_DATA_DIR"
    if ! lxc config device add "$LXD_CONTAINER_NAME" rag-data disk "source=$RAG_DATA_DIR" "path=$RAG_CONTAINER_DATA_DIR" shift=true >/dev/null 2>&1; then
      log "idmapped data mount failed; retrying without shift=true"
      lxc config device add "$LXD_CONTAINER_NAME" rag-data disk "source=$RAG_DATA_DIR" "path=$RAG_CONTAINER_DATA_DIR" >/dev/null
    fi
  fi
  claim_data_mount_root
}

# The directories above RAG_DATA_DIR that someone other than root and the
# operator can write to, one per line (security-review-fixes-2026-10-06.md SR-41).
# Whoever can write to one of them can rename the data directory (or a
# directory above it) away and put one of their own in its place. Both the
# path as written and the path it resolves to (through symlinks) are walked.
data_dir_unsafe_ancestors() {
  local path="$1" me dir canonical owner_mode owner mode
  local -a dirs=()
  me="$(id -u)"
  canonical="$(realpath -e "$path")" || canonical="$path"
  for dir in "$path" "$canonical"; do
    while [[ "$dir" == /?* ]]; do
      dir="$(dirname "$dir")"
      dirs+=("$dir")
    done
  done
  for dir in "${dirs[@]}"; do
    if ! owner_mode="$(stat -L -c '%u %a' "$dir")"; then
      printf '  %s (stat できない)\n' "$dir"
      continue
    fi
    read -r owner mode <<<"$owner_mode"
    if [[ "$owner" != 0 && "$owner" != "$me" ]] || (( 8#$mode & 8#022 )); then
      printf '  %s (uid %s, mode %s)\n' "$dir" "$owner" "$mode"
    fi
  done | sort -u
}

# The data mount's top directory becomes the container root's (SR-41); the
# container install narrows its mode once the service users that need to pass
# through it exist (secure_data_mount_top). With shift=true (an idmapped mount)
# root inside can take it over from whoever owns it on the host. Without it,
# only a directory the host already gave to the container's root uid can be.
# Taking it over does not change the mode, so services running from the last
# setup keep working until then.
claim_data_mount_root() {
  lxc exec "$LXD_CONTAINER_NAME" -- chown 0:0 "$RAG_CONTAINER_DATA_DIR" && return 0
  local host_root
  host_root="$(lxc config get "$LXD_CONTAINER_NAME" volatile.idmap.current 2>/dev/null |
    python3 -c 'import json, sys; print(next(m["Hostid"] for m in json.load(sys.stdin) if m["Isuid"] and m["Nsid"] == 0))' 2>/dev/null)" ||
    host_root=1000000
  die "コンテナの root が $RAG_DATA_DIR を自分の物にできません (shift=true のマウントが使えず、ホストでの持ち主がコンテナの外の uid)。ホストで sudo chown $host_root:$host_root '$RAG_DATA_DIR' (コンテナの root のホストでの uid) としてから再実行してください"
}

# The proxy devices send a PROXY protocol header (PA-164), which the Caddyfile of
# this setup reads. Until the container has that Caddyfile (a first setup) there are no
# devices: nothing listens on the public address while the services behind it are being
# put in, and no request reaches Caddy as if it came from 127.0.0.1. main() calls this again
# after the install, which has written it, with the argument `installed`. SMB (445) never gets the
# header: smbd does not speak it.
#
# The header goes to ports of their own, not to the public ones: a public port
# is open to every local process, and one that put a header in front of its
# request named the client address (security-review-2026-10-10.md SD-89).
# Caddy reads the header there from 127.0.0.1, which the devices connect from
# (as root: the guard in the container lets no one else connect to them). The
# numbers are CADDY_PROXY_PORT_* of setup/constants.json, as the container's
# Caddy has them. An LXD proxy device cannot send the header to a UNIX socket
# (the device is refused), so these are TCP ports.

caddy_proxy_protocol_ready() {
  lxc exec "$LXD_CONTAINER_NAME" -- grep -Eqs '^    servers :[0-9]+ \{' /etc/caddy/Caddyfile
}

configure_lxd_proxies() {
  local app_connect="$CADDY_PROXY_PORT_APP" auth_connect="$CADDY_PROXY_PORT_AUTH" name
  if ! caddy_proxy_protocol_ready; then
    [[ "${1:-}" != installed ]] ||
      die "コンテナの Caddyfile に PROXY ヘッダを読む口がありません。公開のアドレスは開けずに止めます"
    log "No LXD proxy devices yet: they are added once the container has its Caddyfile"
    for name in rag_app rag_auth rag_smb; do
      lxc config device remove "$LXD_CONTAINER_NAME" "$name" >/dev/null 2>&1 || true
    done
    return 0
  fi
  log "Configuring LXD proxy devices"
  upsert_proxy "$LXD_CONTAINER_NAME" rag_app "$PUBLIC_BIND_ADDRESS" "$APP_SERVICE_PORT" "$app_connect" true
  upsert_proxy "$LXD_CONTAINER_NAME" rag_auth "$PUBLIC_BIND_ADDRESS" "$AUTHENTIK_SERVICE_PORT" "$auth_connect" true
  # SMB clients (Windows in particular) only speak port 445, so the host
  # forwards it 1:1 when the share is enabled.
  if [[ "${FS_SMB_ENABLED:-false}" == "true" ]]; then
    upsert_proxy "$LXD_CONTAINER_NAME" rag_smb "$PUBLIC_BIND_ADDRESS" 445 445 false
  else
    lxc config device remove "$LXD_CONTAINER_NAME" rag_smb >/dev/null 2>&1 || true
  fi
}
