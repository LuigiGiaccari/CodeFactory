import argparse
import json
import zipfile
from pathlib import Path


root = Path(__file__).resolve().parents[1]
version = json.loads((root / "package.json").read_text(encoding="utf-8"))["version"]
parser = argparse.ArgumentParser(description="Build the portable CodeFactory CLI archive.")
parser.add_argument("--output", type=Path, help="Override the destination archive path.")
target = parser.parse_args().output or root / "dist" / f"CodeFactory-CLI-{version}.zip"
target.parent.mkdir(parents=True, exist_ok=True)
engine_files = sorted((root / "packages" / "engine").glob("*.js"))
engine_files = [file for file in engine_files if not file.name.endswith(".test.js")]
engine_files.append(root / "packages" / "engine" / "APP_MEMORY.md")
engine_files.append(root / "packages" / "engine" / "ado-windows.ps1")
engine_files.extend(sorted((root / "packages" / "engine" / "skills").glob("*/SKILL.md")))
validator = root / "apps" / "cli" / "vendor" / "schemasafe"
validator_files = [validator / name for name in ("package.json", "LICENSE", "ORIGIN.md")]
validator_files.extend(sorted((validator / "src").glob("*.js")))
with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED) as archive:
    archive.write(root / "LICENSE", "LICENSE")
    for file in [root / "package.json", *sorted((root / "apps/cli").glob("*.js")), *engine_files, *validator_files]:
        archive.write(file, file.relative_to(root).as_posix())
    archive.write(root / "scripts/cli-launch.cjs", "codefactory-launch.cjs")
    launcher = zipfile.ZipInfo("codefactory")
    launcher.create_system = 3
    launcher.external_attr = 0o100755 << 16
    archive.writestr(launcher, '#!/bin/sh\nexec node "$(dirname "$0")/codefactory-launch.cjs" "$@"\n')
    archive.writestr("codefactory.cmd", '@echo off\r\nnode "%~dp0codefactory-launch.cjs" %*\r\n')
    archive.writestr("INSTALL.txt", "Install Node.js 22 or later. Extract this archive into a new directory.\nRun codefactory --help (codefactory.cmd on Windows).\nCheck with codefactory update. Install with codefactory update --install.\n")
print(target)
