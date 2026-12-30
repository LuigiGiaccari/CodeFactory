"""Verify an existing CodeFactory CLI ZIP with the packaged-launcher tests."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("archive", type=Path)
archive = parser.parse_args().archive.resolve(strict=True)
env = {**os.environ, "CODEFACTORY_TEST_CLI_ARCHIVE": str(archive), "CODEFACTORY_TEST_PYTHON": sys.executable}
root = Path(__file__).resolve().parents[3]
node = shutil.which("node") or "node"
with tempfile.TemporaryDirectory(prefix="codefactory-cli-runner-") as scratch:
    # Each Windows fixture hardlinks process.execPath into its private PATH.
    # Across volumes, stage Node once instead of copying it for every test.
    if os.name == "nt" and Path(node).resolve().drive.lower() != Path(scratch).resolve().drive.lower():
        node = shutil.copyfile(node, Path(scratch) / "node.exe")
    sys.exit(subprocess.run([node, "scripts/run-tests.js", "--suite=cli"], cwd=root, env=env, check=False).returncode)
