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
suites = [Path(__file__).with_name(name) for name in ("packaged.test.js", "conversation.test.js")]
sys.exit(subprocess.run(["node", "--test", *map(str,suites)], env=env, check=False).returncode)
