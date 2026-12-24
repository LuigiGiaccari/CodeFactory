import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
import zipfile
from unittest.mock import MagicMock, Mock, patch


RUNNER = Path(__file__).resolve().parents[2] / "apps/editor/tests/installed.py"
runner = runpy.run_path(str(RUNNER))
install_vsix = runner["install_vsix"]
MEMBERS = {"package.json": 7, "engine/main.js": 32, "media/style.css": 12}


class VsixInstall(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.extensions = Path(scratch.name)
        self.staging = self.extensions / ".staging"
        self.published = self.extensions / "extension-1.0"
        self.now = 0

    def write(self, name, content="fixture"):
        path = self.extensions / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)

    def simulate(self, events, expected=MEMBERS, **limits):
        process = MagicMock(returncode=None)
        process.__enter__.return_value = process
        process.poll.side_effect = lambda: process.returncode
        clock = Mock()
        clock.monotonic.side_effect = lambda: self.now

        def advance(seconds):
            self.now += seconds
            if self.now > 600:
                self.fail("Installer did not enforce a deadline")
            event = events.get(self.now)
            if isinstance(event, int):
                process.returncode = event
            elif event is not None:
                event()

        clock.sleep.side_effect = advance
        with patch.dict(install_vsix.__globals__, time=clock, **limits), \
                patch.object(subprocess, "Popen", return_value=process), patch("builtins.print"):
            install_vsix(["Code.exe"], {}, self.extensions, expected)

    def test_slow_start_and_progressing_install_outlive_old_deadline(self):
        self.simulate({
            152: lambda: self.write("extensions.json"),
            365: lambda: self.write(".staging/package.json"),
            401: lambda: self.write(".staging/engine/main.js"),
            433: lambda: self.write(".staging/media/style.css"),
            437: lambda: self.staging.rename(self.published),
            448: 0,
        })
        self.assertEqual(self.now, 448)
        self.assertTrue((self.published / "engine/main.js").is_file())

    def test_staged_vsix_manifest_advances_install_before_payload_files(self):
        package = self.extensions / "fixture.vsix"
        with zipfile.ZipFile(package, "w") as archive:
            archive.writestr("extension/package.json", "{}")
            archive.writestr("[Content_Types].xml", "<Types/>")
            member_sizes = runner["staged_member_sizes"]
            self.assertEqual(member_sizes(archive), {"package.json": 2})
            archive.writestr("extension.vsixmanifest", "<PackageManifest/>")
            expected = member_sizes(archive)
        self.assertEqual(expected, {"package.json": 2, ".vsixmanifest": len("<PackageManifest/>")})
        self.simulate({2: lambda: self.write("extensions.json"),
                       7: lambda: self.write(".staging/.vsixmanifest"),
                       11: lambda: self.write(".staging/package.json"),
                       13: 0}, expected, INSTALL_PREPARE_SECONDS=6, INSTALL_IDLE_SECONDS=5)
        self.assertEqual(self.now, 13)

    def test_unrelated_files_do_not_end_startup(self):
        with self.assertRaisesRegex(TimeoutError, "did not initialize"):
            self.simulate({1: lambda: self.write("extensions.json.vsctmp"),
                           2: lambda: self.write(".staging/other.txt")}, INSTALL_PREPARE_SECONDS=4)
        self.assertEqual(self.now, 4)

    def test_slow_stream_advances_without_adding_filenames(self):
        member = ".staging/engine/main.js"
        self.simulate({1: lambda: self.write(member, ""),
                       130: lambda: self.write(member, "x" * 16),
                       270: lambda: self.write(member, "x" * 32),
                       310: 0})

    def test_metadata_growth_and_rewrites_do_not_extend_extraction(self):
        member = ".staging/package.json"
        with self.assertRaisesRegex(TimeoutError, "without install progress"):
            self.simulate({1: lambda: self.write(member),
                           3: lambda: self.write(member, "new"),
                           4: lambda: self.write(member, "fixture plus VS Code metadata")},
                          INSTALL_IDLE_SECONDS=5)
        self.assertEqual(self.now, 6)

    def test_registration_counts_once_even_after_all_files_are_visible(self):
        def register(name):
            self.write("extensions.json", json.dumps([{"identifier": {"id": name}}]))

        with self.assertRaisesRegex(TimeoutError, "without install progress"):
            self.simulate({1: lambda: self.write("extensions.json", "[]"),
                           2: lambda: self.write(".staging/package.json"),
                           4: lambda: register("fixture.other"),
                           6: lambda: register("codefactory-tools.codefactory-editor"),
                           9: lambda: register("codefactory-tools.codefactory-editor")},
                          expected={"package.json": 7}, INSTALL_IDLE_SECONDS=5)
        self.assertEqual(self.now, 11)

    def test_rewriting_the_profile_index_only_credits_its_first_publication(self):
        with self.assertRaisesRegex(TimeoutError, "0/3 package files"):
            self.simulate({4: lambda: self.write("extensions.json", "[]"),
                           6: lambda: self.write("extensions.json", "[{\"identifier\":"),
                           7: lambda: self.write("extensions.json", '[{"identifier":{"id":"fixture.other"}}]')},
                          INSTALL_PREPARE_SECONDS=5)
        self.assertEqual(self.now, 9)

    def test_rewrites_duplicates_and_directory_rename_do_not_extend_idle_time(self):
        with self.assertRaisesRegex(TimeoutError, "without install progress"):
            self.simulate({1: lambda: self.write(".staging/package.json"),
                           2: lambda: self.write(".staging/package.json"),
                           3: lambda: self.write("second/package.json"),
                           4: lambda: self.staging.rename(self.published)}, INSTALL_IDLE_SECONDS=5)
        self.assertEqual(self.now, 6)

    def test_extraction_progress_cannot_extend_total_limit(self):
        with self.assertRaisesRegex(TimeoutError, "total limit"):
            self.simulate({1: lambda: self.write(".staging/package.json"),
                           4: lambda: self.write(".staging/engine/main.js")}, INSTALL_WALL_SECONDS=5)
        self.assertEqual(self.now, 5)

    def test_installed_files_cannot_hide_a_nonzero_exit(self):
        for member in MEMBERS:
            self.write("extension-1.0/" + member)
        with self.assertRaises(subprocess.CalledProcessError) as failed:
            self.simulate({2: 17})
        self.assertEqual(failed.exception.returncode, 17)

    def test_hung_installer_is_reaped_on_timeout(self):
        popen = subprocess.Popen
        processes = []

        def launch(*args, **kwargs):
            processes.append(popen(*args, **kwargs))
            return processes[-1]

        with patch.object(subprocess, "Popen", launch), \
                patch.dict(install_vsix.__globals__, INSTALL_PREPARE_SECONDS=0), patch("builtins.print"):
            with self.assertRaises(TimeoutError):
                install_vsix([sys.executable, "-c", "import time; time.sleep(120)"],
                             os.environ.copy(), self.extensions, MEMBERS)
        self.assertIsNotNone(processes[0].returncode)
