"""scripts/ai-router-packages.py: the web app's `file:` dependencies and the root's
`pnpm.overrides` are what ai-router-assets.manifest.json says (ai-router-switch-2026-11-02.md).

    python3 -m unittest discover -s scripts/tests
"""
import subprocess
import sys
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "ai-router-packages.py"


class PackagesFollowTheManifest(unittest.TestCase):
    def test_the_package_files_are_what_the_manifest_says(self):
        done = subprocess.run([sys.executable, "-I", str(SCRIPT), "check"], capture_output=True, text=True)
        self.assertEqual((done.returncode, done.stdout.strip()), (0, "OK"), done.stderr)


if __name__ == "__main__":
    unittest.main()
