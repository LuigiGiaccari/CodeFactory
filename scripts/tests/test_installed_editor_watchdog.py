import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch


SCRIPT = Path(__file__).resolve().parents[2] / "apps/editor/tests/installed.py"
RUNNER = runpy.run_path(str(SCRIPT))
PHASES = json.loads(SCRIPT.with_name("installed-checkpoints.json").read_text(encoding="utf-8"))


class EditorWatchdog(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.now = 0
        self.status = None

    def observe(self, events, group="workflows", wall=12, idle=3, tick=None):
        process = Mock(args=["editor"])
        def poll():
            while events and events[0][0] <= self.now:
                _, kind, value = events.pop(0)
                if kind == "exit":
                    self.status = value
                else:
                    with (self.root / ("verified.txt" + kind)).open("ab") as output:
                        output.write(value)
            return self.status
        def sleep(seconds):
            wake = self.now + (seconds if tick is None else tick)
            self.now = min(events[0][0], wake) if events else wake
        process.poll.side_effect = poll
        clock = Mock()
        clock.monotonic.side_effect = lambda: self.now
        clock.sleep.side_effect = sleep
        wait = RUNNER["wait_for_editor"]
        with patch.dict(wait.__globals__, time=clock, WORKFLOW_WALL_SECONDS=wall, WORKFLOW_IDLE_SECONDS=idle,
                        OTHER_GROUP_SECONDS=wall, RECEIPT_GRACE_SECONDS=1):
            wait(process, self.root, group, "streamed")

    def phase(self, at, index):
        return (at, ".progress", (PHASES[index] + "\n").encode())

    def test_completed_phases_extend_workflows_and_include_the_last_phase_with_the_receipt(self):
        events = [self.phase(120 * (n + 1), n) for n in range(5)]
        events.extend([(600, "", b"streamed"), (600, "exit", 0)])
        with patch("builtins.print") as log:
            self.observe(events, wall=RUNNER["WORKFLOW_WALL_SECONDS"], idle=RUNNER["WORKFLOW_IDLE_SECONDS"], tick=15)
        self.assertIn(PHASES[4], log.call_args.args[0])
        self.assertEqual(self.now, 600)

    def test_unrecognized_partial_repeated_and_out_of_order_records_do_not_renew(self):
        events = [self.phase(.5, 1), self.phase(1, 1), self.phase(1.5, 0), (2, ".progress", b"unrecognized\n\xff\n"),
                  (2.5, ".progress", PHASES[2].encode())]
        with self.assertRaisesRegex(TimeoutError, PHASES[1]), patch("builtins.print") as log:
            self.observe(events)
        self.assertEqual(self.now, 3.5)
        self.assertEqual(log.call_count, 1)

    def test_terminal_receipt_racing_a_poll_keeps_its_last_checkpoint(self):
        terminal = self.root / "verified.txt"
        original = Path.read_bytes
        def publish(path):
            if path == terminal:
                # The driver completes the final phase and publishes success while we poll.
                (self.root / "verified.txt.progress").write_text(PHASES[-1] + "\n", encoding="utf-8")
                terminal.write_bytes(b"streamed")
            return original(path)
        with patch.object(Path, "read_bytes", publish), patch("builtins.print") as log:
            self.observe([(0, "exit", 0)])
        self.assertIn(PHASES[-1], log.call_args.args[0])

    def test_even_new_checkpoints_do_not_extend_the_wall_limit(self):
        events = [self.phase(n + 1, n) for n in range(5)]
        with self.assertRaisesRegex(TimeoutError, "total limit"), patch("builtins.print"):
            self.observe(events, wall=5)

    def test_exit_can_precede_receipt_and_missing_receipt_fails_promptly(self):
        self.observe([(1, "exit", 0), (1.5, "", b"streamed")])
        (self.root / "verified.txt").unlink()
        with self.assertRaisesRegex(AssertionError, "missing test receipt"):
            self.observe([])
        self.assertEqual(self.now, 2.5)

    def test_language_receipt_can_precede_a_slow_exit(self):
        self.observe([(.25, "", b"streamed"), (4, "exit", 0)], group="language", wall=5)
        self.assertEqual(self.now, 4)

    def test_completed_workflows_allow_measured_editor_shutdown(self):
        events = [self.phase(n * 120, n - 1) for n in range(1, 5)]
        events.extend([(547.6, "", b"streamed"), (585.95, "exit", 0)])
        with patch("builtins.print"):
            self.observe(events, wall=RUNNER["WORKFLOW_WALL_SECONDS"], idle=RUNNER["WORKFLOW_IDLE_SECONDS"], tick=15)
        self.assertEqual(self.now, 585.95)

    def test_receipt_does_not_extend_the_total_limit_for_quit(self):
        with self.assertRaisesRegex(TimeoutError, "total limit; last completed: test receipt"):
            self.observe([(2, "", b"streamed"), (6, "exit", 0)], wall=5, idle=10)
        self.assertEqual(self.now, 5)

    def test_real_errors_and_bad_exit_codes_take_precedence_over_a_receipt(self):
        for suffix in (".error", ".driver-error"):
            with self.subTest(suffix=suffix), self.assertRaisesRegex(AssertionError, "native failure"), patch("builtins.print") as log:
                self.observe([self.phase(0, 0), (0, "", b"streamed"), (0, suffix, b"native failure"), (0, "exit", 9)])
            self.assertIn(PHASES[0], log.call_args.args[0])
            (self.root / ("verified.txt" + suffix)).unlink()
            (self.root / "verified.txt").unlink()
        with self.assertRaises(subprocess.CalledProcessError) as failed, patch("builtins.print"):
            self.observe([(0, "", b"streamed")])
        self.assertEqual(failed.exception.returncode, 9)

    def test_exit_and_progress_without_the_exact_receipt_cannot_pass(self):
        with self.assertRaisesRegex(AssertionError, "unexpected test receipt"), patch("builtins.print"):
            self.observe([self.phase(0, 0), (0, "", b"activated"), (0, "exit", 0)])

    @unittest.skipUnless(os.name == "nt", "Windows sharing violations")
    def test_locked_error_receipt_is_retried_before_accepting_success(self):
        error = self.root / "verified.txt.error"
        original = Path.read_bytes
        attempts = 0
        def read(path):
            nonlocal attempts
            if path == error:
                attempts += 1
                if attempts == 1:
                    raise PermissionError(13, "Permission denied")
            return original(path)
        with patch.object(Path, "read_bytes", read), self.assertRaisesRegex(AssertionError, "real failure"):
            self.observe([(0, "", b"streamed"), (0, ".error", b"real failure"), (0, "exit", 0)])
        self.assertEqual(attempts, 2)

    def test_receipt_with_stalled_quit_fails_and_reaps_the_launched_child(self):
        (self.root / "verified.txt").write_bytes(b"streamed")
        command = [sys.executable, "-c", "import time; time.sleep(120)"]
        launched = []
        popen = subprocess.Popen
        def launch(*args, **kwargs):
            process = popen(*args, **kwargs)
            launched.append(process)
            return process
        run = RUNNER["run_editor"]
        with patch.object(subprocess, "Popen", launch), patch.dict(run.__globals__, WORKFLOW_IDLE_SECONDS=.25):
            with self.assertRaisesRegex(TimeoutError, "did not quit"):
                run(command, os.environ.copy(), self.root, "workflows", "streamed")
        self.assertIsNotNone(launched[0].returncode)
