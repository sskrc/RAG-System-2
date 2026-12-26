# shellcheck shell=bash
# SSSD (the directory's users as POSIX users) and Samba.

configure_sssd() {
  log "Configuring SSSD NSS-only LDAP lookup"
  local wait_attempts ldap_host ldap_port
  # The LDAP SSSD is given (the outpost on the loopback by default): waiting
  # for 127.0.0.1:389 whatever SSSD_LDAP_URI said waited for nothing it uses.
  read -r ldap_host ldap_port < <(python3 - "$SSSD_LDAP_URI" <<'PY'
from urllib.parse import urlparse
import sys
uri = urlparse(sys.argv[1])
print(uri.hostname or "127.0.0.1", uri.port or (636 if uri.scheme == "ldaps" else 389))
PY
) || die "SSSD_LDAP_URI を読めません: $SSSD_LDAP_URI"
  log "Waiting for the LDAP on ${ldap_host}:${ldap_port}"
  # This job now overlaps Authentik provisioning, so keep enough slack for the outpost to appear.
  wait_attempts=$(( (SSSD_WAIT_TIMEOUT_SECONDS + 1) / 2 ))
  (( wait_attempts >= 1 )) || wait_attempts=1
  # The host and port go in as arguments, not into the script's text
  # (github-issues-2-13-2026-11-24.md A24).
  for _ in $(seq 1 "$wait_attempts"); do
    # shellcheck disable=SC2016 # $1 and $2 are the inner shell's, given after `_`.
    if timeout 2 bash -c 'exec <"/dev/tcp/$1/$2"' _ "$ldap_host" "$ldap_port" >/dev/null 2>&1; then
      break
    fi
    sleep 2
  done
  # shellcheck disable=SC2016 # as above
  timeout 2 bash -c 'exec <"/dev/tcp/$1/$2"' _ "$ldap_host" "$ldap_port" >/dev/null 2>&1 || {
    docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}' || true
    die "SSSD の LDAP (${ldap_host}:${ldap_port}) が ${SSSD_WAIT_TIMEOUT_SECONDS} 秒たっても答えません"
  }
  write_sssd_conf
  restart_sssd
}

# 0600 before the bind password goes in: written under root's umask 022, the
# first one was 0644 until the chmod after it (security-review-2026-10-07.md
# SC-74).
write_sssd_conf() {
  local bind_dn
  bind_dn="cn=${AUTHENTIK_LDAP_BIND_USERNAME},ou=users,${AUTHENTIK_LDAP_BASE_DN}"
  emit_file /etc/sssd/sssd.conf 0600 <<EOF
[sssd]
domains = ${SSSD_DOMAIN}
config_file_version = 2
services = nss

[domain/${SSSD_DOMAIN}]
ldap_uri = ${SSSD_LDAP_URI}
ldap_search_base = ${AUTHENTIK_LDAP_BASE_DN}
ldap_default_bind_dn = ${bind_dn}
ldap_default_authtok_type = password
ldap_default_authtok = ${AUTHENTIK_LDAP_BIND_PASSWORD}
ldap_id_use_start_tls = false
# ldaps:// のときに証明書を検証する (backend の LDAP クライアントと同じ判断)。
# 既定の ldap://127.0.0.1 は TLS を使わないので、この行は効かない。
ldap_tls_reqcert = demand
ldap_user_search_base = ou=users,${AUTHENTIK_LDAP_BASE_DN}
ldap_schema = rfc2307bis
ldap_user_object_class = user
ldap_user_name = cn
ldap_user_uid_number = uidNumber
ldap_user_gid_number = gidNumber
ldap_user_home_directory = homeDirectory
default_shell = /usr/sbin/nologin
ldap_group_search_base = ou=groups,${AUTHENTIK_LDAP_BASE_DN}
ldap_group_object_class = group
ldap_group_name = cn
ldap_group_member = member
ldap_group_gid_number = gidNumber
ldap_id_mapping = False
use_fully_qualified_names = False
# 名前を丸ごと名前として読む。既定の式 (名前@ドメイン を分ける) のままだと、
# "victim@authentik" を引いた getpwnam が victim の項目を返し、IdP 上の別の
# 利用者が victim として入れる (security-review-2026-10-12.md SE-12)。
re_expression = ^(?P<name>.+)$
enumerate = False
cache_credentials = false
entry_cache_timeout = 0
entry_cache_user_timeout = 0
entry_cache_group_timeout = 0
entry_negative_timeout = 0
id_provider = ldap
auth_provider = none
chpass_provider = none

[nss]
filter_groups = root
filter_users = root
memcache_timeout = 0
reconnection_retries = 3
EOF
}

restart_sssd() {
  systemctl disable --now sssd-nss.socket >/dev/null 2>&1 || true
  systemctl enable sssd
  # Nothing is cached before the first start, and sss_cache then fails.
  sss_cache -E >/dev/null 2>&1 || true
  systemctl restart sssd
  systemctl reset-failed sssd-nss.socket >/dev/null 2>&1 || true
}

configure_samba() {
  if [[ "${FS_SMB_ENABLED:-false}" != "true" ]]; then
    log "SMB share disabled (FS_SMB_ENABLED=${FS_SMB_ENABLED:-false})"
    systemctl disable --now smbd nmbd >/dev/null 2>&1 || true
    return 0
  fi
  log "Configuring Samba share [${FS_SMB_SHARE_NAME}] on ${FS_MOUNT_POINT}"
  mkdir -p "$FS_MOUNT_POINT"
  write_samba_conf
  restart_samba
}

# smb.conf, when the share is on (FS_SMB_ENABLED).
write_samba_conf() {
  [[ "${FS_SMB_ENABLED:-false}" == "true" ]] || return 0
  # SMB auth is NTLMv2 challenge-response, so smbd needs its own copy of each
  # password (tdbsam). The backend keeps that copy in sync with Authentik:
  # it runs smbpasswd whenever a user's plaintext password passes WebDAV
  # Basic auth or the settings-page "enable SMB" dialog. Unix identity
  # (uid/gid) resolves through SSSD, same as the rest of the system.
  emit_file /etc/samba/smb.conf 0644 <<EOF
[global]
    server role = standalone server
    server string = ${FS_INSTANCE_NAME}
    server min protocol = SMB3
    smb encrypt = desired
    ntlm auth = ntlmv2-only
    smb ports = 445
    disable netbios = yes
    map to guest = Never
    restrict anonymous = 2
    passdb backend = tdbsam
    unix password sync = no
    obey pam restrictions = no
    load printers = no
    printing = bsd
    printcap name = /dev/null
    disable spoolss = yes
    # The share sits on the backend's FUSE mount, which the Web UI and AI
    # workers modify concurrently. Disable SMB client-side caching so their
    # writes stay visible to SMB clients immediately.
    kernel oplocks = no
    oplocks = no
    level2 oplocks = no
    smb2 leases = no
    # The FUSE decides who may change a time or an extended attribute (the
    # owner, or a user with Write for user.*), and smbd cannot tell it who is
    # asking when it goes back to root. Both of these make it do that: after
    # a refusal it becomes root and retries the utimensat (dos filetimes) and
    # the write of user.DOSATTRIB (store dos attributes), judging by an NT ACL
    # built from the mode the FUSE reports (0777 then; since
    # fuse-terminal-audit-2026-12-15.md, what the asking user may do, as group
    # and other). The retry reaches
    # the FUSE as uid 0, which it lets through. With store dos attributes off,
    # map archive would move the owner's x bit instead (security-review-fixes-2026-10-12.md SE-29).
    dos filetimes = no
    store dos attributes = no
    map archive = no
    dos filemode = no

[${FS_SMB_SHARE_NAME}]
    path = ${FS_MOUNT_POINT}
    browseable = yes
    read only = no
EOF
}

restart_samba() {
  # An account is locked for 30 minutes after 10 wrong passwords (the count
  # forgets after 30 minutes without one). Without it, anyone who reached 445
  # could try a user's password, which is their Authentik password (api/smb.rs
  # syncs it), without end; and through the LXD proxy every try comes from
  # 127.0.0.1, so no address could be stopped instead
  # (security-review-fixes-2026-10-07.md SC-75).
  pdbedit -P "bad lockout attempt" -C 10 >/dev/null
  pdbedit -P "lockout duration" -C 30 >/dev/null
  pdbedit -P "reset count minutes" -C 30 >/dev/null
  # Read back before smbd serves anyone: the limit is what stands before 445.
  samba_policy_is "bad lockout attempt" 10
  samba_policy_is "lockout duration" 30
  samba_policy_is "reset count minutes" 30
  systemctl disable --now nmbd >/dev/null 2>&1 || true
  systemctl enable smbd
  systemctl restart smbd
}

samba_policy_is() {  # <policy> <value>
  local value
  value="$(pdbedit -P "$1" 2>/dev/null | sed -n 's/^account policy ".*" value is: //p' || true)"
  [[ "$value" == "$2" ]] ||
    die "Samba のアカウントの決まり「$1」が $2 になりません (今: ${value:-読めません})。パスワードの総当たりを止められないので、smbd を起動せずに止めます"
}
