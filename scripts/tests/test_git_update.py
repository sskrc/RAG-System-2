"""git-update.sh の試験: 名前の読み方・拒むファイル・main だけで動くこと。"""
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class GitUpdate(unittest.TestCase):
    def setUp(self):
        base = Path(tempfile.mkdtemp(prefix="rag-git-update-"))
        self.addCleanup(shutil.rmtree, base)
        self.repo, self.remote, self.home = base / "repo", base / "remote.git", base / "home"
        self.home.mkdir()
        subprocess.run(["git", "init", "-q", "--bare", "-b", "main", self.remote], check=True)
        subprocess.run(["git", "init", "-q", "-b", "main", self.repo], check=True)
        for key, value in {"user.name": "t", "user.email": "t@example.com", "commit.gpgsign": "false"}.items():
            self.git("config", key, value)
        self.git("remote", "add", "origin", str(self.remote))
        shutil.copy(ROOT / "git-update.sh", self.repo)
        self.write("始め 1.txt", "a\n" * 50)
        self.git("add", "-A")
        self.git("commit", "-qm", "first")
        self.git("push", "-q", "origin", "main")

    def env(self):
        import os
        return {"PATH": os.environ["PATH"], "HOME": str(self.home), "GIT_CONFIG_NOSYSTEM": "1"}

    def git(self, *args):
        return subprocess.run(["git", "-C", self.repo, *args], check=True, text=True, capture_output=True, env=self.env()).stdout

    def write(self, name, text):
        (self.repo / name).parent.mkdir(parents=True, exist_ok=True)
        (self.repo / name).write_text(text)

    def update(self, *args):
        return subprocess.run(["./git-update.sh", *args], cwd=self.repo, text=True, capture_output=True, env=self.env())

    def committed(self):
        return sorted(filter(None, self.git("show", "-z", "--name-only", "--no-renames", "--format=", "origin/main").split("\0")))

    def test_names_that_git_would_quote(self):
        self.write("始め 1.txt", "b\n")
        self.write("新しい [a]\n名前.txt", "c\n")
        run = self.update("m", ".", "--include-untracked")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(self.committed(), ["始め 1.txt", "新しい [a]\n名前.txt"])

    def test_a_rename_carries_both_sides(self):
        self.git("mv", "始め 1.txt", "後 -> 2.txt")
        run = self.update("m", ".")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(self.committed(), ["始め 1.txt", "後 -> 2.txt"])

    def test_a_big_file_and_a_secret_are_refused_whatever_their_name(self):
        for name, text in (("大きい.bin", "x" * (2 << 20)), ("鍵 の.pem", "x"), ("設定.toml", "x")):
            self.write(name, text)
            run = self.update("m", name, "--include-untracked", "--max-size-mb", "1")
            self.assertEqual(run.returncode, 1, name)
            self.assertIn(name, run.stderr)
            (self.repo / name).unlink()

    def test_another_branch_is_refused_before_anything_is_committed(self):
        self.git("checkout", "-qb", "other")
        self.write("始め 1.txt", "b\n")
        head = self.git("rev-parse", "HEAD")
        for branch in ("other", "detached"):
            if branch == "detached":
                self.git("checkout", "-q", "--detach")
            run = self.update("m", ".")
            self.assertEqual(run.returncode, 1)
            self.assertIn("main", run.stderr)
            self.assertEqual(self.git("rev-parse", "HEAD"), head)


if __name__ == "__main__":
    unittest.main()
