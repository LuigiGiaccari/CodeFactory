"""Exercise the acceptance partition with small test suites in a disposable project."""
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]


class SuiteDiscovery(unittest.TestCase):
    def test_acceptance_lanes_partition_default_discovery(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "new project"
            runner = project / "scripts/run-tests.js"
            packaged = project / "apps/cli/tests/packaged.py"
            for target in (runner, packaged):
                target.parent.mkdir(parents=True)
                shutil.copyfile(ROOT / target.relative_to(project), target)
            (project / "package.json").write_text('{"type":"module"}')
            suites = ["tests/core.test.js", "packages/new-package/new.test.js",
                      "apps/new-app/tests/future.test.mjs", "apps/cli/tests/portable.test.js",
                      "apps/cli/tests/future.test.cjs"]
            for name in suites:
                file = project / name
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_text(f'console.log("DISCOVERED {name}");')
            archive = project / "fixture.zip"
            archive.touch()

            def discover(command, cwd=project):
                result = subprocess.run(command, cwd=cwd, check=True, capture_output=True,
                                        encoding="utf-8", timeout=60)
                return re.findall(r"DISCOVERED (\S+)", result.stdout)

            all_tests = discover(["node", runner])
            engine = discover(["node", runner, "--suite=engine"])
            cli = discover([sys.executable, packaged, archive], cwd=Path(tmp))
            self.assertCountEqual(all_tests, suites)
            self.assertCountEqual(cli, [name for name in suites if name.startswith("apps/cli/")])
            self.assertCountEqual(engine + cli, all_tests)
            self.assertCountEqual(discover(["node", runner, "--test-concurrency=1", suites[0]]), [suites[0]])
