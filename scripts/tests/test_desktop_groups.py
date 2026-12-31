import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zipfile


@unittest.skipUnless(os.name == "nt", "Desktop acceptance requires Windows")
class DesktopGroups(unittest.TestCase):
    def test_groups_share_installation_and_propagate_failures(self):
        main = runpy.run_path(str(Path(__file__).resolve().parents[1] / "check-pr.py"))["main"]
        groups = ["setup", "conversations", "queue", "navigation", "drafts", "workspace"]
        for failure in (None, "engine", *groups):
            with self.subTest(failure=failure), TemporaryDirectory() as work:
                root = Path(work)
                launches = []
                engine = []

                def command(*args, **kwargs):
                    if args[:2] == ("git", "rev-parse"):
                        return "test-head"
                    if args[:2] == ("git", "archive"):
                        with zipfile.ZipFile(args[4], "w") as archive:
                            archive.writestr("package.json", '{"version":"1"}')
                    elif args[1] == "scripts/run-tests.js":
                        engine.append((args[2], kwargs["timeout"], kwargs["idle_timeout"]))
                        if failure == "engine":
                            raise subprocess.TimeoutExpired(args, kwargs["idle_timeout"])
                    elif args[1] == "apps/desktop/package.py":
                        package = kwargs["cwd"] / "apps/desktop/dist/CodeFactory-Desktop-1-windows-x64.zip"
                        package.parent.mkdir(parents=True)
                        with zipfile.ZipFile(package, "w"):
                            pass
                    elif args[1] == "apps/desktop/tests/packaged.cjs":
                        exe, flag, group = args[2:]
                        self.assertEqual(flag, "--group")
                        self.assertEqual(kwargs["timeout"], 1320)
                        self.assertEqual(kwargs["idle_timeout"], 240)
                        launches.append((exe, group))
                        if group == failure:
                            raise subprocess.CalledProcessError(1, args)
                    return ""

                argv = ["check-pr.py", "--electron-dist", work, "--playwright", work, "--vscode", work]
                with patch("builtins.print"), patch.object(sys, "argv", argv), patch.dict(
                    main.__globals__, ROOT=root, CHECKS=("engine", "desktop-windows"), command=command,
                    inspect_package=lambda *args: "test-digest"
                ):
                    self.assertEqual(main(), int(failure is not None))
                self.assertEqual(engine, [("--suite=engine", 1320, 240)])
                expected = groups[:groups.index(failure) + 1] if failure in groups else groups
                self.assertEqual([group for exe, group in launches], expected)
                self.assertEqual(len({exe for exe, group in launches}), 1)
                receipt, = root.glob("dist/pr-checks/test-head/*/results.json")
                self.assertEqual(json.loads(receipt.read_text())["checks"], {
                    "engine": "failure" if failure == "engine" else "success",
                    "desktop-windows": "failure" if failure in groups else "success",
                })
