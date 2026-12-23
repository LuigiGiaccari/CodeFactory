import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
import zipfile
from unittest.mock import patch


class InstalledEditorGroups(unittest.TestCase):
    def setUp(self):
        script = Path(__file__).resolve().parents[2] / "apps/editor/tests/installed.py"
        self.main = runpy.run_path(str(script))["main"]

    def groups(self, environment, options=(), fail=None):
        calls = []

        def run_group(exe, package, scratch, name, env):
            calls.append((name, bool(env.get("CODEFACTORY_QA_LANGUAGE_ONLY"))))
            if name == fail:
                raise subprocess.CalledProcessError(1, ["Code.exe"])

        with patch.dict(os.environ, environment, clear=True), patch.dict(self.main.__globals__, run_group=run_group):
            args = ["Code.exe", "editor.vsix", "scratch", *options]
            if fail:
                with self.assertRaises(subprocess.CalledProcessError):
                    self.main(args)
            else:
                self.main(args)
        return calls

    def test_native_groups_and_explicit_workflow_overrides_language_only(self):
        native = {"CODEFACTORY_QA_NATIVE_UI": "1"}
        self.assertEqual(self.groups(native), [("workflows", False), ("language", True)])
        language_only = {**native, "CODEFACTORY_QA_LANGUAGE_ONLY": "1"}
        self.assertEqual(self.groups(language_only), [("language", True)])
        self.assertEqual(self.groups(language_only, ["--group", "workflows"]), [("workflows", False)])
        self.assertEqual(self.groups({}), [("activation", False)])

    def test_neither_group_can_hide_a_failure(self):
        native = {"CODEFACTORY_QA_NATIVE_UI": "1"}
        self.assertEqual(self.groups(native, fail="workflows"), [("workflows", False)])
        self.assertEqual(self.groups(native, fail="language"), [("workflows", False), ("language", True)])


    @unittest.skipUnless(os.name == "nt", "The PR acceptance runner requires Windows")
    def test_pr_check_records_one_vscode_status_after_independent_group_budgets(self):
        main = runpy.run_path(str(Path(__file__).resolve().parents[1] / "check-pr.py"))["main"]
        with TemporaryDirectory() as work:
            root = Path(work)
            argv = ["check-pr.py", "--electron-dist", work, "--playwright", work, "--vscode", work]

            def command(*args, **kwargs):
                if args[:2] == ("git", "archive"):
                    with zipfile.ZipFile(args[4], "w") as archive:
                        archive.writestr("package.json", '{"version":"1"}')
                elif args[:2] == ("git", "rev-parse"):
                    return "test-head"
                elif args[1] == "apps/editor/package.py":
                    package = kwargs["cwd"] / "apps/editor/dist/CodeFactory-Editor-1.vsix"
                    package.parent.mkdir(parents=True)
                    package.touch()
                elif args[1] == "apps/editor/tests/installed.py":
                    group = args[args.index("--group") + 1]
                    launches.append((group, kwargs["timeout"]))
                    if group == failure:
                        raise subprocess.CalledProcessError(1, args)
                return ""

            for failure in (None, "language"):
                launches = []
                with self.subTest(failure=failure), patch("builtins.print"), patch.object(sys, "argv", argv), patch.dict(
                    main.__globals__, ROOT=root, CHECKS=("vscode",), command=command, inspect_package=lambda *args: "test-digest"
                ):
                    self.assertEqual(main(), int(failure is not None))
                    runner = self.main.__globals__
                    overhead = runner["INSTALL_WALL_SECONDS"] + 60
                    self.assertEqual(launches, [("workflows", overhead + runner["WORKFLOW_WALL_SECONDS"]),
                                                ("language", overhead + runner["OTHER_GROUP_SECONDS"])])
                    receipt, = root.glob("dist/pr-checks/test-head/*/results.json")
                    self.assertEqual(json.loads(receipt.read_text())["checks"], {"vscode": "failure" if failure else "success"})
                    receipt.unlink()
