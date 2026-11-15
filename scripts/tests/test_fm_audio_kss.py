"""The KSS engine of fm-audio (apps/fm-audio/kss, fm-music-viewer-f7-2026-11-15.md): what engines.json says of it (libkss, its five chips and its Z80 core, each pinned, with the
patches that make a song's bytes safe), that of the drivers of kss-drivers only MGSDRV is in the build, as the file of kss-drivers is, with the terms of its authors beside it
(fm-music-viewer-f14b-2026-11-15.md), the statements of where its parts come from (facts, no permission claimed), the
wrapper checks every pointer it is given as the other engines' do, the layout of the state is the same in C and on the page, and the WASM that was built passes its own tests
(scripts/fm-audio/kss-test).

    python3 -I -m unittest discover -s scripts/tests
"""
import copy
import importlib.util
import os
import re
import shutil
import signal
import subprocess
import tarfile
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


fm_audio = load("fm_audio_for_kss", ROOT / "scripts/fm-audio/fm_audio.py")
pmd_tests = load("test_fm_audio_pmd_for_kss", ROOT / "scripts/tests/test_fm_audio_pmd.py")
APP = ROOT / "apps/fm-audio"
WRAPPER = APP / "kss/wrapper.c"
KSS_WASM = fm_audio.BUNDLE / "engines/kss/kss.wasm"
STATE_TS = ROOT / "apps/frontend-web/src/components/FileExplorer/Viewers/Audio/FmMusic/kssState.ts"
UPSTREAMS = ["libkss", "emu2149", "emu2212", "emu2413", "emu8950", "emu76489", "kmz80", "mgsdrv"]
MGSDRV_H = APP / "kss/drivers/mgsdrv.h"
OTHER_DRIVERS = ("KINROU", "OPX4KSS", "MBR143", "MPK106")


PERMISSION_WORDS = ("許諾します", "許可されています", "permission is granted", "is licensed to", "may be used freely", "with the permission of", "ライセンスされています", "認められています")


def has(problems, text):
    return any(text in problem for problem in problems)


class Engine(unittest.TestCase):
    def setUp(self):
        self.data = fm_audio.load_engines()
        self.engine = next(e for e in self.data["engines"] if e["id"] == "kss")

    def test_it_holds_libkss_its_chips_its_z80_and_mgsdrv_and_makes_its_own_wasm(self):
        self.assertEqual(sorted(self.engine["upstreams"]), sorted(UPSTREAMS))
        self.assertEqual(self.engine["wasm"], "kss.wasm")
        self.assertEqual(self.engine["outputs"], ["kss.mjs", "kss.wasm"])
        self.assertEqual(self.engine["assets"], [])
        self.assertEqual(self.engine.get("shared_dirs", []), [], "it shares nothing with the 98fmplayer engines: no common/ of theirs")
        self.assertEqual(fm_audio.check_engines(self.data), [])

    def test_the_licenses_are_what_the_upstreams_say_and_the_expression_holds_them_all(self):
        up = self.data["upstreams"]
        self.assertEqual(up["libkss"]["license"], "ISC")
        for chip in ("emu2149", "emu2212", "emu2413", "emu8950", "emu76489"):
            self.assertEqual(up[chip]["license"], "MIT", chip)
            self.assertEqual(up[chip]["copyright"].split(" ", 3)[0:2], ["Copyright", "(c)"], chip)
        self.assertEqual(up["kmz80"]["license"], "LicenseRef-PDS")
        self.assertEqual(up["mgsdrv"]["license"], "LicenseRef-MGSDRV")
        self.assertEqual(self.engine["license_expression"], "ISC AND MIT AND LicenseRef-PDS AND LicenseRef-MGSDRV")
        # a license the viewer does not take in is refused when it is the engine's
        data = copy.deepcopy(self.data)
        data["upstreams"]["emu2413"]["license"] = "AGPL-3.0-only"
        self.assertTrue(has(fm_audio.check_engines(data), "AGPL"))

    def test_of_the_drivers_of_kss_drivers_only_mgsdrv_is_in_the_build_and_the_others_are_built_out_and_not_in_the_tree(self):
        # the upstream is one file kept as it is: kss-drivers is not fetched as a tarball (it holds five drivers more than the bundle may carry)
        up = self.data["upstreams"]["mgsdrv"]
        self.assertNotIn("kss-drivers", self.data["upstreams"])
        self.assertEqual(sorted(k for k in ("tarball_url", "sha256", "license_file", "patches") if k in up), [])
        self.assertEqual(up["repo"], "https://github.com/digital-sound-antiques/kss-drivers")
        self.assertEqual(up["commit"], "e8032da38ea8439caca699954fce82b5050bf86f", "the commit libkss pins its drivers submodule at")
        self.assertEqual(up["vendored"]["path"], "kss/drivers/mgsdrv.h")
        build = (APP / "kss/build.sh").read_text(encoding="utf-8")
        self.assertNotIn("EXCLUDE_DRIVER_ALL", re.sub(r"(?m)^\s*#.*$", "", build), "ALL would take MGSDRV out too")
        for flag in OTHER_DRIVERS:
            self.assertIn(f"-DEXCLUDE_DRIVER_{flag}", build)
        self.assertNotIn("EXCLUDE_DRIVER_MGSDRV", re.sub(r"(?m)^\s*#.*$", "", build))
        self.assertIn('-I"$here"', build)
        # the tree has no header of another driver, so a flag left out does not build
        self.assertEqual(sorted(p.name for p in (APP / "kss/drivers").iterdir()), [".gitattributes", "mgsdrv.h"])
        self.assertEqual((APP / "kss/drivers/.gitattributes").read_text().splitlines()[-1], "mgsdrv.h -text", "git must not change its line ends")
        self.assertEqual(sorted(p.name for p in APP.glob("**/*.h") if "sources" not in p.parts and ".cache" not in p.parts and p.name in ("kinrou5.h", "mpk106.h", "mpk103.h", "opx4kss.h", "mbr143.h")), [])
        # the wrapper says it holds the one and the build gives it the same flags the wrapper reads
        self.assertIn("#if !defined(EXCLUDE_DRIVER_ALL) && !defined(EXCLUDE_DRIVER_MGSDRV)", WRAPPER.read_text(encoding="utf-8"))

    def test_mgsdrv_is_the_file_of_kss_drivers_as_it_is_and_nothing_rewrites_it(self):
        up = self.data["upstreams"]["mgsdrv"]
        row = up["vendored"]
        self.assertEqual(fm_audio.sha256_of(MGSDRV_H), row["sha256"])
        self.assertEqual(MGSDRV_H.stat().st_size, row["size"])
        # the build stops on a file that is not the one engines.json pins: the same number is in the script, and the script has no step that writes the file
        build = (APP / "kss/build.sh").read_text(encoding="utf-8")
        self.assertIn(f"mgsdrv_sha256={row['sha256']}", build)
        self.assertIn('sha256sum --check --strict -', build)
        self.assertNotRegex(build, r"(sed|awk|xxd|tee|truncate|dd|>)\s+[^\n]*drivers/mgsdrv")
        # the bytes it holds: the words after the comment, read here on their own (the engine's own reading is held to this one by kss-engine.test.mjs)
        text = MGSDRV_H.read_bytes()
        self.assertTrue(text.startswith(b"/* \r\n MGSDRV.COM (v3.18) \r\n Copyright (c) 1991-1994 Ain\r\n Copyright (c) 1997-2001 GIGAMIX\r\n */"), text[:120])
        body = re.sub(rb"/\*.*?\*/", b"", text, flags=re.S)
        self.assertEqual(re.sub(rb"0x[0-9a-fA-F]{2}|,|\s", b"", body), b"")
        binary = bytes(int(m, 16) for m in re.findall(rb"0x([0-9a-fA-F]{2})", body))
        self.assertEqual(len(binary), row["binary_size"])
        self.assertEqual(fm_audio.sha256_bytes(binary), row["binary_sha256"])
        self.assertLessEqual(len(binary), 0x2000, "libkss holds a driver in 8192 bytes")
        self.assertEqual(binary[3:9], b"MGSDRV")
        # it is in the engine's inputs by its bytes, and no tarball of kss-drivers is
        lines = fm_audio.engine_inputs(self.data, self.engine)
        self.assertIn(f"upstream\tmgsdrv\t{up['commit']}\t{row['sha256']}", lines)
        self.assertIn(f"file\tkss/drivers/mgsdrv.h\t{row['sha256']}", lines)
        plan = subprocess.run(["python3", "-I", str(ROOT / "scripts/fm-audio/fm_audio.py"), "plan", "kss"], capture_output=True, text=True, check=True).stdout
        self.assertNotIn("mgsdrv", plan, "a vendored file is not a tarball of the container's plan")

    def test_the_terms_are_the_original_text_with_where_and_when_it_was_read(self):
        up = self.data["upstreams"]["mgsdrv"]
        self.assertEqual(up["license_source"], {"url": "https://gigamix.hatenablog.com/entry/mgsdrv/", "retrieved": "2026-11-15"})
        terms = (APP / up["license_path"]).read_text(encoding="utf-8")
        self.assertIn("https://gigamix.hatenablog.com/entry/mgsdrv/", terms)
        self.assertIn("2026-11-15", terms)
        for text in ("MGSDRVの組み込みライセンス", "プログラムは改変しないこと", "プログラムを改造した形で組み込むことは禁じます", "MGSDRV (C) Ain./Gigamix",
                     "ライセンス料金は無料です", "固定化されたバイナリデータへの変換作業", "MGSDRVのソースコードは現状の配布ライセンスに基づき、当クラブから配布することはありません",
                     "新規ドライバの開発は問題ないという判断になります"):
            self.assertIn(text, terms)
        self.assertIn(up["copyright"], terms)
        self.assertEqual(up["copyright"], "MGSDRV (C) Ain./Gigamix")
        self.assertEqual(fm_audio.sha256_of(APP / up["license_path"]), up["license_sha256"])
        self.assertEqual(fm_audio.check_engines(self.data), [])

    def test_what_is_built_is_listed_the_player_the_chips_and_the_z80_and_not_the_converter_nor_the_examples(self):
        build = (APP / "kss/build.sh").read_text(encoding="utf-8")
        built = re.findall(r'"\$up/([a-z0-9_/-]+\.c)"', build)
        self.assertEqual(sorted(built), sorted([
            "libkss/src/kssplay.c", "libkss/src/kss/bgm2kss.c", "libkss/src/kss/kss.c", "libkss/src/kss/kss2kss.c", "libkss/src/kss/kssload.c", "libkss/src/kss/mbm2kss.c",
            "libkss/src/kss/mgs2kss.c", "libkss/src/kss/mpk2kss.c", "libkss/src/kss/opx2kss.c", "libkss/src/vm/detect.c", "libkss/src/vm/mmap.c", "libkss/src/vm/vm.c",
            "libkss/src/filters/dc_filter.c", "libkss/src/filters/filter.c", "libkss/src/filters/rc_filter.c", "libkss/src/rconv/psg_rconv.c",
            "emu2149/emu2149.c", "emu2212/emu2212.c", "emu2413/emu2413.c", "emu8950/emu8950.c", "emu8950/emuadpcm.c", "emu76489/emu76489.c",
            "kmz80/kmz80.c", "kmz80/kmz80c.c", "kmz80/kmdmg.c", "kmz80/kmevent.c", "kmz80/kmr800.c", "kmz80/kmz80t.c",
        ]))
        for left_out in ("kss2vgm", "example/", "kmz80/makeft", "kmz80/test"):
            self.assertNotIn(left_out, build.split("# kssload.c")[0].split("sources=(")[1])
        self.assertIn("-sMAXIMUM_MEMORY=134217728", build)
        self.assertIn("-sABORTING_MALLOC=0", build)
        self.assertIn("-DNDEBUG", build)
        self.assertIn("kss.mjs", build)

    def test_the_patches_are_pinned_and_each_touches_only_its_upstream(self):
        for uid, expected in (("libkss", "patches/libkss-safety.patch"), ("kmz80", "patches/kmz80-safety.patch"), ("emu76489", "patches/emu76489-safety.patch")):
            patches = self.data["upstreams"][uid]["patches"]
            self.assertEqual([p["path"] for p in patches], [expected])
            self.assertEqual(fm_audio.sha256_of(APP / expected), patches[0]["sha256"])
        text = (APP / "patches/libkss-safety.patch").read_text(encoding="utf-8", errors="replace")
        files = re.findall(r"^\+\+\+ b/(\S+)", text, re.M)
        self.assertTrue(files and all(name.startswith("src/") for name in files), files)
        for needed in ("KSS_DATA_TAIL", "int KSS_fit(KSS *kss)", "info_at", "KSS_TITLE_MAX - 1", "LPDETECT_WORK_MAX", "(int64_t)kssplay->decoded_length * 1000", "if (size > 0x8000)",
                       "MMAP_read_memory(MMAP *mmap, uint32_t adr) {", "size <= sizeof(drv_code)", "i + offset < 0x100", "0x2000 - 0x0D"):
            self.assertIn(needed, text)
        self.assertEqual(re.findall(r"^\+\+\+ b/(\S+)", (APP / "patches/kmz80-safety.patch").read_text(encoding="utf-8"), re.M), ["kmz80c.c"])
        self.assertEqual(re.findall(r"^\+\+\+ b/(\S+)", (APP / "patches/emu76489-safety.patch").read_text(encoding="utf-8"), re.M), ["emu76489.c"])
        self.assertIn("(sng->adr >> 1) < 3", (APP / "patches/emu76489-safety.patch").read_text(encoding="utf-8"))
        self.assertIn("(int64_t)data * volume_table", text)
        for other in self.data["upstreams"]["emu2149"], self.data["upstreams"]["emu2413"]:
            self.assertEqual(other["patches"], [])

    def test_the_pinned_tarballs_take_their_patches_when_they_are_here(self):
        for uid in ("libkss", "kmz80", "emu76489"):
            up = self.data["upstreams"][uid]
            tarball = fm_audio.CACHE / fm_audio.tarball_name(uid, up)
            if not tarball.exists():
                self.skipTest(f"the tarball of {uid} is not in the cache (scripts/fm-audio/fm_audio.py fetch kss)")
            with tempfile.TemporaryDirectory() as tmp:
                with tarfile.open(tarball) as tar:
                    tar.extractall(tmp, filter="data")
                tree = next(Path(tmp).iterdir())
                for patch in up["patches"]:
                    result = subprocess.run(["patch", "-p1", "-d", str(tree), "-i", str(APP / patch["path"])], capture_output=True, text=True)
                    self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                # the files keep the line ends they had (libkss's are CRLF, and so is kmz80c.c)
                if uid == "emu76489":
                    continue
                self.assertGreater((tree / ("src/kss/kss.c" if uid == "libkss" else "kmz80c.c")).read_bytes().count(b"\r\n"), 100)
                self.assertNotIn(b"\n", (tree / ("src/kss/kss.c" if uid == "libkss" else "kmz80c.c")).read_bytes().replace(b"\r\n", b""))


class Provenance(unittest.TestCase):
    """Where the parts come from: what is known and what is not, and no permission claimed."""

    def setUp(self):
        self.data = fm_audio.load_engines()
        self.libkss = self.data["upstreams"]["libkss"]["provenance"]
        self.kmz80 = self.data["upstreams"]["kmz80"]["provenance"]
        self.mgsdrv = self.data["upstreams"]["mgsdrv"]["provenance"]

    def test_the_statement_about_kss_drivers_is_the_upstreams_own_words_and_says_what_this_build_does(self):
        ja, en = "\n".join(self.libkss["ja"]), "\n".join(self.libkss["en"])
        self.assertEqual(len(self.libkss["ja"]), len(self.libkss["en"]))
        for text in ("kss-drivers", "libkss のライセンスに従わない", "-DEXCLUDE_DRIVER_KINROU", "MGSDRV", "KINROU5", "OPX4KSS", "配布条件の記述は見つかりませんでした", "許諾を主張するものではありません"):
            self.assertIn(text, ja)
        for text in ("kss-drivers", "does not follow libkss's license", "-DEXCLUDE_DRIVER_KINROU", "MGSDRV", "KINROU5", "OPX4KSS", "No distribution terms were found", "claims no permission"):
            self.assertIn(text, en)
        self.assertNotIn("EXCLUDE_DRIVER_ALL", ja + en)
        for word in PERMISSION_WORDS:
            self.assertNotIn(word, ja + en)

    def test_the_statement_about_mgsdrv_gives_the_facts_the_credit_and_that_it_is_not_modified(self):
        ja, en = "\n".join(self.mgsdrv["ja"]), "\n".join(self.mgsdrv["en"])
        self.assertEqual(len(self.mgsdrv["ja"]), len(self.mgsdrv["en"]))
        for text in ("MGSDRV (C) Ain./Gigamix", "改造しないまま", "v3.18", "8,083", "e8032da38ea8439caca699954fce82b5050bf86f", "mgsdrv.h", "加工も圧縮もせず", "読み込んだあとのメモリの中身は元のバイト列と同じです",
                     "https://gigamix.hatenablog.com/entry/mgsdrv/", "2026-11-15", "プログラムを改変しないこと", "ver.3.20", "KINROU5・MPK・OPX4KSS・MoonBlaster", "許諾を主張するものではありません"):
            self.assertIn(text, ja)
        for text in ("MGSDRV (C) Ain./Gigamix", "unmodified", "v3.18", "8,083", "e8032da38ea8439caca699954fce82b5050bf86f", "mgsdrv.h", "nothing here processes or compresses it", "the memory after it is loaded holds the original bytes",
                     "https://gigamix.hatenablog.com/entry/mgsdrv/", "2026-11-15", "must not be modified", "ver.3.20", "KINROU5, MPK, OPX4KSS, MoonBlaster", "claims no permission"):
            self.assertIn(text, en)
        for word in PERMISSION_WORDS:
            self.assertNotIn(word, ja + en)

    def test_the_statement_about_the_z80_core_gives_the_one_line_the_author_wrote(self):
        self.assertIn("License: PDS", "\n".join(self.kmz80["en"]))
        self.assertIn("License: PDS", "\n".join(self.kmz80["ja"]))
        self.assertIn("claims no permission", "\n".join(self.kmz80["en"]))
        license_text = (APP / self.data["upstreams"]["kmz80"]["license_path"]).read_text(encoding="utf-8")
        self.assertIn("License:  PDS", license_text)

    def test_the_notices_carry_both_for_the_kss_engine_only(self):
        text, doc = fm_audio.render_notices(self.data, ids={"kss"})
        for line in self.libkss["ja"] + self.libkss["en"] + self.kmz80["ja"] + self.kmz80["en"] + self.mgsdrv["ja"] + self.mgsdrv["en"]:
            self.assertIn(line, text)
        self.assertEqual(doc["upstreams"]["libkss"]["provenance_engines"], ["kss"])
        self.assertEqual(doc["upstreams"]["mgsdrv"]["provenance_engines"], ["kss"])
        self.assertEqual(doc["upstreams"]["mgsdrv"]["copyright"], "MGSDRV (C) Ain./Gigamix")
        self.assertEqual(doc["upstreams"]["mgsdrv"]["modified"], False)
        self.assertEqual(doc["upstreams"]["mgsdrv"]["license_text"], "licenses/LicenseRef-MGSDRV-gigamix.txt")
        text_pmd, _ = fm_audio.render_notices(self.data, ids={"pmd"})
        self.assertNotIn("kss-drivers", text_pmd)
        self.assertNotIn("libkss", text_pmd)
        self.assertNotIn("MGSDRV", text_pmd)

    def test_the_notices_in_the_repository_hold_them(self):
        notices = (APP / "THIRD_PARTY_NOTICES.txt").read_text(encoding="utf-8")
        self.assertIn("kss-drivers", notices)
        self.assertIn("License: PDS", notices)
        self.assertIn("MGSDRV (C) Ain./Gigamix", notices)
        self.assertIn("MGSDRV の配布条件 (原文)", notices)
        self.assertIn("ライセンス: LicenseRef-MGSDRV", notices)
        self.assertIn("RAG-System による変更: なし", notices.split("MGSDRV\n" + "-" * 60)[1])


class WrapperGuards(unittest.TestCase):
    """What the wrapper checks, read from its source: a new call cannot forget the check (the other engines' guards, on this file)."""

    def setUp(self):
        self.source = WRAPPER.read_text(encoding="utf-8")

    def test_the_api_is_what_the_tests_of_the_wasm_expect(self):
        names = set(pmd_tests.api_functions(self.source))
        expected = set(re.findall(r"'(fm98_\w+)'", (ROOT / "scripts/fm-audio/kss-test/kss-engine.test.mjs").read_text(encoding="utf-8").split("const EXPORTS = [")[1].split("];")[0]))
        self.assertEqual(names, expected)

    def test_every_call_that_takes_a_pointer_checks_it(self):
        self.assertEqual(pmd_tests.pointer_problems(self.source), [])

    def test_a_check_taken_out_of_a_call_is_found(self):
        for name in ("fm98_kss_load", "fm98_kss_load_mbm", "fm98_kss_render", "fm98_kss_state", "fm98_kss_measure", "fm98_kss_text", "fm98_kss_load_pcm", "fm98_kss_set_driver", "fm98_kss_pcm_name", "fm98_kss_tone"):
            start = self.source.index(f" {name}(")
            end = self.source.index("\n}\n", start)
            body = self.source[start:end]
            self.assertIn("in_pool(", body, name)
            broken = self.source[:start] + body.replace("in_pool(", "(void)(") + self.source[end:]
            self.assertTrue(any(name in problem for problem in pmd_tests.pointer_problems(broken)), name)
        for name in ("fm98_kss_load", "fm98_kss_load_mbm"):
            body = self.source.split(f"API int {name}(")[1].split("\n}\n")[0]
            self.assertLess(body.index("in_pool(data, len)"), body.index("load_bytes("), name)

    def test_the_sizes_the_format_and_the_limits_allow_are_in_the_source(self):
        for text in ("FM98_SONG_MAX = 0x20 + 0x10000 + 127 * 0x4000", "FM98_POOL_SLOTS = 8", "FM98_POOL_BUFFER_MAX = 4 * 1024 * 1024", "FM98_POOL_TOTAL_MAX = 12 * 1024 * 1024",
                     "FM98_RENDER_MAX_FRAMES = 16384", "FM98_SKIP_MAX_FRAMES = FM98_SAMPLE_RATE * 5", "FM98_MEASURE_MAX_TICKS = 0xfffff", "FM98_MBK_SIZE = 0x8038",
                     "FM98_DRIVER_MAX = 16384", "FM98_SONG_TAIL = 0x20100", "FM98_MEASURE_TICKS_CAP = 60 * 90"):
            self.assertIn(text, self.source)

    def test_the_tail_of_zeros_after_a_song_is_the_one_the_patch_gives_a_kss_image(self):
        patch = (APP / "patches/libkss-safety.patch").read_text(encoding="utf-8", errors="replace")
        self.assertIn("#define KSS_DATA_TAIL 0x20100", patch)
        self.assertIn("calloc(1, (size_t)len + FM98_SONG_TAIL)", self.source)

    def test_a_refused_load_leaves_no_song_and_the_old_one_is_dropped_before_the_new_is_made(self):
        body = self.source.split("static int load_bytes(")[1].split("\n}\n")[0]
        order = [body.index(text) for text in ("fm98_kss_unload();", "len > FM98_SONG_MAX", "calloc(", "make_song()")]
        self.assertEqual(order, sorted(order))
        self.assertIn("fm98_kss_unload();\n    return r;", body)

    def test_a_song_that_needs_a_driver_is_refused_before_libkss_is_asked_to_make_it(self):
        body = self.source.split("static int make_song(void)")[1].split("\n}\n")[0]
        order = [body.index(text) for text in ("KSS_check_type(", "FM98_ERR_UNSUPPORTED", "KSS_bin2kss(")]
        self.assertEqual(order, sorted(order))

    def test_the_bundled_driver_is_refused_from_outside_before_any_byte_of_it_is_looked_at(self):
        body = self.source.split("API int fm98_kss_set_driver(")[1].split("\n}\n")[0]
        self.assertLess(body.index("kind == DRV_MGS && FM98_MGSDRV_BUNDLED"), body.index("in_pool("))
        self.assertLess(body.index("kind == DRV_MGS && FM98_MGSDRV_BUNDLED"), body.index("KSS_set_mgsdrv("))
        self.assertIn("static bool driver_given[DRV_COUNT] = {[DRV_MGS] = FM98_MGSDRV_BUNDLED};", self.source)

    def test_the_players_a_measure_makes_are_dropped_and_the_song_that_plays_is_not_touched(self):
        body = self.source.split("API int fm98_kss_measure(")[1].split("\n}\n")[0]
        self.assertIn("new_player()", body)
        self.assertIn("KSSPLAY_delete(p)", body)
        self.assertNotIn("g.play", body)


class StateLayout(unittest.TestCase):
    """The words of the state are laid out in C and read on the page: the two say the same."""

    def test_the_numbers_of_the_header_the_records_and_the_chips_are_the_same_on_both_sides(self):
        c = WRAPPER.read_text(encoding="utf-8")
        ts = STATE_TS.read_text(encoding="utf-8")
        header = re.search(r"enum \{\s*H_VERSION,(.*?)HEADER_WORDS", c, re.S).group(1)
        names = ["H_VERSION"] + [n.strip() for n in header.replace("\n", " ").split(",") if n.strip()]
        ts_header = dict(re.findall(r"(\w+): (\d+)", ts.split("export const KSS_HEADER = {")[1].split("}")[0]))
        ts_names = {"H_VERSION": "version", "H_FLAGS": "flags", "H_LOOP_CNT": "loopCount", "H_LIBKSS_LOOPS": "libkssLoops", "H_STOP": "stop", "H_FRAMES_LO": "framesLo",
                    "H_FRAMES_HI": "framesHi", "H_TRK_MIN": "trackMin", "H_TRK_MAX": "trackMax", "H_SONG": "song", "H_TYPE": "type", "H_MASK_A": "maskA", "H_MASK_B": "maskB",
                    "H_PSG_NOISE": "psgNoise", "H_PSG_ENV_PERIOD": "psgEnvPeriod", "H_PSG_ENV_SHAPE": "psgEnvShape", "H_OPLL_RHYTHM": "opllRhythm", "H_SNG_NOISE": "sngNoise",
                    "H_SNG_NOISE_FREQ": "sngNoiseFreq", "H_SNG_NOISE_VOLUME": "sngNoiseVolume", "H_CLOCK": "clock", "H_PSG_MIXER": "psgMixer", "H_INFO_COUNT": "infoCount"}
        self.assertEqual(names, list(ts_names))
        for index, name in enumerate(names):
            self.assertEqual(int(ts_header[ts_names[name]]), index, name)
        for const, text in (("CH_STRIDE = 12", "KSS_CHANNEL_STRIDE = 12"), ("HEADER_WORDS = 32", "KSS_HEADER_WORDS = 32")):
            self.assertIn(const, c)
            self.assertIn(text, ts)
        chips = dict(re.findall(r"CH_(\w+) = (\d+)", c))
        ts_chips = dict(re.findall(r"(\w+): (\d+)", ts.split("export const KSS_CH = {")[1].split("}")[0]))
        for c_name, ts_name in (("PSG", "psg"), ("SCC", "scc"), ("OPLL", "opll"), ("OPLL_RHY", "opllRhythm"), ("OPL", "opl"), ("OPL_ADPCM", "oplAdpcm"), ("SNG", "sng"), ("COUNT", "count")):
            self.assertEqual(chips[c_name], ts_chips[ts_name], c_name)
        flags = dict(re.findall(r"F_(\w+) = (0x[0-9a-f]+|\d+)", c))
        ts_flags = dict(re.findall(r"(\w+): (0x[0-9a-f]+|\d+)", ts.split("export const KSS_FLAG = {")[1].split("}")[0]))
        for c_name, ts_name in (("LOADED", "loaded"), ("PLAYING", "playing"), ("SEGA", "sega"), ("FMPAC", "fmpac"), ("MSX_AUDIO", "msxAudio"), ("SN76489", "sn76489"), ("KSSX", "kssx"), ("STEREO", "stereo"), ("MBK_MISSING", "mbkMissing")):
            self.assertEqual(int(flags[c_name], 0), int(ts_flags[ts_name], 0), c_name)


@unittest.skipUnless(KSS_WASM.exists() and shutil.which("node"), "the KSS engine is not built (scripts/fm-audio/build.sh kss) or node is missing")
class Wasm(unittest.TestCase):
    def test_the_tests_of_the_wasm_pass(self):
        # A test that hangs must not outlive this one (see test_fm_audio_pmd.py): the whole process group goes.
        proc = subprocess.Popen(["node", "--test", str(ROOT / "scripts/fm-audio/kss-test/kss-engine.test.mjs")], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                env={**os.environ}, start_new_session=True)
        try:
            out, err = proc.communicate(timeout=300)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.communicate()
            self.fail("kss-engine.test.mjs: no answer in 300 s (the process group was killed)")
        self.assertEqual(proc.returncode, 0, out[-4000:] + err[-2000:])
        self.assertRegex(out, r"# fail 0")


if __name__ == "__main__":
    unittest.main()
