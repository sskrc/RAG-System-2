"""scripts/assets-dist.py: which bundles a node takes, and an unpack that
leaves a bundle whose marker has its sha256 (architecture-review-assets-dist-2026-10-18.md).

    python3 -m unittest discover -s scripts/tests
"""
import hashlib
import importlib.util
import io
import json
import tarfile
import tempfile
import unittest
from pathlib import Path

SPEC = importlib.util.spec_from_file_location("assets_dist", Path(__file__).resolve().parents[1] / "assets-dist.py")
assets_dist = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(assets_dist)

ROOT = Path(__file__).resolve().parents[2]


def bundle_archive(directory, files):
    """A gzip tar of `files` ({name: bytes}) and its sha256, in `directory`."""
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as tar:
        for name, data in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    data = buffer.getvalue()
    sha = hashlib.sha256(data).hexdigest()
    (Path(directory) / f"{sha}.tar.gz").write_bytes(data)
    return sha


class Selection(unittest.TestCase):
    def test_a_cpu_machine_takes_its_cpu_builds_the_sources_and_its_models(self):
        manifest = json.loads((ROOT / "native-stack.manifest.json").read_text())
        selection = assets_dist.parse_selection(["machine=x86_64", "backend=cpu", "component=llama,whisper,source"])
        names = {bundle["name"] for bundle in assets_dist.selected(manifest["bundles"], selection)}
        self.assertEqual(names, {"native-src.tar.gz", "llama.cpp-b10087-cpu.tar.gz", "whisper.cpp-v1.9.1-cpu.tar.gz"})
        models = {Path(entry["path"]).name for entry in assets_dist.selected(manifest["files"], selection)}
        self.assertEqual(models, {"ggml-large-v3-turbo.bin", "bge-m3-q8_0.gguf"})

    def test_an_nvidia_machine_adds_cuda_and_vulkan_and_no_arm64_or_rocm(self):
        manifest = json.loads((ROOT / "native-stack.manifest.json").read_text())
        selection = assets_dist.parse_selection(["machine=x86_64", "backend=cpu,cuda,vulkan", "component=llama,whisper,source"])
        names = {bundle["name"] for bundle in assets_dist.selected(manifest["bundles"], selection)}
        self.assertIn("llama.cpp-b10087-cuda13.2.tar.gz", names)
        self.assertIn("whisper.cpp-cuda13.2.tar.gz", names)
        self.assertIn("whisper.cpp-rocm-v1.8.4-vulkan.tar.gz", names)
        self.assertFalse(any("arm64" in name or "rocm-gfx" in name or "openvino" in name for name in names), names)

    def test_an_ai_node_with_whisper_takes_no_llama(self):
        manifest = json.loads((ROOT / "native-stack.manifest.json").read_text())
        selection = assets_dist.parse_selection(["machine=x86_64", "backend=cpu", "component=whisper,source"])
        chosen = assets_dist.selected(manifest["bundles"] + manifest["files"], selection)
        self.assertFalse(any(entry.get("component") == "llama" for entry in chosen), chosen)

    def test_every_bundle_of_the_manifests_has_a_place_and_a_digest(self):
        for name in ("native-stack.manifest.json", "web-assets.manifest.json"):
            manifest = json.loads((ROOT / name).read_text())
            self.assertEqual(manifest["version"], 2)
            for bundle in manifest["bundles"]:
                self.assertRegex(bundle["sha256"], r"^[0-9a-f]{64}$", bundle["name"])
                self.assertTrue(bundle["dir"] and not bundle["dir"].startswith("/"), bundle)


class Unpack(unittest.TestCase):
    def test_a_bundle_is_unpacked_once_and_replaced_when_it_changes(self):
        with tempfile.TemporaryDirectory() as cache, tempfile.TemporaryDirectory() as root:
            first = bundle_archive(cache, {"bin/tool": b"one"})
            bundle = {"name": "t.tar.gz", "dir": "pre/tool", "sha256": first}
            archive = Path(cache) / f"{first}.tar.gz"
            self.assertTrue(assets_dist.unpack_bundle(bundle, archive, root))
            self.assertEqual((Path(root) / "pre/tool/bin/tool").read_bytes(), b"one")
            self.assertFalse(assets_dist.unpack_bundle(bundle, archive, root), "the marker matches: left")
            second = bundle_archive(cache, {"bin/tool": b"two"})
            bundle["sha256"] = second
            self.assertTrue(assets_dist.unpack_bundle(bundle, Path(cache) / f"{second}.tar.gz", root))
            self.assertEqual((Path(root) / "pre/tool/bin/tool").read_bytes(), b"two")
            self.assertEqual(sorted(p.name for p in (Path(root) / "pre").iterdir()), ["tool"], "no staging or old copy left")

    def test_a_bundle_cannot_write_outside_its_directory(self):
        with tempfile.TemporaryDirectory() as cache, tempfile.TemporaryDirectory() as root:
            sha = bundle_archive(cache, {"../escape": b"x"})
            bundle = {"name": "bad.tar.gz", "dir": "pre/bad", "sha256": sha}
            with self.assertRaises(tarfile.TarError):
                assets_dist.unpack_bundle(bundle, Path(cache) / f"{sha}.tar.gz", root)
            self.assertFalse((Path(root) / "pre/escape").exists())

    def test_a_model_is_placed_by_its_digest(self):
        with tempfile.TemporaryDirectory() as cache, tempfile.TemporaryDirectory() as root:
            data = b"model"
            sha = hashlib.sha256(data).hexdigest()
            source = Path(cache) / sha
            source.write_bytes(data)
            entry = {"path": "native/x/models/m.bin", "sha256": sha}
            self.assertTrue(assets_dist.place_file(entry, source, root))
            self.assertEqual((Path(root) / entry["path"]).read_bytes(), data)
            self.assertFalse(assets_dist.place_file(entry, source, root))


if __name__ == "__main__":
    unittest.main()
