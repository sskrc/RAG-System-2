#!/usr/bin/env python3
"""fm-audio: the WASM engines of the FM music viewer, built from upstream
sources that are pinned and checked, and what is shown and checked about them
(fm-music-viewer-2026-11-14.md 3.4, fm-music-viewer-f0-2026-11-14.md, docs/fm-audio.md).

The one source of truth is apps/fm-audio/engines.json: the toolchain, every
upstream (repository, commit, tarball sha256, license and its text, copyright,
patches), every engine (which upstreams it holds, what it builds) and every sample
(data of our own that goes with the engines: the rhythm ROM image, CC0). From it:

  fm_audio.py fetch [ID ...]      the upstream tarballs of the engines (all), into
                                  apps/fm-audio/.cache/upstream: downloaded only if not
                                  there, and checked (sha256, the commit the archive
                                  names, the license text) before anything unpacks them
  fm_audio.py pin ID --commit C   pin an upstream at commit C: its tarball's sha256 and
                                  license text, written into engines.json
  fm_audio.py plan ID ...         the build plan the container reads (tab-separated)
  fm_audio.py notices [--check]   THIRD_PARTY_NOTICES.txt and notices.json (the data
                                  of the viewer's license panel) from engines.json
  fm_audio.py assemble --build DIR  the bundle (public/libs/fm-audio) and the source
                                  bundle (apps/fm-audio/sources) from what the build made
  fm_audio.py check [ID ...] [--bundle D] [--sources D]
                                  every guard below, on engines.json and, when they
                                  exist, the bundle and the source bundle. With ids, the
                                  bundle of a partial build (build.sh ID ...): only
                                  those engines are asked for

What `check` holds (exit status 1 on any):
  1  engines.json: every upstream has a 40-hex commit, the tarball URL of that
     commit, a sha256, its license text in apps/fm-audio/licenses (the same bytes as
     the sha256 says) that holds the copyright line (an upstream whose license text is
     the GPL's or the LGPL's holds no holder's line: its row says copyright_in_license
     false, and `copyright` names the holders as the sources write them), an allowed license; every engine
     has its files and holds upstreams that exist; every sample has its file, the
     script that makes it and its license text, each with the sha256 the row says,
     an allowed license, and engines that exist; the toolchain is pinned
  2  the bundle lists every file with its sha256 and holds nothing else; each engine
     of engines.json is in it, with the upstreams and license it says
  3  the notices in the repo and in the bundle are what engines.json makes
  4  no script of the bundle builds code from a string (eval, new Function)
  5  no WASM holds a ROM table that is not ours (engines.json "rom_signatures"); the
     sample data we made ourselves (engines.json "samples": the rhythm ROM image, CC0)
     is in the bundle as its row says, and nothing else is in samples/
  6  the source bundle holds every upstream tarball the engines name (the sha256 and the
     commit the archive names), the engine directories, the patches, and the samples with
     the scripts that make them and their license texts, each as its
     index says, and nothing else; and the inputs digest of each engine, worked out
     from it, is the one the bundle was built with. The source bundle is laid out as
     the repository is (apps/fm-audio, scripts/fm-audio): unpacked anywhere, its
     scripts/fm-audio/build.sh builds it again
  7  the build scripts keep the container isolated (no network, read-only root, one
     writable directory, the sources read-only) and check every sha256 before they
     unpack or patch
"""
import argparse
import gzip
import hashlib
import json
import os
import re
import shlex
import shutil
import stat
import sys
import tarfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
APP = REPO / "apps/fm-audio"
ENGINES_JSON = APP / "engines.json"
CACHE = APP / ".cache/upstream"
BUNDLE = REPO / "apps/frontend-web/public/libs/fm-audio"
SOURCES = APP / "sources"
TOOLS = REPO / "scripts/fm-audio"
NOTICES_TXT = APP / "THIRD_PARTY_NOTICES.txt"
NOTICES_JSON = APP / "notices.json"
BUNDLE_INDEX = "bundle.json"
SOURCES_INDEX = "SOURCES.json"
# Licenses the viewer does not take in, whoever asks (fm-music-viewer-2026-11-14.md 3.4 and 10.1:
# GPL-family is allowed; non-commercial terms are not, and AGPL was left out).
DENIED_LICENSES = {
    "CC-BY-NC-4.0", "CC-BY-NC-SA-4.0", "CC-BY-NC-ND-4.0", "AGPL-3.0-only", "AGPL-3.0-or-later",
}
HEX40 = re.compile(r"^[0-9a-f]{40}$")
HEX64 = re.compile(r"^[0-9a-f]{64}$")
ID = re.compile(r"^[a-z0-9][a-z0-9-]*$")
# A file name in the bundle: no directory climbing, no hidden file.
FILE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
EVAL_USE = re.compile(rb"\beval\s*\(|\bnew\s+Function\b|\bFunction\s*\(\s*['\"`]")
ROLES = {"engine", "probe"}
# What scripts/assets-dist.py unpack leaves in a bundle's directory: not part of the bundle.
UNPACK_MARKER = ".bundle-sha256"
# The source bundle is laid out as the repository is, so that what it unpacks to is a tree
# its own scripts/fm-audio/build.sh builds.
SRC_APPS = "apps/fm-audio"
SRC_TOOLS = "scripts/fm-audio"
TOOL_FILES = ("fm_audio.py", "build.sh", "build-in-container.sh")
# Where a download may come from, and how much of it is taken (a tarball of an upstream is
# a few MB; a license text is a few KB).
# The source bundle, offered for download by every node that serves the bundle (docs/fm-audio.md "ソースの提供")
SOURCE_OFFER_ASSET = "fm-audio-sources.tar.gz"
SOURCE_OFFER_PATH = "/libs/fm-audio-sources.tar.gz"
DOWNLOAD_HOSTS = {"github.com", "codeload.github.com", "objects.githubusercontent.com"}
DOWNLOAD_MAX_BYTES = 128 * 1024 * 1024  # Furnace's tarball (its sources hold the emulators it uses) is 79 MB
DOWNLOAD_MAX_SECONDS = 300
LICENSE_MAX_BYTES = 1024 * 1024


class Problem(Exception):
    pass


def log(message):
    print(f"[fm-audio] {message}", file=sys.stderr, flush=True)


def sha256_of(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def load_engines(path=ENGINES_JSON):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def spdx_tokens(expression):
    return {t for t in re.split(r"[\s()]+", expression) if t and t not in ("AND", "OR", "WITH")}


# ------------------------------------------------------------ engines.json

def engine_dir_files(engine_id, apps_dir, shared_dirs=()):
    """Every file under the engine's own directory, and under the directories it shares with other engines
    (engines.json "shared_dirs": the ymfm host and the common wrapper code of apps/fm-audio/common), as paths relative to
    apps/fm-audio. A file the engine builds from belongs to its inputs, wherever it lies."""
    files = set()
    for name in (engine_id, *shared_dirs):
        base = Path(apps_dir) / name
        files.update(p.relative_to(apps_dir).as_posix() for p in base.rglob("*") if p.is_file())
    return sorted(files)


def provenance_ok(row):
    """A provenance row: ja and en, each a list of sentences, the same number of them."""
    sentences = [row.get(lang) for lang in ("ja", "en")] if isinstance(row, dict) else []
    return isinstance(row, dict) and sorted(row) == ["en", "ja"] and all(
        isinstance(lines, list) and bool(lines) and all(isinstance(line, str) and line.strip() for line in lines) for lines in sentences
    ) and len(sentences[0]) == len(sentences[1])


def provenance_applies(up, engines):
    """Whether an upstream's provenance is shown for these engines: all of them, or the ones its provenance_engines names."""
    names = up.get("provenance_engines")
    return "provenance" in up and (names is None or any(e["id"] in names for e in engines))


def is_vendored(up):
    """An upstream that is one file of a repository, kept in this one as it is (engines.json "vendored"), not a tarball of the whole commit:
    what else the repository holds is not wanted (the kss-drivers repository holds five drivers more than the one the bundle may carry)."""
    return "vendored" in up


def check_vendored(where, up, apps_dir):
    """The problems of a vendored upstream's row: the file is where it says, is the bytes it says, and the license text it is held to is
    named with where it was read (a license that lies outside the file: a web page, not a LICENSE file of a tarball)."""
    problems = []

    def need(condition, message):
        if not condition:
            problems.append(message)
        return condition

    row = up["vendored"]
    for key in ("tarball_url", "sha256", "license_file", "patches"):
        need(key not in up, f"{where}: vendored の上流に {key} は置きません (1 ファイルをそのまま持つ行です)")
    rel = str(row.get("path", ""))
    path = Path(apps_dir) / rel
    if need(rel and ".." not in rel and not rel.startswith("/") and path.is_file(), f"{where}: vendored.path のファイルがありません ({rel})"):
        need(sha256_of(path) == row.get("sha256"), f"{where}: vendored のファイルの sha256 が vendored.sha256 と違います")
        need(path.stat().st_size == row.get("size"), f"{where}: vendored のファイルの大きさが vendored.size と違います")
    need(HEX64.match(str(row.get("sha256", ""))), f"{where}: vendored.sha256 は 64 桁の 16 進")
    need(isinstance(row.get("member"), str) and row["member"], f"{where}: vendored.member (元の repo の中のファイルの位置) がありません")
    need(HEX64.match(str(row.get("tarball_sha256", ""))), f"{where}: vendored.tarball_sha256 (取り出した commit の tarball の sha256。記録) は 64 桁の 16 進")
    source = up.get("license_source", {})
    need(isinstance(source, dict) and re.fullmatch(r"https://\S+", str(source.get("url", ""))) is not None,
         f"{where}: license_source.url (ライセンス文を読んだページ) は https の URL")
    need(isinstance(source, dict) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(source.get("retrieved", ""))) is not None,
         f"{where}: license_source.retrieved (読んだ日) は YYYY-MM-DD")
    return problems


def check_engines(data, apps_dir=APP):
    """The problems of engines.json (guard 1)."""
    apps_dir = Path(apps_dir)
    problems = []

    def need(condition, message):
        if not condition:
            problems.append(message)
        return condition

    if not need(data.get("version") == 1, "version は 1 です"):
        return problems
    tool = data.get("toolchain", {})
    need(re.fullmatch(r"\d+\.\d+\.\d+", str(tool.get("emscripten", ""))), "toolchain.emscripten は版 (4.0.10 の形)")
    need(re.fullmatch(r"[A-Za-z0-9./_-]+@sha256:[0-9a-f]{64}", str(tool.get("image", ""))), "toolchain.image は @sha256: で固定したイメージ")
    flags = tool.get("flags", [])
    need(isinstance(flags, list) and all(isinstance(f, str) for f in flags), "toolchain.flags は文字列の配列")
    need("-sDYNAMIC_EXECUTION=0" in flags, "toolchain.flags に -sDYNAMIC_EXECUTION=0 が要ります (eval を出さない)")
    need(any(f.startswith("-sMAXIMUM_MEMORY=") for f in flags), "toolchain.flags に -sMAXIMUM_MEMORY= が要ります (メモリの上限)")
    runtime = tool.get("runtime", {})
    need(isinstance(runtime, dict) and bool(runtime), "toolchain.runtime がありません (成果物に入る Emscripten の実行時の部品の表示)")
    license_names = {}
    for rid, part in (runtime.items() if isinstance(runtime, dict) else []):
        where = f"runtime {rid}"
        need(ID.match(rid), f"{where}: 名前は小文字・数字・- だけ")
        for key in ("name", "license", "copyright", "image_path", "covers"):
            need(isinstance(part.get(key), str) and part[key], f"{where}: {key} がありません")
        need(str(part.get("image_path", "")).startswith("/emsdk/") and ".." not in str(part.get("image_path", "")), f"{where}: image_path はイメージの /emsdk/ の下のライセンス文の位置")
        for token in spdx_tokens(str(part.get("license", ""))):
            need(token not in DENIED_LICENSES, f"{where}: ライセンス {token} は取り込まない決めです")
        rel = str(part.get("license_path", ""))
        license_file = apps_dir / rel
        if need(rel.startswith("licenses/") and ".." not in rel and license_file.is_file(), f"{where}: license_path のライセンス文がありません ({rel})"):
            need(sha256_of(license_file) == part.get("license_sha256"), f"{where}: ライセンス文の sha256 が license_sha256 と違います")
            need(part.get("copyright", "") in license_file.read_text(encoding="utf-8", errors="replace"), f"{where}: ライセンス文に著作権表示の行がありません")
        need(HEX64.match(str(part.get("license_sha256", ""))), f"{where}: license_sha256 は 64 桁の 16 進")
        license_names.setdefault(Path(rel).name, []).append(where)
    for signature in data.get("rom_signatures", []):
        need(isinstance(signature.get("name"), str) and re.fullmatch(r"([0-9a-f]{2}){16,}", str(signature.get("hex", ""))),
             f"rom_signatures の行は name と 16 バイト以上の hex: {signature}")
    offer = data.get("source_offer", {})
    for key in ("repo", "asset", "manifest", "path"):
        need(isinstance(offer.get(key), str) and offer[key], f"source_offer.{key} がありません")
    # The offer is a file of the same origin as the bundle, at a fixed place (the setup puts it beside the bundle:
    # fm-audio-assets.manifest.json's files row); the notices and the screen point at it.
    need(offer.get("path") == SOURCE_OFFER_PATH, f"source_offer.path は {SOURCE_OFFER_PATH} です")
    need(offer.get("asset") == SOURCE_OFFER_ASSET, f"source_offer.asset は {SOURCE_OFFER_ASSET} です")

    upstreams = data.get("upstreams", {})
    for uid, up in upstreams.items():
        where = f"upstream {uid}"
        need(ID.match(uid), f"{where}: 名前は小文字・数字・- だけ")
        repo = up.get("repo", "")
        need(re.fullmatch(r"https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repo), f"{where}: repo は https://github.com/<owner>/<repo>")
        commit = up.get("commit", "")
        need(HEX40.match(commit), f"{where}: commit は 40 桁の 16 進 (ブランチ名・タグ名では固定になりません)")
        if "vendored" in up:
            problems += check_vendored(where, up, apps_dir)
        else:
            need(up.get("tarball_url") == f"{repo}/archive/{commit}.tar.gz", f"{where}: tarball_url は repo と commit から決まる {repo}/archive/{commit}.tar.gz")
            need(HEX64.match(up.get("sha256", "")), f"{where}: sha256 は 64 桁の 16 進")
            if "trimmed" in up:
                trimmed = up["trimmed"]
                need(isinstance(trimmed, dict) and HEX64.match(str(trimmed.get("original_sha256", ""))) and trimmed.get("original_sha256") != up.get("sha256"),
                     f"{where}: trimmed.original_sha256 は元の tarball の 64 桁の 16 進 (削った tarball の sha256 とは別)")
                need(isinstance(trimmed, dict) and isinstance(trimmed.get("remove"), list) and bool(trimmed["remove"])
                     and all(isinstance(r, str) and re.fullmatch(r"[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*", r) and ".." not in r.split("/") for r in trimmed["remove"]),
                     f"{where}: trimmed.remove は tarball の最上位の下の相対の道の、空でない配列です")
                need(isinstance(trimmed, dict) and provenance_ok(trimmed.get("reason")), f"{where}: trimmed.reason は ja と en の、同じ数の、空でない文の配列です")
        license_id = up.get("license", "")
        need(bool(license_id), f"{where}: license (SPDX) がありません")
        for token in spdx_tokens(license_id):
            need(token not in DENIED_LICENSES, f"{where}: ライセンス {token} は取り込まない決めです")
        need(bool(up.get("copyright")), f"{where}: copyright (著作権表示) がありません")
        license_rel = up.get("license_path", "")
        license_file = apps_dir / license_rel
        if need(license_rel.startswith("licenses/") and ".." not in license_rel and license_file.is_file(), f"{where}: license_path のライセンス文がありません ({license_rel})"):
            need(sha256_of(license_file) == up.get("license_sha256"), f"{where}: ライセンス文の sha256 が license_sha256 と違います")
            # A license text that is the GPL's or the LGPL's has no holder in it (the FSF's line is the text's own): an upstream whose
            # holders are in its source files says so with copyright_in_license false, and `copyright` names them as they are written there.
            need(up.get("copyright_in_license") is False or up.get("copyright", "") in license_file.read_text(encoding="utf-8", errors="replace"),
                 f"{where}: ライセンス文に著作権表示の行がありません")
        need(up.get("copyright_in_license", True) in (True, False), f"{where}: copyright_in_license は true か false です")
        if "vendored" not in up:
            need(bool(up.get("license_file")), f"{where}: license_file (tarball の中のライセンス文の位置) がありません")
        license_names.setdefault(Path(license_rel).name, []).append(where)
        if "provenance" in up:
            need(provenance_ok(up["provenance"]), f"{where}: provenance は ja と en の、同じ数の、空でない文の配列です")
        if "provenance_engines" in up:
            names = up["provenance_engines"]
            need(isinstance(names, list) and bool(names) and all(
                name in {e.get("id") for e in data.get("engines", []) if uid in e.get("upstreams", [])} for name in names),
                f"{where}: provenance_engines は、この上流を含むエンジンの id の空でない配列です")
        for patch in up.get("patches", []):
            patch_file = apps_dir / patch.get("path", "")
            if need(str(patch.get("path", "")).startswith("patches/") and ".." not in patch["path"] and patch_file.is_file(), f"{where}: パッチがありません {patch}"):
                need(sha256_of(patch_file) == patch.get("sha256"), f"{where}: パッチの sha256 が違います {patch['path']}")

    problems += check_samples(data, apps_dir, license_names, {e.get("id") for e in data.get("engines", [])})
    for name, owners in license_names.items():
        need(len(owners) == 1, f"ライセンス文の名前 {name} が重なっています: {owners}")
    seen = set()
    for engine in data.get("engines", []):
        eid = engine.get("id", "")
        where = f"engine {eid}"
        need(ID.match(eid) and eid not in seen, f"{where}: id が不正か重複しています")
        seen.add(eid)
        need(engine.get("role") in ROLES, f"{where}: role は {sorted(ROLES)}")
        need(bool(engine.get("title")), f"{where}: title がありません")
        if "provenance" in engine:
            need(provenance_ok(engine["provenance"]), f"{where}: provenance は ja と en の、同じ数の、空でない文の配列です")
        held = engine.get("upstreams", [])
        need(bool(held) and all(u in upstreams for u in held), f"{where}: upstreams が空か、表にない名前を含みます")
        expression = engine.get("license_expression", "")
        need(bool(expression), f"{where}: license_expression がありません")
        tokens = spdx_tokens(expression)
        for uid in held:
            if uid in upstreams:
                need(spdx_tokens(upstreams[uid].get("license", "")) <= tokens, f"{where}: license_expression に {uid} のライセンス ({upstreams[uid].get('license')}) がありません")
        for token in tokens:
            need(token not in DENIED_LICENSES, f"{where}: ライセンス {token} は取り込まない決めです")
        outputs, assets = engine.get("outputs", []), engine.get("assets", [])
        need(bool(outputs) and engine.get("wasm") in outputs, f"{where}: wasm は outputs の 1 つ")
        for name in outputs + assets:
            need(isinstance(name, str) and FILE_NAME.match(name), f"{where}: ファイル名が不正です {name!r}")
        need(len(set(outputs + assets)) == len(outputs + assets), f"{where}: outputs と assets に同じ名前があります")
        shared = engine.get("shared_dirs", [])
        need(isinstance(shared, list) and all(isinstance(d, str) and ID.match(d) and d != eid and (apps_dir / d).is_dir() for d in shared),
             f"{where}: shared_dirs は apps/fm-audio の下にあるディレクトリ名の配列です (自分のディレクトリは入れません)")
        engine_files = {p for p in engine_dir_files(eid, apps_dir, shared if isinstance(shared, list) else ())} if (apps_dir / eid).is_dir() else set()
        need(bool(engine_files), f"{where}: apps/fm-audio/{eid}/ がありません")
        need(f"{eid}/build.sh" in engine_files, f"{where}: {eid}/build.sh がありません")
        for name in assets:
            need(f"{eid}/{name}" in engine_files, f"{where}: assets の {name} が {eid}/ にありません")
    return problems


# The sample data of our own (the rhythm ROM image): not code of an upstream, so not in "upstreams"; a row of
# "samples" says what it is, who may use it (the license: CC0), the script that makes it and the engines it is
# for. The files live under apps/fm-audio (rhythm/), the license text under licenses/.
SAMPLE_KEYS = ("id", "title", "license", "copyright", "license_path", "license_sha256", "path", "sha256", "size", "generator",
               "generator_sha256", "bundle_path", "used_by")


def inside(apps_dir, rel):
    """The file a row names, if the name stays inside apps/fm-audio; None if it leaves or is not a file."""
    if not isinstance(rel, str) or not rel or rel.startswith("/") or ".." in Path(rel).parts:
        return None
    path = (Path(apps_dir) / rel).resolve()
    try:
        path.relative_to(Path(apps_dir).resolve())
    except ValueError:
        return None
    return path if path.is_file() else None


def check_samples(data, apps_dir, license_names, engine_ids):
    """The problems of the rows of "samples" (guard 1)."""
    problems, seen_ids, seen_bundle = [], set(), set()

    def need(condition, message):
        if not condition:
            problems.append(message)
        return condition

    samples = data.get("samples", [])
    if not need(isinstance(samples, list), "samples は配列です"):
        return problems
    for row in samples:
        sid = row.get("id", "") if isinstance(row, dict) else ""
        where = f"sample {sid}"
        if not need(isinstance(row, dict) and ID.match(str(sid)) and sid not in seen_ids, f"{where}: id が不正か重複しています"):
            continue
        seen_ids.add(sid)
        for key in SAMPLE_KEYS:
            need(key in row, f"{where}: {key} がありません")
        for key in ("title", "copyright"):
            need(isinstance(row.get(key), str) and row[key], f"{where}: {key} がありません")
        need(bool(row.get("license")), f"{where}: license (SPDX) がありません")
        for token in spdx_tokens(str(row.get("license", ""))):
            need(token not in DENIED_LICENSES, f"{where}: license {token} は取り込まない決めです")
        license_rel = str(row.get("license_path", ""))
        license_file = inside(apps_dir, license_rel)
        if need(license_rel.startswith("licenses/") and license_file is not None, f"{where}: license_path のライセンス文がありません ({license_rel})"):
            need(sha256_of(license_file) == row.get("license_sha256"), f"{where}: license_sha256 がライセンス文の sha256 と違います")
            license_names.setdefault(Path(license_rel).name, []).append(where)
        need(HEX64.match(str(row.get("license_sha256", ""))), f"{where}: license_sha256 は 64 桁の 16 進")
        data_file = inside(apps_dir, row.get("path"))
        if need(data_file is not None, f"{where}: path のファイルがありません ({row.get('path')})"):
            need(sha256_of(data_file) == row.get("sha256"), f"{where}: sha256 がファイルの sha256 と違います (イメージが変わりました。generator を流し直して sha256 を書きます)")
            need(data_file.stat().st_size == row.get("size"), f"{where}: size がファイルの大きさと違います")
        need(HEX64.match(str(row.get("sha256", ""))), f"{where}: sha256 は 64 桁の 16 進")
        generator = inside(apps_dir, row.get("generator"))
        if need(generator is not None, f"{where}: generator のファイルがありません ({row.get('generator')})"):
            need(sha256_of(generator) == row.get("generator_sha256"), f"{where}: generator_sha256 が generator の sha256 と違います (作り方が変わりました)")
        need(HEX64.match(str(row.get("generator_sha256", ""))), f"{where}: generator_sha256 は 64 桁の 16 進")
        bundle_path = str(row.get("bundle_path", ""))
        need(re.fullmatch(r"samples/[A-Za-z0-9][A-Za-z0-9._-]*", bundle_path) is not None and bundle_path not in seen_bundle,
             f"{where}: bundle_path は samples/<ファイル名> で、ほかの行と重なりません ({bundle_path})")
        seen_bundle.add(bundle_path)
        used_by = row.get("used_by")
        need(isinstance(used_by, list) and bool(used_by) and all(u in engine_ids for u in used_by), f"{where}: used_by が空か、engines にない名前を含みます")
    return problems


def toolchain_line(data):
    tool = data["toolchain"]
    return f"toolchain\t{tool['emscripten']}\t{tool['image']}\t{' '.join(tool['flags'])}"


def engine_inputs(data, engine, apps_dir=APP, tools_dir=TOOLS):
    """The lines an engine's inputs digest is made of: the toolchain, the script that
    runs the build in the container (it decides the bytes: the work directory, the
    cache), the upstream tarballs and patches it holds, and its own directory."""
    lines = [toolchain_line(data), f"script\tbuild-in-container.sh\t{sha256_of(Path(tools_dir) / 'build-in-container.sh')}"]
    for uid in sorted(engine["upstreams"]):
        up = data["upstreams"][uid]
        lines.append(f"upstream\t{uid}\t{up['commit']}\t{up['vendored']['sha256'] if is_vendored(up) else up['sha256']}")
        for patch in up.get("patches", []):
            lines.append(f"patch\t{patch['path']}\t{patch['sha256']}")
    for rel in engine_dir_files(engine["id"], apps_dir, engine.get("shared_dirs", ())):
        lines.append(f"file\t{rel}\t{sha256_of(Path(apps_dir) / rel)}")
    return lines


def inputs_digest(data, engine, apps_dir=APP, tools_dir=TOOLS):
    return sha256_bytes(("\n".join(engine_inputs(data, engine, apps_dir, tools_dir)) + "\n").encode())


# ------------------------------------------------------------ upstream tarballs

def tarball_commit(path):
    """The commit a git-archive tarball names in its global pax header."""
    with tarfile.open(path) as tar:
        first = tar.next()
        return (first.pax_headers or {}).get("comment") if first else None


def tarball_member(path, name, limit=LICENSE_MAX_BYTES):
    """One member of a tarball, read (not extracted), under its top directory. A member
    larger than `limit` is refused: a license text is a few KB."""
    with tarfile.open(path) as tar:
        for member in tar:
            parts = member.name.split("/", 1)
            if member.isfile() and len(parts) == 2 and parts[1] == name:
                if member.size > limit:
                    raise Problem(f"{name} が {limit} バイトより大きい ({member.size}) ライセンス文は読みません")
                return tar.extractfile(member).read(limit)
    return None


def verify_tarball(path, uid, up, apps_dir=APP):
    """Raise Problem unless the tarball is the one engines.json pins."""
    if sha256_of(path) != up["sha256"]:
        raise Problem(f"{uid}: tarball の sha256 が engines.json と違います ({path})")
    commit = tarball_commit(path)
    if commit != up["commit"]:
        raise Problem(f"{uid}: tarball が名乗るコミット ({commit}) が engines.json の commit と違います")
    text = tarball_member(path, up["license_file"])
    if text is None:
        raise Problem(f"{uid}: tarball に {up['license_file']} がありません")
    if sha256_bytes(text) != up["license_sha256"]:
        raise Problem(f"{uid}: tarball のライセンス文が apps/fm-audio/{up['license_path']} と違います")
    removed = {tuple(r.split("/")) for r in up.get("trimmed", {}).get("remove", [])}
    if removed:
        with tarfile.open(path) as tar:
            for member in tar:
                if tuple(member.name.split("/")[1:]) in removed:
                    raise Problem(f"{uid}: 削ったはずの {member.name} が tarball に入っています")


def trim_tarball(source, out, remove):
    """A copy of a git-archive tarball without the members named in `remove` (paths under its top
    directory): the same members in the same order with the same names, modes, owners and times, the same
    global pax header (the commit), and a gzip with no name and time 0, so the same input gives the same
    bytes. Returns how many members went."""
    removed = {tuple(r.split("/")) for r in remove}
    gone = 0
    with tarfile.open(source) as reader, open(out, "wb") as raw:
        with gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0, compresslevel=9) as packed:
            with tarfile.open(fileobj=packed, mode="w", format=tarfile.PAX_FORMAT, pax_headers=dict(reader.pax_headers or {})) as writer:
                for member in reader:
                    if tuple(member.name.split("/")[1:]) in removed:
                        gone += 1
                        continue
                    member.pax_headers = {}
                    writer.addfile(member, reader.extractfile(member) if member.isfile() else None)
    if gone != len(removed):
        raise Problem(f"削る {sorted(removed)} のうち {len(removed) - gone} 件が tarball にありません")
    return gone


def download_pinned(uid, up, partial, apps_dir=APP):
    """Download an upstream's tarball to `partial` and make it the pinned one: for a trimmed row, the
    original is checked against trimmed.original_sha256 and cut down (the pin's sha256 is the cut one's)."""
    download(up["tarball_url"], partial)
    if "trimmed" in up:
        original = partial.with_name(partial.name + ".original")
        partial.rename(original)
        try:
            if sha256_of(original) != up["trimmed"]["original_sha256"]:
                raise Problem(f"{uid}: 元の tarball の sha256 が engines.json の trimmed.original_sha256 と違います")
            trim_tarball(original, partial, up["trimmed"]["remove"])
        finally:
            original.unlink(missing_ok=True)


def tarball_name(uid, up):
    return f"{uid}-{up['commit'][:12]}.tar.gz"


class SafeRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect goes on only to https and a host of DOWNLOAD_HOSTS (github.com sends an
    archive on to codeload.github.com)."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        check_download_url(urllib.parse.urljoin(req.full_url, newurl))
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def check_download_url(url):
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme != "https" or parsed.hostname not in DOWNLOAD_HOSTS or parsed.username or parsed.port not in (None, 443):
        raise Problem(f"取りに行くのは https の {sorted(DOWNLOAD_HOSTS)} だけです: {url}")


def download(url, out, opener=None, max_bytes=DOWNLOAD_MAX_BYTES, max_seconds=DOWNLOAD_MAX_SECONDS):
    check_download_url(url)
    log(f"ダウンロード中: {url}")
    opener = opener or urllib.request.build_opener(SafeRedirect)
    request = urllib.request.Request(url, headers={"User-Agent": "fm-audio-build"})
    started, size = time.monotonic(), 0
    with opener.open(request, timeout=30) as response, open(out, "wb") as handle:
        check_download_url(response.geturl())
        while True:
            chunk = response.read(1 << 20)
            if not chunk:
                break
            size += len(chunk)
            if size > max_bytes:
                raise Problem(f"{url}: {max_bytes} バイトを超えました")
            if time.monotonic() - started > max_seconds:
                raise Problem(f"{url}: {max_seconds} 秒を超えました")
            handle.write(chunk)


def fetch_upstream(uid, up, cache=CACHE, apps_dir=APP):
    """The verified tarball of an upstream: from the cache, else downloaded; only
    checked bytes are ever put under their final name."""
    cache = Path(cache)
    cache.mkdir(parents=True, exist_ok=True)
    target = cache / tarball_name(uid, up)
    if target.exists():
        try:
            verify_tarball(target, uid, up, apps_dir)
            return target
        except Problem as error:
            log(f"キャッシュを捨てます: {error}")
            target.unlink()
    partial = target.with_name(target.name + ".partial")
    partial.unlink(missing_ok=True)
    try:
        download_pinned(uid, up, partial, apps_dir)
        verify_tarball(partial, uid, up, apps_dir)
    except BaseException:
        partial.unlink(missing_ok=True)
        raise
    partial.rename(target)
    return target


def samples_for(data, engines):
    """The rows of "samples" that go with these engines (the ones a build of them carries)."""
    chosen = {e["id"] for e in engines}
    return [row for row in data.get("samples", []) if chosen & set(row["used_by"])]


def used_upstreams(data, ids=None):
    chosen = [e for e in data["engines"] if not ids or e["id"] in ids]
    if ids and len(chosen) != len(set(ids)):
        raise Problem(f"engines.json にないエンジンがあります: {sorted(set(ids) - {e['id'] for e in chosen})}")
    return chosen, sorted({u for e in chosen for u in e["upstreams"]})


def cmd_fetch(args):
    data = load_engines()
    problems = check_engines(data)
    if problems:
        raise Problem("engines.json が不正です:\n  " + "\n  ".join(problems))
    _, upstream_ids = used_upstreams(data, args.ids)
    for uid in upstream_ids:
        if not is_vendored(data["upstreams"][uid]):
            print(fetch_upstream(uid, data["upstreams"][uid]))


def cmd_pin(args):
    """Pin an upstream at a commit: fetch the tarball once, record what it is.
    The license text is saved under apps/fm-audio/licenses when it is new and
    must be named in engines.json by the maintainer (the SPDX id and the copyright line)."""
    data = load_engines()
    up = data["upstreams"].get(args.id)
    if up is None:
        raise Problem(f"engines.json に upstream {args.id} がありません (repo・license・license_file・copyright を先に書きます)")
    if is_vendored(up):
        raise Problem(f"upstream {args.id} は 1 ファイルをそのまま持つ行です (tarball は取りません)")
    if not HEX40.match(args.commit):
        raise Problem("--commit は 40 桁の 16 進です")
    up["commit"] = args.commit
    up["tarball_url"] = f"{up['repo']}/archive/{args.commit}.tar.gz"
    with_tmp = CACHE / "pin.partial"
    CACHE.mkdir(parents=True, exist_ok=True)
    with_tmp.unlink(missing_ok=True)
    try:
        download(up["tarball_url"], with_tmp)
        if tarball_commit(with_tmp) != args.commit:
            raise Problem("tarball が名乗るコミットが違います")
        text = tarball_member(with_tmp, up["license_file"])
        if text is None:
            raise Problem(f"tarball に {up['license_file']} がありません")
        if "trimmed" in up:
            up["trimmed"]["original_sha256"] = sha256_of(with_tmp)
            cut = with_tmp.with_name("pin.trimmed")
            trim_tarball(with_tmp, cut, up["trimmed"]["remove"])
            cut.replace(with_tmp)
        up["sha256"] = sha256_of(with_tmp)
        up["license_sha256"] = sha256_bytes(text)
        license_file = APP / up["license_path"]
        license_file.parent.mkdir(exist_ok=True)
        license_file.write_bytes(text)
        with_tmp.rename(CACHE / tarball_name(args.id, up))
    finally:
        with_tmp.unlink(missing_ok=True)
    ENGINES_JSON.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    log(f"{args.id}: commit {args.commit}  sha256 {up['sha256']}  license_sha256 {up['license_sha256']}")


def cmd_plan(args):
    """The build plan, one tab-separated row each, for the container's script."""
    data = load_engines()
    engines, upstream_ids = used_upstreams(data, args.ids)
    for uid in upstream_ids:
        up = data["upstreams"][uid]
        if is_vendored(up):
            continue  # its file is under /src (the engine's directory), which the engine's own build.sh reads
        print(f"upstream\t{uid}\t{tarball_name(uid, up)}\t{up['sha256']}")
        for patch in up.get("patches", []):
            print(f"patch\t{uid}\t{patch['path']}\t{patch['sha256']}")
    for rid, part in data["toolchain"]["runtime"].items():
        # Emscripten's own parts that every WASM and glue holds: the container checks that the
        # license text in its image is the one the repository carries.
        print(f"runtime\t{rid}\t{part['image_path']}\t{part['license_sha256']}")
    for engine in engines:
        print(f"engine\t{engine['id']}\t{' '.join(engine['outputs'])}")


# ------------------------------------------------------------ notices

def render_notices(data, apps_dir=APP, ids=None):
    """THIRD_PARTY_NOTICES.txt and the notices.json document, from engines.json. With
    ids, for the engines of a partial build only."""
    apps_dir = Path(apps_dir)
    offer = data["source_offer"]
    tool = data["toolchain"]
    engines = [e for e in data["engines"] if ids is None or e["id"] in ids]
    held = sorted({u for e in engines for u in e["upstreams"]})
    doc = {
        "version": 1,
        "source_offer": offer,
        "toolchain": {"emscripten": tool["emscripten"]},
        "upstreams": {},
        "samples": [],
        "runtime": {},
        "engines": [],
    }
    lines = [
        "fm-audio: サードパーティのソフトウェアの表示",
        "=" * 60,
        "",
        "この束の WASM は、下の上流のソフトウェアから RAG-System がビルドしたものです。",
        f"WASM とグルー JavaScript には、ビルドに使った Emscripten {tool['emscripten']} の実行時の部品も入ります。",
        "各ソフトウェアの著作権表示とライセンス文を、そのまま載せます。",
        "対応するソース (上流のソースの固定したコミットの tarball・RAG-System の側のパッチとラッパー・ビルドの手順) は、",
        f"この束を配ったサーバー自身が、同じオリジンの {offer['path']} ({offer['asset']}) として配ります。",
        "束と同じ版のソースの束で、誰でも、ログインなしで取れます。",
        f"リポジトリ {offer['repo']} の Release の資産 {offer['asset']} と同じバイトです (版は {offer['manifest']} が指します)。",
        "",
    ]
    for uid in held:
        up = data["upstreams"][uid]
        text = (apps_dir / up["license_path"]).read_text(encoding="utf-8")
        patches = [p["path"] for p in up.get("patches", [])]
        doc["upstreams"][uid] = {
            "name": up["name"], "repo": up["repo"], "commit": up["commit"], "license": up["license"],
            "copyright": up["copyright"], "license_text": f"licenses/{Path(up['license_path']).name}",
            "modified": bool(patches), "patches": patches,
        }
        if "trimmed" in up:
            doc["upstreams"][uid]["trimmed"] = {"original_sha256": up["trimmed"]["original_sha256"], "removed": list(up["trimmed"]["remove"]),
                                                "reason": up["trimmed"]["reason"]}
        if provenance_applies(up, engines):
            doc["upstreams"][uid]["provenance"] = up["provenance"]
            if "provenance_engines" in up:
                doc["upstreams"][uid]["provenance_engines"] = list(up["provenance_engines"])
        lines += [
            "-" * 60, up["name"], "-" * 60,
            f"プロジェクト: {up['repo']}",
            f"版: コミット {up['commit']}",
            f"ライセンス: {up['license']}",
            f"著作権: {up['copyright']}",
            "RAG-System による変更: " + ("あり (" + ", ".join(patches) + ")" if patches else "なし"),
        ]
        if "trimmed" in up:
            trimmed = up["trimmed"]
            lines += [
                f"ソースの束の tarball: 上の URL の tarball (sha256 {trimmed['original_sha256']}) から {', '.join(trimmed['remove'])} を除いたもの (sha256 {up['sha256']})。",
                *[f"  {line}" for line in trimmed["reason"]["ja"]],
                "The tarball in the source bundle is the tarball at the URL above (sha256 " + trimmed["original_sha256"] + ") without " + ", ".join(trimmed["remove"]) + " (sha256 " + up["sha256"] + ").",
                *[f"  {line}" for line in trimmed["reason"]["en"]],
            ]
        if provenance_applies(up, engines):
            lines += ["", "出どころ (事実の表示です。許諾を主張するものではありません):", *[f"  {line}" for line in up["provenance"]["ja"]],
                      "", "Provenance (a statement of facts; it claims no permission):", *[f"  {line}" for line in up["provenance"]["en"]]]
        lines += ["", text.rstrip("\n"), ""]
    for row in samples_for(data, engines):
        text = (apps_dir / row["license_path"]).read_text(encoding="utf-8")
        doc["samples"].append({
            "id": row["id"], "title": row["title"], "license": row["license"], "copyright": row["copyright"],
            "license_text": f"licenses/{Path(row['license_path']).name}", "path": row["bundle_path"], "sha256": row["sha256"],
            "generator": row["generator"], "generator_sha256": row["generator_sha256"], "used_by": list(row["used_by"]),
        })
        lines += [
            "-" * 60, row["title"], "-" * 60,
            "自作のデータです (上流のソフトウェアではありません)。実機の ROM のバイトは入っていません。",
            f"説明: {row['description']}",
            f"ファイル: {row['bundle_path']} ({row['size']} バイト、sha256 {row['sha256']})",
            f"作り方: {row['generator']} (sha256 {row['generator_sha256']})。標準ライブラリだけで、同じ入力から同じバイトを作ります。",
            f"ライセンス: {row['license']}",
            f"著作権: {row['copyright']}",
            "", text.rstrip("\n"), "",
        ]
    lines += ["=" * 60, f"Emscripten {tool['emscripten']} の実行時の部品", "=" * 60, "",
              "どの WASM にも、次の部品の一部が入ります (入るかどうかを個別には確かめず、入るものとして載せます)。",
              "ライセンス文は、ビルドに使ったイメージのファイルそのものです。", ""]
    for rid, part in tool["runtime"].items():
        text = (apps_dir / part["license_path"]).read_text(encoding="utf-8")
        doc["runtime"][rid] = {
            "name": part["name"], "license": part["license"], "copyright": part["copyright"],
            "license_text": f"licenses/{Path(part['license_path']).name}", "covers": part["covers"],
        }
        lines += [
            "-" * 60, part["name"], "-" * 60,
            f"入るもの: {part['covers']}",
            f"ライセンス: {part['license']}",
            f"著作権: {part['copyright']}",
            f"ライセンス文の出どころ: Emscripten のイメージの {part['image_path']}",
            "", text.rstrip("\n"), "",
        ]
    lines += ["=" * 60, "WASM ごとの内訳", "=" * 60, ""]
    for engine in engines:
        doc["engines"].append({
            "id": engine["id"], "title": engine["title"], "role": engine["role"],
            "license_expression": engine["license_expression"], "upstreams": list(engine["upstreams"]),
            "modified": any(data["upstreams"][u].get("patches") for u in engine["upstreams"]),
            **({"provenance": engine["provenance"]} if "provenance" in engine else {}),
        })
        lines += [
            f"{engine['id']}: {engine['title']}",
            f"  ライセンス: {engine['license_expression']}",
            f"  含む上流: {', '.join(engine['upstreams'])}",
            "  RAG-System のラッパー (C/C++) と JavaScript、Emscripten の実行時の部品 (上の節) を含む。",
        ]
        if "provenance" in engine:
            lines += ["  出どころ (事実の表示です。許諾を主張するものではありません):", *[f"    {line}" for line in engine["provenance"]["ja"]],
                      "  Provenance (a statement of facts; it claims no permission):", *[f"    {line}" for line in engine["provenance"]["en"]]]
        lines += [""]
    return "\n".join(lines).rstrip("\n") + "\n", doc


def notices_json_text(doc):
    return json.dumps(doc, indent=2, ensure_ascii=False) + "\n"


def cmd_notices(args):
    data = load_engines()
    text, doc = render_notices(data)
    wanted = {NOTICES_TXT: text, NOTICES_JSON: notices_json_text(doc)}
    if args.check:
        stale = [p.name for p, want in wanted.items() if not p.exists() or p.read_text(encoding="utf-8") != want]
        if stale:
            raise Problem(f"{', '.join(stale)} が engines.json から作ったものと違います: scripts/fm-audio/fm_audio.py notices")
        print("OK notices")
        return
    for path, want in wanted.items():
        path.write_text(want, encoding="utf-8")
        log(f"{path.relative_to(REPO)} を書きました")


# ------------------------------------------------------------ assemble

def file_entry(path):
    return {"sha256": sha256_of(path), "size": Path(path).stat().st_size}


def tree_files(base):
    return sorted(p.relative_to(base).as_posix() for p in Path(base).rglob("*") if p.is_file())


def reset_dir(path):
    path = Path(path)
    if path.is_symlink() or (path.exists() and not path.is_dir()):
        raise Problem(f"{path} はディレクトリではありません")
    shutil.rmtree(path, ignore_errors=True)
    path.mkdir(parents=True)


def reject_links(build_dir):
    """Nothing in what the build made is a link or a special file: the build may write
    anything under its output directory, and a link to a file of the host would be
    copied into the bundle that is served."""
    base = Path(build_dir)
    if base.is_symlink() or not base.is_dir():
        raise Problem(f"ビルドの出力 {base} がディレクトリではありません")
    for dirpath, dirnames, filenames in os.walk(base, followlinks=False):
        for name in dirnames + filenames:
            path = Path(dirpath) / name
            mode = os.lstat(path).st_mode
            if stat.S_ISLNK(mode):
                raise Problem(f"ビルドの出力にシンボリックリンクがあります: {path}")
            if not (stat.S_ISREG(mode) or stat.S_ISDIR(mode)):
                raise Problem(f"ビルドの出力に通常のファイルでもディレクトリでもないものがあります: {path}")


def license_files(data, upstream_ids, samples=()):
    """The license texts (paths under apps/fm-audio) of these upstreams, of the runtime parts and of these samples."""
    rels = [data["upstreams"][u]["license_path"] for u in upstream_ids]
    return rels + [part["license_path"] for part in data["toolchain"]["runtime"].values()] + [row["license_path"] for row in samples]


def copy_file(source, target):
    target = Path(target)
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, target)


def assemble(data, build_dir, bundle_dir, sources_dir, cache=CACHE, apps_dir=APP, tools_dir=TOOLS, ids=None):
    """Put what the build made, and what goes with it, into the bundle and the
    source bundle, with an index of each. Both directories are made anew. With ids,
    only those engines (a partial build)."""
    apps_dir, build_dir, tools_dir = Path(apps_dir), Path(build_dir), Path(tools_dir)
    problems = check_engines(data, apps_dir)
    if problems:
        raise Problem("engines.json が不正です:\n  " + "\n  ".join(problems))
    engines, upstream_ids = used_upstreams(data, ids)
    reject_links(build_dir)
    info = json.loads((build_dir / "build-info.json").read_text())
    if data["toolchain"]["emscripten"] not in info.get("emcc", ""):
        raise Problem(f"ビルドした emcc ({info.get('emcc')}) が engines.json の {data['toolchain']['emscripten']} と違います")
    chosen = {e["id"] for e in engines}

    # ---- bundle
    reset_dir(bundle_dir)
    bundle = Path(bundle_dir)
    engine_rows = []
    for engine in engines:
        eid = engine["id"]
        for name in engine["outputs"]:
            source = build_dir / eid / name
            if not source.is_file():
                raise Problem(f"{eid}: ビルドの成果物 {name} がありません ({source})")
            copy_file(source, bundle / "engines" / eid / name)
        for name in engine["assets"]:
            copy_file(apps_dir / eid / name, bundle / "engines" / eid / name)
    chosen_samples = samples_for(data, engines)
    for row in chosen_samples:
        copy_file(apps_dir / row["path"], bundle / row["bundle_path"])
    for rel in license_files(data, upstream_ids, chosen_samples):
        copy_file(apps_dir / rel, bundle / "licenses" / Path(rel).name)
    text, doc = render_notices(data, apps_dir, chosen)
    (bundle / "THIRD_PARTY_NOTICES.txt").write_text(text, encoding="utf-8")
    (bundle / "notices.json").write_text(notices_json_text(doc), encoding="utf-8")
    for engine in engines:
        eid = engine["id"]
        engine_rows.append({
            "id": eid, "role": engine["role"], "wasm": engine["wasm"],
            "files": {name: file_entry(bundle / "engines" / eid / name) for name in engine["outputs"] + engine["assets"]},
            "upstreams": {u: {"commit": data["upstreams"][u]["commit"], "license": data["upstreams"][u]["license"]} for u in engine["upstreams"]},
            "license_expression": engine["license_expression"],
            "inputs_digest": inputs_digest(data, engine, apps_dir, tools_dir),
        })
    index = {
        "version": 1, "emscripten": data["toolchain"]["emscripten"], "image": data["toolchain"]["image"],
        "emcc": info["emcc"], "engines": engine_rows,
        "samples": [{"id": row["id"], "path": row["bundle_path"], "license": row["license"], **file_entry(bundle / row["bundle_path"])} for row in chosen_samples],
        "files": {rel: file_entry(bundle / rel) for rel in tree_files(bundle)},
    }
    (bundle / BUNDLE_INDEX).write_text(json.dumps(index, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    # ---- source bundle: the repository's own layout (apps/fm-audio, scripts/fm-audio)
    reset_dir(sources_dir)
    sources = Path(sources_dir)
    app = sources / SRC_APPS
    for uid in upstream_ids:
        up = data["upstreams"][uid]
        if is_vendored(up):
            continue  # the file is in the engine's directory, which is copied below
        copy_file(fetch_upstream(uid, up, cache, apps_dir), app / ".cache/upstream" / tarball_name(uid, up))
    for engine in engines:
        for rel in engine_dir_files(engine["id"], apps_dir, engine.get("shared_dirs", ())):
            copy_file(apps_dir / rel, app / rel)
    for up in data["upstreams"].values():
        for patch in up.get("patches", []):
            copy_file(apps_dir / patch["path"], app / patch["path"])
    for row in data.get("samples", []):
        for rel in (row["path"], row["generator"]):
            copy_file(apps_dir / rel, app / rel)
    for rel in license_files(data, list(data["upstreams"]), data.get("samples", [])):
        copy_file(apps_dir / rel, app / rel)
    copy_file(apps_dir / "engines.json", app / "engines.json")
    (app / "THIRD_PARTY_NOTICES.txt").write_text(render_notices(data, apps_dir)[0], encoding="utf-8")
    (app / "notices.json").write_text(notices_json_text(render_notices(data, apps_dir)[1]), encoding="utf-8")
    for name in TOOL_FILES:
        copy_file(tools_dir / name, sources / SRC_TOOLS / name)
    (sources / "BUILD.txt").write_text(BUILD_TEXT, encoding="utf-8")
    (sources / SOURCES_INDEX).write_text(json.dumps({
        "version": 1,
        "files": {rel: file_entry(sources / rel) for rel in tree_files(sources) if rel != SOURCES_INDEX},
    }, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return index


BUILD_TEXT = """fm-audio のソースの束

この束は、fm-audio の WASM を作った入力で、RAG-System のリポジトリと同じ配置の木です。
どこに展開しても、その場所で同じものを作り直せます (Docker が要ります。ネットワークは要りません)。

  apps/fm-audio/engines.json         エンジンの表 (上流・コミット・ライセンス・ビルドの設定)
  apps/fm-audio/<id>/                RAG-System の側のラッパー (C/C++)・JavaScript・ビルドの手順 (build.sh)
  apps/fm-audio/patches/             上流へのパッチ (あれば。engines.json が sha256 を持ちます)
  apps/fm-audio/rhythm/              リズム音源の代替サンプル (CC0。あれば): 作る script (synth.py) と、できたイメージ
  apps/fm-audio/licenses/            上流と Emscripten の実行時の部品のライセンス文
  apps/fm-audio/.cache/upstream/     上流のソースの tarball (固定したコミット。sha256 は検めてあります)
  apps/fm-audio/THIRD_PARTY_NOTICES.txt, notices.json   束に入れた表示
  scripts/fm-audio/                  ビルドの道具 (build.sh が Docker で、固定した Emscripten のイメージを使います)

作り直す:

  cd <この木>
  bash scripts/fm-audio/build.sh        # apps/frontend-web/public/libs/fm-audio/ に束ができ、検査が通ります

リズム音源のイメージは、python3 -I apps/fm-audio/rhythm/synth.py --out <ファイル> で、同じバイトを作り直せます。
できた WASM は、同じ入力から同じバイトになります (束の bundle.json の sha256 と比べられます)。
SOURCES.json に、この束の全ファイルの sha256 があります。手順の全体は RAG-System の docs/fm-audio.md にあります。
"""


def cmd_assemble(args):
    data = load_engines()
    index = assemble(data, args.build, args.bundle, args.sources, ids=args.ids or None)
    log(f"束: {len(index['files'])} ファイル ({args.bundle})  ソース: {args.sources}")


# ------------------------------------------------------------ check

def check_bundle(data, bundle_dir, sources_dir=None, apps_dir=APP, tools_dir=TOOLS, only=None):
    """The problems of a bundle (guards 2 to 5), and of its source bundle (guard 6). With
    `only` (engine ids), the bundle of a partial build: those engines are asked for, and
    the notices are the ones of those engines."""
    bundle, problems = Path(bundle_dir), []

    def need(condition, message):
        if not condition:
            problems.append(message)
        return condition

    if only is not None:
        for eid in sorted(set(only) - {e["id"] for e in data["engines"]}):
            problems.append(f"engines.json にない engine を指定しました: {eid}")
    engines = [e for e in data["engines"] if only is None or e["id"] in only]
    if not need((bundle / BUNDLE_INDEX).is_file(), f"{bundle}/{BUNDLE_INDEX} がありません"):
        return problems
    index = json.loads((bundle / BUNDLE_INDEX).read_text(encoding="utf-8"))
    listed = index.get("files", {})
    actual = set(tree_files(bundle)) - {BUNDLE_INDEX, UNPACK_MARKER}
    for rel in sorted(set(listed) - actual):
        problems.append(f"束にありません: {rel}")
    for rel in sorted(actual - set(listed)):
        problems.append(f"束の目録にないファイルがあります: {rel}")
    for rel in sorted(actual & set(listed)):
        if sha256_of(bundle / rel) != listed[rel].get("sha256"):
            problems.append(f"sha256 が目録と違います: {rel}")
    # 2: every asked-for engine of engines.json is in the bundle, as it says
    need(index.get("emscripten") == data["toolchain"]["emscripten"] and data["toolchain"]["emscripten"] in index.get("emcc", ""),
         "束を作った emcc が engines.json の版と違います")
    need(index.get("image") == data["toolchain"]["image"], "束を作ったイメージが engines.json と違います")
    rows = {row["id"]: row for row in index.get("engines", [])}
    for engine in engines:
        row = rows.get(engine["id"])
        if not need(row is not None, f"束に engine {engine['id']} がありません"):
            continue
        need(row.get("license_expression") == engine["license_expression"], f"{engine['id']}: ライセンスの表示が engines.json と違います")
        need(set(row.get("upstreams", {})) == set(engine["upstreams"]), f"{engine['id']}: 含む上流が engines.json と違います")
        for uid, held in row.get("upstreams", {}).items():
            up = data["upstreams"].get(uid, {})
            need(held.get("commit") == up.get("commit") and held.get("license") == up.get("license"), f"{engine['id']}: {uid} のコミットかライセンスが engines.json と違います")
        need(set(row.get("files", {})) == set(engine["outputs"] + engine["assets"]), f"{engine['id']}: ファイルが engines.json と違います")
        for name in engine["outputs"] + engine["assets"]:
            need(f"engines/{engine['id']}/{name}" in listed, f"{engine['id']}: {name} が束にありません")
        wasm = bundle / "engines" / engine["id"] / engine["wasm"]
        need(wasm.is_file() and wasm.read_bytes()[:4] == b"\0asm", f"{engine['id']}: {engine['wasm']} が WASM ではありません")
        need(row.get("inputs_digest") == inputs_digest(data, engine, apps_dir, tools_dir),
             f"{engine['id']}: 束を作った入力 (ラッパー・パッチ・上流・ビルドの手順・ツールチェーン) が今の engines.json と apps/fm-audio の中身と違います")
    for rid in set(rows) - {e["id"] for e in data["engines"]}:
        problems.append(f"束に engines.json にない engine があります: {rid}")
    # 3: the notices are what engines.json makes
    chosen = None if only is None else set(only)
    text, doc = render_notices(data, apps_dir, chosen)
    for name, want in (("THIRD_PARTY_NOTICES.txt", text), ("notices.json", notices_json_text(doc))):
        path = bundle / name
        need(path.is_file() and path.read_text(encoding="utf-8") == want, f"束の {name} が engines.json から作ったものと違います")
    held_upstreams = sorted({u for e in engines for u in e["upstreams"]})
    chosen_samples = samples_for(data, engines)
    for rel in license_files(data, held_upstreams, chosen_samples):
        pinned = next((x["license_sha256"] for x in [*data["upstreams"].values(), *data["toolchain"]["runtime"].values(), *data.get("samples", [])] if x["license_path"] == rel), None)
        license_copy = bundle / "licenses" / Path(rel).name
        need(license_copy.is_file() and sha256_of(license_copy) == pinned, f"束のライセンス文が違うかありません: {Path(rel).name}")
    # 2b: the sample data of our own (the rhythm ROM image) is in the bundle as its row says, and nothing else is in samples/
    index_samples = {row.get("path"): row for row in index.get("samples", [])}
    for row in chosen_samples:
        in_index = index_samples.get(row["bundle_path"])
        need(in_index is not None, f"束の目録にサンプル {row['bundle_path']} がありません")
        copy = bundle / row["bundle_path"]
        need(copy.is_file() and sha256_of(copy) == row["sha256"] and copy.stat().st_size == row["size"],
             f"束のサンプル {row['bundle_path']} が engines.json の sha256・size と違うかありません (サンプルの行 {row['id']})")
        if in_index is not None:
            need(in_index.get("sha256") == row["sha256"], f"束の目録のサンプル {row['bundle_path']} の sha256 が engines.json と違います")
    wanted_samples = {row["bundle_path"] for row in chosen_samples}
    for rel in sorted(actual):
        if rel.startswith("samples/") and rel not in wanted_samples:
            problems.append(f"束に engines.json の samples の行にないファイルがあります: {rel}")
    for path in sorted(set(index_samples) - wanted_samples):
        problems.append(f"束の目録に engines.json の samples の行にないサンプルがあります: {path}")
    # 4: nothing builds code from a string (an early warning; the policy of the page is the defence)
    for rel in sorted(actual):
        if rel.endswith((".js", ".mjs")):
            found = EVAL_USE.search((bundle / rel).read_bytes())
            need(found is None, f"{rel}: 文字列からコードを作る呼び出しがあります ({found.group().decode(errors='replace') if found else ''}): -sDYNAMIC_EXECUTION=0 で作ります")
    # 5: no ROM table that is not ours
    for signature in data.get("rom_signatures", []):
        needle = bytes.fromhex(signature["hex"])
        for rel in sorted(actual):
            if rel.endswith(".wasm"):
                need(needle not in (bundle / rel).read_bytes(), f"{rel}: 自作でない ROM の表 ({signature['name']}) が入っています")
    if sources_dir is not None:
        problems += check_sources(data, index, sources_dir, apps_dir, engines)
    return problems


def check_sources(data, index, sources_dir, apps_dir=APP, engines=None):
    """Guard 6: the source bundle holds what the bundle was built from, in the layout of the repository."""
    sources, problems = Path(sources_dir), []
    app, tools = sources / SRC_APPS, sources / SRC_TOOLS

    def need(condition, message):
        if not condition:
            problems.append(message)
        return condition

    if not need((sources / SOURCES_INDEX).is_file(), f"{sources}/{SOURCES_INDEX} がありません"):
        return problems
    listed = json.loads((sources / SOURCES_INDEX).read_text(encoding="utf-8")).get("files", {})
    actual = set(tree_files(sources)) - {SOURCES_INDEX, UNPACK_MARKER}
    for rel in sorted(set(listed) - actual):
        problems.append(f"ソースの束にありません: {rel}")
    for rel in sorted(actual - set(listed)):
        problems.append(f"ソースの束の目録にないファイルがあります: {rel}")
    for rel in sorted(actual & set(listed)):
        if sha256_of(sources / rel) != listed[rel].get("sha256"):
            problems.append(f"ソースの束の sha256 が目録と違います: {rel}")
    need((app / "engines.json").is_file() and (app / "engines.json").read_bytes() == Path(apps_dir, "engines.json").read_bytes(),
         f"ソースの束の {SRC_APPS}/engines.json が今の engines.json と違います")
    for name in TOOL_FILES:
        need((tools / name).is_file(), f"ソースの束に {SRC_TOOLS}/{name} がありません (束だけでは作り直せません)")
    built = {row["id"]: row for row in index.get("engines", [])}
    for row in samples_for(data, data["engines"] if engines is None else engines):
        for rel, want in ((row["path"], row["sha256"]), (row["generator"], row["generator_sha256"])):
            copy = app / rel
            need(copy.is_file() and sha256_of(copy) == want, f"サンプル {row['id']}: ソースの束の {rel} がないか、engines.json の sha256 と違います")
        license_copy = app / row["license_path"]
        need(license_copy.is_file() and sha256_of(license_copy) == row["license_sha256"], f"サンプル {row['id']}: ソースの束の {row['license_path']} がないか違います")
    for engine in (data["engines"] if engines is None else engines):
        if engine["id"] not in built:
            continue
        for uid in engine["upstreams"]:
            up = data["upstreams"][uid]
            if is_vendored(up):
                copy = app / up["vendored"]["path"]
                need(copy.is_file() and sha256_of(copy) == up["vendored"]["sha256"], f"{engine['id']}: 上流 {uid} のファイル {up['vendored']['path']} がソースの束にないか違います")
                continue
            tarball = app / ".cache/upstream" / tarball_name(uid, up)
            if need(tarball.is_file(), f"{engine['id']}: 上流 {uid} のソース ({tarball_name(uid, up)}) がソースの束にありません"):
                try:
                    verify_tarball(tarball, uid, up, apps_dir)
                except Problem as error:
                    problems.append(f"{engine['id']}: {error}")
            for patch in up.get("patches", []):
                copy = app / patch["path"]
                need(copy.is_file() and sha256_of(copy) == patch["sha256"], f"{engine['id']}: パッチ {patch['path']} がソースの束にないか違います")
        # the inputs digest worked out from the source bundle itself
        if (tools / "build-in-container.sh").is_file():
            digest = inputs_digest(data, engine, app, tools)
            need(digest == built[engine["id"]].get("inputs_digest"), f"{engine['id']}: ソースの束から求めた入力の digest が、束を作ったときのものと違います (バイナリとソースが対応しません)")
    return problems


# ------------------------------------------------------------ the build scripts

REQUIRED_FLAGS = [
    (["--network", "none"], "ネットワークを切る (--network none)"),
    (["--read-only"], "root を読み取り専用にする (--read-only)"),
    (["--cap-drop", "ALL"], "ケイパビリティを全部捨てる (--cap-drop ALL)"),
    (["--security-opt", "no-new-privileges"], "権限を増やさない (--security-opt no-new-privileges)"),
]
REQUIRED_OPTIONS = {"--user": "ホストの利用者で動かす (--user)", "--pids-limit": "プロセスの数に上限 (--pids-limit)", "--memory": "メモリの上限 (--memory)"}
FORBIDDEN_OPTIONS = ("--privileged", "--cap-add", "--device", "--pid", "--ipc", "--uts", "--userns", "--volumes-from", "--net", "--network=host", "--security-opt=seccomp=unconfined")
READ_ONLY_MOUNTS = {"/src", "/upstream", "/plan.tsv", "/build-in-container.sh"}
WRITABLE_MOUNTS = {"/out"}


def docker_run_arguments(text):
    """The words of the `"$docker" run ... "$image"` command of build.sh."""
    found = re.search(r'"\$docker" run (.*?)"\$image"', text, re.S)
    if not found:
        return None
    return shlex.split(found.group(1).replace("\\\n", " "))


def check_build_isolation(text):
    """The problems of build.sh's docker command: the container that runs the build keeps
    its isolation (nothing is fetched, nothing of the host but /out is writable)."""
    words = docker_run_arguments(text)
    if words is None:
        return ["build.sh に docker run の呼び出しがありません"]
    problems = []
    for flag, why in REQUIRED_FLAGS:
        if not any(words[i:i + len(flag)] == flag for i in range(len(words))):
            problems.append(f"build.sh: {why} がありません")
    for option, why in REQUIRED_OPTIONS.items():
        if option not in words:
            problems.append(f"build.sh: {why} がありません")
    for option in FORBIDDEN_OPTIONS:
        if any(w == option or w.startswith(option + "=") for w in words):
            problems.append(f"build.sh: {option} は使いません")
    mounts = [words[i + 1] for i, w in enumerate(words[:-1]) if w in ("-v", "--volume")] + [w.split("=", 1)[1] for w in words if w.startswith("--volume=")]
    seen = {}
    for mount in mounts:
        parts = mount.split(":")
        if len(parts) < 2:
            problems.append(f"build.sh: マウントの形が違います: {mount}")
            continue
        container, mode = parts[1], (parts[2] if len(parts) > 2 else "rw")
        seen[container] = mode
        if "docker.sock" in mount or parts[0] in ("/", "$HOME", "~"):
            problems.append(f"build.sh: マウントしてはいけないものです: {mount}")
    for container in sorted(READ_ONLY_MOUNTS):
        if seen.get(container) != "ro":
            problems.append(f"build.sh: {container} は読み取り専用 (:ro) でマウントします")
    for container, mode in seen.items():
        if mode != "ro" and container not in WRITABLE_MOUNTS:
            problems.append(f"build.sh: {container} が書き込めます。書き込めるのは {sorted(WRITABLE_MOUNTS)} だけです")
    if "/out" not in seen:
        problems.append("build.sh: 出力の /out がマウントされていません")
    return problems


def check_container_script(text):
    """The problems of build-in-container.sh: every sha256 is checked before what it
    guards is unpacked or applied, and the work directory is fixed (the bytes depend on it)."""
    problems = []
    if not re.search(r"^work=/tmp/fm-audio-work$", text, re.M):
        problems.append("build-in-container.sh: 作業ディレクトリが /tmp/fm-audio-work に固定されていません (ビルドが再現しなくなります)")
    for what, check, act in (("上流の tarball", r"sha256sum --check --strict -", r"\btar -xzf"),
                             ("パッチ", r"sha256sum --check --strict -", r"\bpatch -p1"),
                             ("ライセンス文", r"sha256sum --check --strict -", r"\bbash \"/src/\$id/build\.sh\"")):
        acts = [m.start() for m in re.finditer(act, text)]
        checks = [m.start() for m in re.finditer(check, text)]
        if not acts:
            problems.append(f"build-in-container.sh: {what}を使う行 ({act}) がありません")
        elif not checks or min(checks) > min(acts):
            problems.append(f"build-in-container.sh: {what}の sha256 の検め ({check}) が使う前にありません")
    for kind in ("upstream", "patch", "runtime"):
        block = re.search(rf'\[\[ "\$kind" == {kind} \]\] \|\| continue(.*?)^done', text, re.S | re.M)
        if not block or "sha256sum --check --strict -" not in block.group(1):
            problems.append(f"build-in-container.sh: plan の {kind} の行の sha256 を検めていません")
    if not re.search(r'bash "/src/\$id/build\.sh" </dev/null', text):
        problems.append("build-in-container.sh: エンジンの build.sh に </dev/null を渡していません (plan.tsv を読む入力を食われます)")
    return problems


def check_build_scripts(tools_dir=TOOLS):
    """Guard 7."""
    tools = Path(tools_dir)
    return check_build_isolation((tools / "build.sh").read_text(encoding="utf-8")) + check_container_script((tools / "build-in-container.sh").read_text(encoding="utf-8"))


def cmd_check(args):
    data = load_engines()
    problems = check_engines(data)
    problems += check_build_scripts()
    only = args.ids or None
    if not problems:
        if not (NOTICES_TXT.exists() and NOTICES_JSON.exists()):
            problems.append("apps/fm-audio の THIRD_PARTY_NOTICES.txt と notices.json がありません: scripts/fm-audio/fm_audio.py notices")
        else:
            text, doc = render_notices(data)
            if NOTICES_TXT.read_text(encoding="utf-8") != text or NOTICES_JSON.read_text(encoding="utf-8") != notices_json_text(doc):
                problems.append("apps/fm-audio の THIRD_PARTY_NOTICES.txt か notices.json が engines.json から作ったものと違います: scripts/fm-audio/fm_audio.py notices")
    bundle = Path(args.bundle)
    if not problems and bundle.is_dir():
        problems += check_bundle(data, bundle, args.sources if Path(args.sources).is_dir() else None, only=only)
        if not Path(args.sources).is_dir():
            problems.append(f"ソースの束がありません ({args.sources})")
    elif not bundle.is_dir():
        log(f"束がありません ({bundle}): engines.json とビルドの道具だけを検査しました")
    for problem in problems:
        print(f"NG {problem}")
    if problems:
        raise SystemExit(1)
    print("OK fm-audio")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    fetch = commands.add_parser("fetch")
    fetch.add_argument("ids", nargs="*")
    fetch.set_defaults(handler=cmd_fetch)
    pin = commands.add_parser("pin")
    pin.add_argument("id")
    pin.add_argument("--commit", required=True)
    pin.set_defaults(handler=cmd_pin)
    plan = commands.add_parser("plan")
    plan.add_argument("ids", nargs="*")
    plan.set_defaults(handler=cmd_plan)
    notices = commands.add_parser("notices")
    notices.add_argument("--check", action="store_true")
    notices.set_defaults(handler=cmd_notices)
    assemble_parser = commands.add_parser("assemble")
    assemble_parser.add_argument("--build", required=True)
    assemble_parser.add_argument("--bundle", default=str(BUNDLE))
    assemble_parser.add_argument("--sources", default=str(SOURCES))
    assemble_parser.add_argument("ids", nargs="*")
    assemble_parser.set_defaults(handler=cmd_assemble)
    check = commands.add_parser("check")
    check.add_argument("ids", nargs="*")
    check.add_argument("--bundle", default=str(BUNDLE))
    check.add_argument("--sources", default=str(SOURCES))
    check.set_defaults(handler=cmd_check)
    args = parser.parse_args()
    try:
        args.handler(args)
    except Problem as error:
        print(f"[fm-audio] ERROR: {error}", file=sys.stderr)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
