"""The AI-Router repository's copy of the worker's rows is this table's.

The ai-worker's tests there read the rows of the settings table marked `a`
(the ones ai-worker.env gets) from a copy, apps/ai-worker/tests/
worker-settings-rows.txt, because the table lives here with the installer.
Its test_worker_settings_rows_copy.py holds the same fingerprint as this one.
Change a row here, and the copy there, and the fingerprint in both tests
(ai-router-split-2026-11-02.md)."""

import hashlib
import re
import unittest
from pathlib import Path

TABLE = Path(__file__).resolve().parents[2] / "setup" / "host" / "10-settings.sh"
ROW = re.compile(r"^([A-Z][A-Z0-9_]*)\|([a-z]+)\|([^|]*)\|")
FINGERPRINT = "e3e6f44971488e91"


class WorkerRowsCopy(unittest.TestCase):
    def test_the_rows_for_the_worker_are_the_ones_the_copy_has(self):
        rows = [line for line in TABLE.read_text(encoding="utf-8").splitlines() if (m := ROW.match(line)) and "a" in m.group(2)]
        self.assertEqual(len(rows), 10)
        digest = hashlib.sha256("\n".join(rows).encode()).hexdigest()[:16]
        self.assertEqual(digest, FINGERPRINT, "the table's rows for ai-worker.env changed: change the copy in the AI-Router repository (apps/ai-worker/tests/worker-settings-rows.txt) and the fingerprint in both tests")


if __name__ == "__main__":
    unittest.main()
