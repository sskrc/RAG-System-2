#!/usr/bin/env python3
"""Authentik の OIDC プロバイダ / LDAP プロバイダ / グループ / ロール / アウトポストを API で構成する。
設定は環境変数から読む (コンテナ側インストールスクリプトが /root/rag-dev.env を set -a で source 済み)。
使い方: python3 /opt/rag-system/scripts/setup/configure_authentik.py

async-setup.sh から呼ばれる (元は同スクリプト内のヒアドキュメント)。
"""
import atexit
import json
import os
import time
from pathlib import Path
from urllib.parse import urljoin

import requests

# The port and the application's slug the setup and the backend share
# (setup/constants.json).
CONSTANTS = json.loads((Path(__file__).resolve().parents[2] / "setup" / "constants.json").read_text())
SLUG = CONSTANTS["AUTHENTIK_APP_SLUG"]
base = f"http://127.0.0.1:{CONSTANTS['AUTHENTIK_HTTP_PORT']}/api/v3/"
# A token for this run only, made by async-setup.sh (authentik_setup_token):
# 30 minutes, and deleted when the script ends, whichever way it ends
# (security-review-2026-10-07.md SC-76).
token = os.environ["AUTHENTIK_SETUP_TOKEN"]
headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}


def revoke_tokens():
    # This run's own, which the requests are made with.
    for identifier in (os.environ["AUTHENTIK_SETUP_TOKEN_IDENTIFIER"],):
        try:
            response = requests.delete(urljoin(base, f"core/tokens/{identifier}/"), headers=headers, timeout=30)
        except requests.RequestException as error:
            print(f"WARNING: the Authentik token {identifier} could not be deleted: {error}")
            continue
        if response.status_code not in (204, 404):
            print(f"WARNING: the Authentik token {identifier} could not be deleted: {response.status_code}")


atexit.register(revoke_tokens)

def api(method, path, **kwargs):
    url = urljoin(base, path.lstrip("/"))
    response = requests.request(method, url, headers=headers, timeout=30, **kwargs)
    if response.status_code >= 400:
        raise SystemExit(f"{method} {path} failed: {response.status_code} {response.text}")
    if response.text:
        return response.json()
    return None

def wait_ready():
    wait_timeout_seconds = int(os.environ.get("AUTHENTIK_WAIT_TIMEOUT_SECONDS", "900"))
    wait_attempts = max(1, (wait_timeout_seconds + 1) // 2)
    last_status = None
    last_error = None
    for _ in range(wait_attempts):
        try:
            response = requests.get(urljoin(base, "core/users/me/"), headers=headers, timeout=5)
            last_status = response.status_code
            if response.status_code == 200:
                return
        except Exception as exc:
            last_error = f"{type(exc).__name__}: {exc}"
        time.sleep(2)

    details = []
    if last_status is not None:
        details.append(f"last_status={last_status}")
    if last_error:
        details.append(f"last_error={last_error}")
    suffix = f" ({'; '.join(details)})" if details else ""
    raise SystemExit(f"Authentik API did not become ready within {wait_timeout_seconds}s{suffix}")

def list_all(path, params=None):
    params = dict(params or {})
    params.setdefault("page_size", 100)
    results = []
    next_url = path
    while next_url:
        data = api("GET", next_url, params=params if next_url == path else None)
        results.extend(data.get("results", []))
        next_url = data.get("pagination", {}).get("next")
        if next_url and next_url.startswith(base):
            next_url = next_url[len(base):]
        params = None
    return results

def find_one(path, key, value):
    if key == "slug":
        direct_url = urljoin(base, f"{path.strip('/')}/{value}/")
        response = requests.get(direct_url, headers=headers, timeout=10)
        if response.status_code == 200:
            return response.json()
    for item in list_all(path, {"search": value}):
        if item.get(key) == value:
            return item
    for item in list_all(path):
        if item.get(key) == value:
            return item
    return None

def ensure_obj(list_path, create_path, key, value, payload, patch_path=None):
    existing = find_one(list_path, key, value)
    if existing:
        obj_id = existing.get("pk") or existing.get("uuid") or existing.get("slug")
        if patch_path:
            return api("PATCH", patch_path.format(id=obj_id, slug=existing.get("slug")), json=payload)
        return existing
    return api("POST", create_path, json=payload)

def flow(slug):
    url = urljoin(base, f"flows/instances/{slug}/")
    for _ in range(60):
        response = requests.get(url, headers=headers, timeout=10)
        if response.status_code == 200:
            return response.json()["pk"]
        time.sleep(2)
    raise SystemExit(f"Required Authentik flow not found: {slug}")

def pk_list(values):
    pks = []
    for value in values or []:
        if isinstance(value, dict):
            pk = value.get("pk")
        else:
            pk = value
        if pk is not None and pk not in pks:
            pks.append(pk)
    return pks

def ensure_user_groups(username, group_pks):
    user = None
    for _ in range(60):
        user = find_one("core/users/", "username", username)
        if user:
            break
        time.sleep(2)
    if not user:
        raise SystemExit(f"Required Authentik user not found: {username}")

    current_groups = pk_list(user.get("groups"))
    updated_groups = current_groups[:]
    for group_pk in group_pks:
        if group_pk not in updated_groups:
            updated_groups.append(group_pk)

    if updated_groups != current_groups:
        user = api("PATCH", f"core/users/{user['pk']}/", json={"groups": updated_groups})
    return user

def required_scope_mapping_pks():
    required_scopes = ["openid", "profile", "email"]
    last_seen = {}
    for _ in range(90):
        mappings_by_scope = {}
        for mapping in list_all("propertymappings/provider/scope/"):
            scope = mapping.get("scope_name")
            if scope in required_scopes and scope not in mappings_by_scope:
                mappings_by_scope[scope] = mapping["pk"]
        if all(scope in mappings_by_scope for scope in required_scopes):
            return [mappings_by_scope[scope] for scope in required_scopes]
        last_seen = mappings_by_scope
        time.sleep(2)

    missing = [scope for scope in required_scopes if scope not in last_seen]
    raise SystemExit(
        "Required Authentik OIDC scope mappings did not become available: "
        + ", ".join(missing)
    )

wait_ready()

auth_flow = flow("default-authentication-flow")
authz_flow = flow("default-provider-authorization-implicit-consent")
# Use the full invalidation flow so RP-initiated logout also ends the authentik session.
invalidation_flow = flow("default-invalidation-flow")

scope_pks = required_scope_mapping_pks()

certificates = list_all("crypto/certificatekeypairs/")
signing_key = next(
    (cert["pk"] for cert in certificates if cert.get("name") == "authentik Self-signed Certificate"),
    certificates[0]["pk"] if certificates else None,
)
if not signing_key:
    raise SystemExit("Authentik signing certificate was not found")

app_public_url = os.environ["APP_PUBLIC_URL"].rstrip("/")
redirect_url = app_public_url + "/api/auth/callback"
post_logout_redirect_url = app_public_url + "/"
provider_logout_url = app_public_url + "/api/auth/frontchannel-logout"

oauth_provider = ensure_obj(
    "providers/oauth2/",
    "providers/oauth2/",
    "name",
    os.environ["OIDC_APP_NAME"],
    {
        "name": os.environ["OIDC_APP_NAME"],
        "authentication_flow": auth_flow,
        "authorization_flow": authz_flow,
        "invalidation_flow": invalidation_flow,
        "property_mappings": scope_pks,
        "client_type": "confidential",
        "grant_types": ["authorization_code", "refresh_token"],
        "client_id": os.environ["OIDC_CLIENT_ID"],
        "client_secret": os.environ["OIDC_CLIENT_SECRET"],
        "access_code_validity": "minutes=10",
        "access_token_validity": "hours=1",
        "refresh_token_validity": "days=30",
        "refresh_token_threshold": "days=3",
        "include_claims_in_id_token": True,
        "signing_key": signing_key,
        "encryption_key": None,
        "redirect_uris": [
            {"matching_mode": "strict", "url": redirect_url, "redirect_uri_type": "authorization"},
            {"matching_mode": "strict", "url": post_logout_redirect_url, "redirect_uri_type": "logout"},
        ],
        "logout_uri": provider_logout_url,
        "logout_method": "frontchannel",
        "sub_mode": "user_username",
        "issuer_mode": "per_provider",
    },
    patch_path="providers/oauth2/{id}/",
)

ensure_obj(
    "core/applications/",
    "core/applications/",
    "slug",
    SLUG,
    {
        "name": os.environ["OIDC_APP_NAME"],
        "slug": SLUG,
        "provider": oauth_provider["pk"],
        "meta_launch_url": os.environ["APP_PUBLIC_URL"],
        "open_in_new_tab": False,
    },
    patch_path="core/applications/{slug}/",
)

admin_group = ensure_obj(
    "core/groups/",
    "core/groups/",
    "name",
    os.environ["OIDC_ADMIN_GROUP"],
    {"name": os.environ["OIDC_ADMIN_GROUP"], "is_superuser": True},
)
user_group = ensure_obj(
    "core/groups/",
    "core/groups/",
    "name",
    os.environ["OIDC_USER_GROUP"],
    {"name": os.environ["OIDC_USER_GROUP"], "is_superuser": False},
)

bootstrap_admin = ensure_user_groups(
    os.environ.get("AUTHENTIK_BOOTSTRAP_USERNAME", "akadmin"),
    [admin_group["pk"], user_group["pk"]],
)

ldap_role = ensure_obj(
    "rbac/roles/",
    "rbac/roles/",
    "name",
    "RAG LDAP Search",
    {"name": "RAG LDAP Search"},
)

ldap_bind_group = ensure_obj(
    "core/groups/",
    "core/groups/",
    "name",
    "RAG LDAP Bind",
    {"name": "RAG LDAP Bind", "is_superuser": False, "roles": [ldap_role["pk"]]},
)

bind_user = find_one("core/users/", "username", os.environ["AUTHENTIK_LDAP_BIND_USERNAME"])
if not bind_user:
    bind_user = api("POST", "core/users/", json={
        "username": os.environ["AUTHENTIK_LDAP_BIND_USERNAME"],
        "name": "RAG LDAP Bind",
        "email": "ldap-bind@example.invalid",
        "is_active": True,
        "type": "service_account",
        "path": "services",
        "groups": [ldap_bind_group["pk"]],
    })
else:
    api("PATCH", f"core/users/{bind_user['pk']}/", json={"groups": [ldap_bind_group["pk"]]})
api("POST", f"core/users/{bind_user['pk']}/set_password/", json={"password": os.environ["AUTHENTIK_LDAP_BIND_PASSWORD"]})

ldap_provider = ensure_obj(
    "providers/ldap/",
    "providers/ldap/",
    "name",
    os.environ["AUTHENTIK_LDAP_PROVIDER_NAME"],
    {
        "name": os.environ["AUTHENTIK_LDAP_PROVIDER_NAME"],
        "authentication_flow": auth_flow,
        "authorization_flow": auth_flow,
        "invalidation_flow": invalidation_flow,
        "base_dn": os.environ["AUTHENTIK_LDAP_BASE_DN"],
        "uid_start_number": int(os.environ["AUTHENTIK_LDAP_UID_START"]),
        "gid_start_number": int(os.environ["AUTHENTIK_LDAP_GID_START"]),
        "search_mode": os.environ.get("AUTHENTIK_LDAP_SEARCH_MODE", "direct"),
        "bind_mode": os.environ.get("AUTHENTIK_LDAP_BIND_MODE", "direct"),
        "mfa_support": False,
    },
)

api("POST", f"rbac/permissions/assigned_by_roles/{ldap_role['pk']}/assign/", json={
    "permissions": ["authentik_providers_ldap.search_full_directory"],
})

ensure_obj(
    "core/applications/",
    "core/applications/",
    "slug",
    "rag-ldap",
    {
        "name": os.environ["AUTHENTIK_LDAP_APP_NAME"],
        "slug": "rag-ldap",
        "provider": ldap_provider["pk"],
        "meta_hide": True,
    },
    patch_path="core/applications/{slug}/",
)

service_connection = None
for _ in range(60):
    docker_connections = list_all("outposts/service_connections/docker/")
    if docker_connections:
        service_connection = docker_connections[0]["pk"]
        break
    time.sleep(2)
if not service_connection:
    raise SystemExit("Authentik Docker service connection was not discovered")
default_config = api("GET", "outposts/instances/default_settings/").get("config", {})
default_config.update({
    "authentik_host": "http://authentik-server:9000",
    "authentik_host_browser": os.environ["AUTHENTIK_PUBLIC_URL"],
    "authentik_host_insecure": True,
    # Its own network, which publishes on 127.0.0.1 only (the compose file's
    # `ldap`; security-review-2026-10-07.md SC-73).
    "docker_network": "ragstack_ldap",
    "docker_map_ports": True,
    "container_image": os.environ["AUTHENTIK_OUTPOST_IMAGE"],
})

outpost_payload = {
    "name": os.environ["AUTHENTIK_LDAP_OUTPOST_NAME"],
    "type": "ldap",
    "providers": [ldap_provider["pk"]],
    "service_connection": service_connection,
    "config": default_config,
}
outpost = find_one("outposts/instances/", "name", os.environ["AUTHENTIK_LDAP_OUTPOST_NAME"])
if outpost:
    api("PATCH", f"outposts/instances/{outpost['pk']}/", json=outpost_payload)
else:
    api("POST", "outposts/instances/", json=outpost_payload)

print(json.dumps({
    "issuer": os.environ["AUTHENTIK_PUBLIC_URL"].rstrip("/") + f"/application/o/{SLUG}/",
    "client_id": os.environ["OIDC_CLIENT_ID"],
    "client_secret": "<redacted>",
    "redirect_url": redirect_url,
    "admin_group": admin_group["name"],
    "user_group": user_group["name"],
    "bootstrap_admin": bootstrap_admin["username"],
    "ldap_bind_dn": f"cn={os.environ['AUTHENTIK_LDAP_BIND_USERNAME']},ou=users,{os.environ['AUTHENTIK_LDAP_BASE_DN']}",
}, indent=2))
