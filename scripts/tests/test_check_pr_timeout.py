"""Windows regressions for the acceptance runner's subprocess handling."""
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch


@unittest.skipUnless(os.name == "nt", "Windows acceptance runner")
class RunnerCommands(unittest.TestCase):
    command = staticmethod(runpy.run_path(str(Path(__file__).resolve().parents[1] / "check-pr.py"))["command"])

    def test_capture_utf8_output(self):
        response = '{"title":"Read “café” in 工程"}'
        emit = f"import sys; sys.stdout.buffer.write({response.encode('utf-8')!r})"
        for timeout in (None, 10):
            with self.subTest(timeout=timeout):
                self.assertEqual(self.command(sys.executable, "-c", emit, capture=True, timeout=timeout), response)

    def test_batch_status_and_output(self):
        with tempfile.TemporaryDirectory() as directory:
            batch = Path(directory) / "fixture.cmd"
            batch.write_text("@echo off\necho %~1\nexit /b %2\n")
            self.assertEqual(self.command(batch, "two words", 0, cwd=directory, capture=True, timeout=10), "two words")
            with self.assertRaises(subprocess.CalledProcessError) as failure:
                self.command(batch, "two words", 23, capture=True, timeout=10)
            self.assertEqual(failure.exception.returncode, 23)
            self.assertEqual(failure.exception.stdout.strip(), "two words")

    def test_timed_out_descendant_releases_file(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            script = str(Path(__file__).resolve())
            stop, held = root / "stop", root / "held"
            with subprocess.Popen([sys.executable, script, "sentinel", str(root)]) as sentinel:
                communicate = subprocess.Popen.communicate
                def after_holder_starts(process, *args, **kwargs):
                    if kwargs.get("timeout") is not None:
                        deadline = time.monotonic() + 30
                        while not held.exists() and time.monotonic() < deadline:
                            time.sleep(.025)
                        self.assertTrue(held.exists(), "descendant never opened its file")
                    return communicate(process, *args, **kwargs)
                try:
                    # Measure a real timeout only after fixture startup, even on a busy runner.
                    with patch.object(subprocess.Popen, "communicate", after_holder_starts):
                        with self.assertRaises(subprocess.TimeoutExpired):
                            self.command(sys.executable, script, "parent", root, timeout=.05)
                    held.unlink()
                    self.assertIsNone(sentinel.poll())
                finally:
                    stop.touch()
                    # The stop file also releases the holder when run against the unfixed launcher.
                    sentinel.wait(timeout=10)
                    for _ in range(100):
                        if not held.exists():
                            break
                        try:
                            held.unlink()
                        except PermissionError:
                            time.sleep(.05)


if __name__ == "__main__":
    if len(sys.argv) == 1:
        unittest.main()
    else:
        role, directory = sys.argv[1:]
        root = Path(directory)
        if role == "parent":
            subprocess.run([sys.executable, __file__, "intermediate", directory], check=True)
            time.sleep(20)
        elif role == "intermediate":
            subprocess.Popen([sys.executable, __file__, "holder", directory],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            with (root / ("held" if role == "holder" else "control")).open("w"):
                end = time.monotonic() + 20
                while not (root / "stop").exists() and time.monotonic() < end:
                    time.sleep(.05)
