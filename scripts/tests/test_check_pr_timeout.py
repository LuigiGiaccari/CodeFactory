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


def wait_for_holder(root):
    deadline = time.monotonic() + 30
    while not (root / "held").exists():
        if time.monotonic() >= deadline:
            raise TimeoutError("descendant never opened its file")
        time.sleep(.025)


def stop_holders(root):
    # Let the fixture clean up even when the runner under test leaves a holder alive.
    (root / "stop").touch()
    for _ in range(100):
        try:
            (root / "held").unlink(missing_ok=True)
            return
        except PermissionError:
            time.sleep(.05)


@unittest.skipUnless(os.name == "nt", "Windows acceptance runner")
class RunnerCommands(unittest.TestCase):
    command = staticmethod(runpy.run_path(str(Path(__file__).resolve().parents[1] / "check-pr.py"))["command"])

    def test_capture_utf8_output(self):
        response = '{"title":"Read “café” in 工程"}'
        emit = f"import sys; sys.stdout.buffer.write({response.encode('utf-8')!r})"
        for timeout in (None, 10):
            with self.subTest(timeout=timeout):
                self.assertEqual(self.command(sys.executable, "-c", emit, capture=True, timeout=timeout), response)

    def test_silent_command_hits_idle_deadline(self):
        with tempfile.TemporaryFile() as output:
            with self.assertRaises(subprocess.TimeoutExpired) as failure:
                self.command(sys.executable, "-c", "import time; time.sleep(20)",
                             timeout=10, idle_timeout=1, stdout=output)
            self.assertEqual(failure.exception.timeout, 1)

    def test_output_extends_only_the_idle_deadline(self):
        script = "import time\nfor _ in range(10):\n print('checkpoint', flush=True); time.sleep(.5)"
        with tempfile.TemporaryFile() as output:
            with self.assertRaises(subprocess.TimeoutExpired) as failure:
                self.command(sys.executable, "-c", script, timeout=4, idle_timeout=2, stdout=output)
            self.assertEqual(failure.exception.timeout, 4)
            self.assertGreater(output.tell(), 0)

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
            held = root / "held"
            with subprocess.Popen([sys.executable, script, "sentinel", str(root)]) as sentinel:
                communicate = subprocess.Popen.communicate
                def after_holder_starts(process, *args, **kwargs):
                    if kwargs.get("timeout") is not None:
                        wait_for_holder(root)
                    return communicate(process, *args, **kwargs)
                try:
                    # Measure a real timeout only after fixture startup, even on a busy runner.
                    with patch.object(subprocess.Popen, "communicate", after_holder_starts):
                        with self.assertRaises(subprocess.TimeoutExpired):
                            self.command(sys.executable, script, "parent", root, timeout=.05)
                    held.unlink()
                    self.assertIsNone(sentinel.poll())
                finally:
                    stop_holders(root)
                    sentinel.wait(timeout=10)

    def test_completed_launcher_releases_descendant_file(self):
        for status in (0, 23):
            with self.subTest(status=status), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                args = [sys.executable, __file__, "parent", directory, str(status)]
                try:
                    if status:
                        with self.assertRaises(subprocess.CalledProcessError) as failure:
                            self.command(*args, timeout=40)
                        self.assertEqual(failure.exception.returncode, status)
                    else:
                        self.command(*args, timeout=40)
                    (root / "held").unlink()
                finally:
                    stop_holders(root)


if __name__ == "__main__":
    if len(sys.argv) == 1:
        unittest.main()
    else:
        role, directory = sys.argv[1:3]
        root = Path(directory)
        if role == "parent":
            subprocess.run([sys.executable, __file__, "intermediate", directory], check=True)
            if len(sys.argv) > 3:
                wait_for_holder(root)
                sys.exit(int(sys.argv[3]))
            time.sleep(20)
        elif role == "intermediate":
            subprocess.Popen([sys.executable, __file__, "holder", directory],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            with (root / ("held" if role == "holder" else "control")).open("w"):
                end = time.monotonic() + 20
                while not (root / "stop").exists() and time.monotonic() < end:
                    time.sleep(.05)
