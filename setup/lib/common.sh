# shellcheck shell=bash
# Logging, timing and quoting, for the host's setup and the container's
# installer alike (each had its own copy). The container's lines start with
# "container": its bundle sets LOG_PREFIX.

log() {
  printf '\n[%s%s] %s\n' "${LOG_PREFIX:-}" "$(date +'%H:%M:%S')" "$*"
}

die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

now_ns() {
  date +%s%N
}

format_duration_ns() {
  local ns="${1:-0}"
  local total_ms=$(( (ns + 500000) / 1000000 ))
  local hours=$(( total_ms / 3600000 ))
  local minutes=$(( (total_ms / 60000) % 60 ))
  local seconds=$(( (total_ms / 1000) % 60 ))
  local millis=$(( total_ms % 1000 ))

  if (( hours > 0 )); then
    printf '%dh %02dm %02d.%03ds' "$hours" "$minutes" "$seconds" "$millis"
  elif (( minutes > 0 )); then
    printf '%dm %02d.%03ds' "$minutes" "$seconds" "$millis"
  else
    printf '%d.%03ds' "$seconds" "$millis"
  fi
}

# What a shell runs when it ends, whichever way it ends: on_exit adds a function
# (called with the shell's exit status), off_exit takes it out again. One EXIT
# trap runs them all, the last added first, so that a step's record of its time
# and the parallel jobs' view do not take each other's trap. A subshell starts
# with none of its parent's.
EXIT_HOOKS=()
EXIT_HOOKS_SHELL=""

on_exit() {  # <function>
  own_exit_hooks
  EXIT_HOOKS+=("$1")
}

off_exit() {  # <function>
  local hook
  local -a kept=()
  own_exit_hooks
  for hook in "${EXIT_HOOKS[@]}"; do
    if [[ "$hook" != "$1" ]]; then kept+=("$hook"); fi
  done
  EXIT_HOOKS=("${kept[@]}")
}

own_exit_hooks() {
  if [[ "$EXIT_HOOKS_SHELL" != "$BASHPID" ]]; then
    EXIT_HOOKS=()
    STEP_LABEL=""
    EXIT_HOOKS_SHELL="$BASHPID"
    trap run_exit_hooks EXIT
  fi
}

# shellcheck disable=SC2329 # run by the EXIT trap of own_exit_hooks
run_exit_hooks() {
  local rc="$?" index
  set +e
  for (( index = ${#EXIT_HOOKS[@]} - 1; index >= 0; index-- )); do
    "${EXIT_HOOKS[$index]}" "$rc"
  done
}

STEP_LABEL=""
STEP_STARTED_NS=0

# Runs a step of the setup and logs how long it took. The step runs under
# errexit: a command in it that fails ends the setup there, and the EXIT hook
# logs the step as failed. (It ran as the condition of an `if`, where errexit is
# ignored, and a step that failed half way was "completed" when its last
# command went well; project-review-fixes-2026-12-26.md.) So a step is called
# as a plain command, never with `|| ...` or in a condition, and one called
# that way is refused. The step runs in this shell: what it sets stays set.
run_timed_step() {
  local label="$1"
  shift
  local ignored

  # Bash ignores errexit in the condition of an `if`, left of `&&` and `||`,
  # and after `!`, and in everything called from there, `set -e` inside it
  # included; only running a failing command tells.
  ignored="$(trap 'exit 0' EXIT; set -e; false; printf ignored)"
  [[ "$-" == *e* && -z "$ignored" ]] ||
    die "run_timed_step \"$label\" は、|| や if の中から呼べません (段の途中の失敗が見えなくなる)"
  on_exit step_ended
  STEP_LABEL="$label"
  STEP_STARTED_NS="$(now_ns)"
  "$@"
  STEP_LABEL=""
  off_exit step_ended
  log "$label completed in $(format_duration_ns "$(( $(now_ns) - STEP_STARTED_NS ))")"
}

# shellcheck disable=SC2329 # an EXIT hook of run_timed_step
step_ended() {  # <exit status>
  [[ "$1" != 0 && -n "$STEP_LABEL" ]] || return 0
  log "$STEP_LABEL failed after $(format_duration_ns "$(( $(now_ns) - STEP_STARTED_NS ))") (rc=$1)"
}

rand_b64() {
  local bytes="${1:-36}"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -base64 "$bytes" | tr -d '\n'
  else
    head -c "$bytes" /dev/urandom | base64 | tr -d '\n'
  fi
}

shell_quote() {
  printf '%q' "$1"
}
