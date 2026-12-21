"""Build and test a committed snapshot on Windows and optionally publish its PR statuses."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import uuid
import zipfile


ROOT = Path(__file__).resolve().parents[1]
REPO = "LuigiGiaccari/CodeFactory"
CHECKS = ("engine", "cli", "desktop-windows", "vscode")


def command(*args, capture=False, **kwargs):
    kwargs.setdefault("cwd", ROOT)
    if capture:
        kwargs["stdout"] = subprocess.PIPE
    result = subprocess.run(list(map(str, args)), text=True, check=True, **kwargs)
    return result.stdout.strip() if capture else None


def test_env(tmp):
    # Test clients use disposable settings and loopback providers.
    keep = {"PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "COMSPEC",
            "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA",
            "PROGRAMFILES", "PROGRAMFILES(X86)", "COMMONPROGRAMFILES", "NUMBER_OF_PROCESSORS",
            "PROCESSOR_ARCHITECTURE", "HOMEDRIVE", "HOMEPATH", "USERNAME", "COMPUTERNAME"}
    env = {k:v for k,v in os.environ.items() if k.upper() in keep}
    marker = "cf-private-canary-" + uuid.uuid4().hex
    profile = tmp / "external-profile.json"
    profile.write_text(json.dumps({"privatePackagingCanary":marker}), encoding="utf-8")
    env.update(CODEFACTORY_PROFILE=str(profile), CODEFACTORY_HOME=str(tmp / "user-data"),
               CODEFACTORY_TEST_CREDENTIAL=marker, PYTHONDONTWRITEBYTECODE="1")
    return env, marker.encode()


def inspect_package(package, prefix, license_path, source, marker):
    with zipfile.ZipFile(package) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)):
            raise RuntimeError("Package contains duplicate entries")
        if archive.read(license_path) != (source / "LICENSE").read_bytes():
            raise RuntimeError(f"Packaged license differs from the repository LICENSE in {package.name}")
        for module in (source / "packages/engine").glob("*.js"):
            if not module.name.endswith(".test.js") and archive.read(prefix + module.name) != module.read_bytes():
                raise RuntimeError(f"Package differs from source for {module.name}")
        for name in names:
            if marker in name.encode() or marker in archive.read(name):
                raise RuntimeError("Test configuration leaked into a package")
    with package.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--electron-dist", type=Path, default=os.getenv("ELECTRON_DIST"))
    parser.add_argument("--playwright", type=Path, default=os.getenv("CODEFACTORY_PLAYWRIGHT"))
    parser.add_argument("--vscode", type=Path, default=os.getenv("CODEFACTORY_VSCODE"))
    parser.add_argument("--pr", type=int, help="Confirm that the local commit is the open PR head")
    parser.add_argument("--publish", action="store_true", help="Post commit statuses for --pr")
    args = parser.parse_args()
    if os.name != "nt" or sys.version_info < (3, 11):
        parser.error("Use Windows with Python 3.11 or later for the full acceptance suite.")
    if args.publish and not args.pr:
        parser.error("--publish requires an open PR number")
    for label, p in (("Electron distribution",args.electron_dist),("Playwright installation",args.playwright),("VS Code executable",args.vscode)):
        if not p or not p.exists():
            parser.error(f"Supply a local {label}. See README for the full command.")
    electron = args.electron_dist.resolve()
    editor = args.vscode.resolve()
    playwright = args.playwright.resolve()
    sha = command("git","rev-parse","HEAD",capture=True)
    if command("git","status","--porcelain",capture=True):
        raise SystemExit("Commit changes before testing. The suite builds a snapshot of HEAD.")

    def verify_head():
        if args.pr:
            details = json.loads(command("gh","api",f"repos/{REPO}/pulls/{args.pr}",capture=True))
            if details["state"] != "open" or details["head"]["sha"] != sha:
                raise RuntimeError("Local HEAD does not match the open PR")
            command("git","merge-base","--is-ancestor",details["base"]["sha"],sha)

    def status(group, state, detail):
        if args.publish:
            command("gh","api","--silent","--method","POST",f"repos/{REPO}/statuses/{sha}",
                    "-f",f"state={state}","-f",f"context=local/{group}","-f",f"description={detail}")

    verify_head()
    output = ROOT / "dist" / "pr-checks" / sha / uuid.uuid4().hex[:8]
    output.mkdir(parents=True)
    receipt = {"commit":sha,"checks":{},"artifacts":{}}
    print(f"Testing {sha}. Results: {output}", flush=True)
    with tempfile.TemporaryDirectory(prefix="cf-pr-") as tmp_name:
        tmp = Path(tmp_name)
        snapshot = tmp / "src"
        command("git","archive","--format=zip","-o",tmp/"source.zip",sha)
        with zipfile.ZipFile(tmp/"source.zip") as archive:
            archive.extractall(snapshot)
        version = json.loads((snapshot/"package.json").read_text(encoding="utf-8"))["version"]
        env, marker = test_env(tmp)
        env["CODEFACTORY_TEST_PYTHON"] = sys.executable
        env["CODEFACTORY_PLAYWRIGHT"] = str(playwright)
        env["CODEFACTORY_QA_NATIVE_UI"] = "1"
        env["CODEFACTORY_QA_EXPECTED_COMMIT"] = sha
        for group in CHECKS:
            status(group,"pending","Building and testing the committed snapshot locally")
        for group in CHECKS:
            log = output / (group + ".log")
            try:
                with log.open("w",encoding="utf-8") as file:
                    def run(*cmd, timeout=300):
                        command(*cmd,cwd=snapshot,env=env,stdout=file,stderr=subprocess.STDOUT,timeout=timeout)

                    if group == "engine":
                        run("npm.cmd","test")
                    else:
                        if group == "cli":
                            run(sys.executable,"scripts/package-cli.py")
                            package = snapshot / f"dist/CodeFactory-CLI-{version}.zip"
                            run(sys.executable,"apps/cli/tests/packaged.py",package)
                            prefix = "packages/engine/"
                            license_path = "LICENSE"
                        elif group == "desktop-windows":
                            run("npm.cmd", "ci", "--prefix", "apps/desktop/packaging", "--ignore-scripts",
                                "--prefer-offline", "--no-audit", "--no-fund")
                            run(sys.executable,"apps/desktop/package.py","--electron-dist",electron)
                            package = snapshot / f"apps/desktop/dist/CodeFactory-Desktop-{version}-windows-x64.zip"
                            extracted = tmp / "unpacked"
                            with zipfile.ZipFile(package) as archive:
                                archive.extractall(extracted)
                            installed = tmp / "installed"
                            run("powershell.exe","-NoProfile","-NonInteractive","-File",extracted/"install.ps1",
                                "-Destination",installed,"-NoShortcut")
                            run("powershell.exe","-NoProfile","-NonInteractive","-File","apps/desktop/tests/explorer-icon.ps1",
                                "-Executable",installed/"CodeFactory.exe","-ReferenceIcon",snapshot/"assets/brand/factory-c.ico")
                            run("node","apps/desktop/tests/packaged.cjs",installed/"CodeFactory.exe",timeout=420)
                            prefix = "application/resources/app/engine/"
                            license_path = "application/LICENSE-CodeFactory"
                        else:
                            run(sys.executable,"apps/editor/package.py")
                            package = snapshot / f"apps/editor/dist/CodeFactory-Editor-{version}.vsix"
                            run(sys.executable,"apps/editor/tests/installed.py",editor,package,tmp/"editor-test",timeout=660)
                            prefix = "extension/engine/"
                            license_path = "extension/LICENSE.txt"
                        digest = inspect_package(package,prefix,license_path,snapshot,marker)
                        shutil.copyfile(package,output/package.name)
                        receipt["artifacts"][package.name] = digest
                verify_head()
            except Exception as error:
                receipt["checks"][group] = "failure"
                print(f"{group} FAILED: {error}. See {log}",file=sys.stderr,flush=True)
                status(group,"failure","Local acceptance failed; see the operator's test log")
            else:
                receipt["checks"][group] = "success"
                status(group,"success","Passed on the committed snapshot using isolated local fixtures")
                print(f"{group} passed",flush=True)
            (output/"results.json").write_text(json.dumps(receipt,indent=2)+"\n",encoding="utf-8")
    return int(any(state != "success" for state in receipt["checks"].values()))


if __name__ == "__main__":
    raise SystemExit(main())
