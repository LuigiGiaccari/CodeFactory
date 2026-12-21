"""Verify an existing CodeFactory CLI ZIP with the packaged-launcher tests."""
import argparse
import os
from pathlib import Path
import subprocess
import sys

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("archive", type=Path)
archive = parser.parse_args().archive.resolve(strict=True)
env = {**os.environ, "CODEFACTORY_TEST_CLI_ARCHIVE": str(archive), "CODEFACTORY_TEST_PYTHON": sys.executable}
root = Path(__file__).resolve().parents[3]
sys.exit(subprocess.run(["node", "scripts/run-tests.js", "--suite=cli"], cwd=root, env=env, check=False).returncode)
