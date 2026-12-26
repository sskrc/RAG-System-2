"""check-private-info.py の試験。見つけるべき値は、このファイル自身が見つからないように組み立てる。"""
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class PrivateInfo(unittest.TestCase):
    def setUp(self):
        self.repo = Path(tempfile.mkdtemp(prefix="rag-private-info-"))
        self.addCleanup(shutil.rmtree, self.repo)
        subprocess.run(["git", "init", "-q", self.repo], check=True)
        (self.repo / "scripts").mkdir()
        self.allow("")

    def allow(self, text):
        (self.repo / "scripts/private-info-allow.txt").write_text(text)

    def check(self, text):
        (self.repo / "docs.md").write_text(text)
        run = subprocess.run([sys.executable, ROOT / "scripts/check-private-info.py", self.repo], text=True, capture_output=True)
        return run.returncode, run.stdout

    def test_the_closed_networks_and_the_homes_are_found(self):
        for value in (".".join(["100", "101", "2", "3"]), ".".join(["192", "168", "77", "8"]),
                      ".".join(["10", "11", "12", "13"]), "/ho" + "me/someone"):
            for text in (f"http://{value}:80/", f"`{value}`", f"値は{value}。", f"{value}/x"):
                rc, out = self.check(text)
                self.assertEqual(rc, 1, text)
                self.assertIn(f"docs.md:1: {value}", out)

    def test_documentation_values_and_versions_are_not(self):
        for text in ("192.0.2.10 198.51.100.1 203.0.113.9 example.com", "100.200.1.1", "v1.10.2.3.4 1.192.168.5.6", "/home/<name> $HOME/x /home/..."):
            self.assertEqual(self.check(text)[0], 0, text)

    def test_the_allow_list_needs_a_reason_and_something_to_allow(self):
        value = ".".join(["192", "168", "77", "8"])
        self.allow(f"docs.md {value} # 見本\n")
        self.assertEqual(self.check(value)[0], 0)
        rc, out = self.check("nothing")
        self.assertEqual(rc, 1)
        self.assertIn("private-info-allow.txt:1", out)
        self.allow(f"docs.md {value}\n")
        self.assertEqual(self.check(value)[0], 1)


if __name__ == "__main__":
    unittest.main()
