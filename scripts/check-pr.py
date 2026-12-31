"""Build and test a committed snapshot on Windows and optionally publish its PR statuses."""
import argparse
import ctypes
from ctypes import wintypes
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
import zipfile


ROOT = Path(__file__).resolve().parents[1]
REPO = "LuigiGiaccari/CodeFactory"
CHECKS = ("engine", "cli", "desktop-windows", "vscode")


def windows_jobs():
    api = ctypes.WinDLL("kernel32", use_last_error=True)
    handle, dword, pointer = wintypes.HANDLE, wintypes.DWORD, ctypes.c_void_p

    def checked(result, _function, _args):
        if not result:
            raise ctypes.WinError(ctypes.get_last_error())
        return result

    for name, result, arguments in (
        ("CreateJobObjectW", handle, [pointer, wintypes.LPCWSTR]),
        ("OpenJobObjectW", handle, [dword, wintypes.BOOL, wintypes.LPCWSTR]),
        ("AssignProcessToJobObject", wintypes.BOOL, [handle, handle]),
        ("TerminateJobObject", wintypes.BOOL, [handle, wintypes.UINT]),
        ("CloseHandle", wintypes.BOOL, [handle]),
    ):
        function = getattr(api, name)
        function.argtypes, function.restype, function.errcheck = arguments, result, checked
    api.WaitForSingleObject.argtypes = [handle, dword]
    api.WaitForSingleObject.restype = dword
    return api


def run_inside_job(name, args):
    api = windows_jobs()
    job = api.OpenJobObjectW(0x0001, False, name)  # JOB_OBJECT_ASSIGN_PROCESS
    try:
        api.AssignProcessToJobObject(job, -1)  # Current process pseudo-handle
    finally:
        api.CloseHandle(job)
    return subprocess.call(args)


def wait_for_command(process, timeout, output, idle_timeout):
    if idle_timeout is None:
        return process.communicate(timeout=timeout)
    started = last_progress = time.monotonic()
    size = os.fstat(output.fileno()).st_size
    while True:
        now = time.monotonic()
        remaining = min(started + timeout, last_progress + idle_timeout) - now
        if remaining <= 0:
            limit = timeout if now >= started + timeout else idle_timeout
            raise subprocess.TimeoutExpired(process.args, limit)
        try:
            return process.communicate(timeout=min(10, remaining))
        except subprocess.TimeoutExpired:
            current = os.fstat(output.fileno()).st_size
            if current > size:
                size = current
                last_progress = time.monotonic()


def windows_timed_run(args, timeout, idle_timeout=None, **kwargs):
    # The helper joins before launching anything. Membership survives an
    # intermediate parent's exit, including npm and Electron launcher exits.
    api = windows_jobs()
    name = "CodeFactory-QA-" + uuid.uuid4().hex
    job = api.CreateJobObjectW(None, name)
    try:
        helper = [sys.executable, ROOT / "scripts/check-pr.py", "--inside-job", name]
        with subprocess.Popen([*helper, *args], **kwargs) as process:
            try:
                stdout, stderr = wait_for_command(process, timeout, kwargs.get("stdout"), idle_timeout)
            except BaseException as error:
                # The timeout can also fire before the helper joins the job.
                process.kill()
                process.wait()
                if isinstance(error, subprocess.TimeoutExpired):
                    error.cmd = args
                raise
            finally:
                # A launcher can exit normally or report its own timeout while
                # a descendant still holds files in the disposable test profile.
                api.TerminateJobObject(job, 1)
                if api.WaitForSingleObject(job, 30000) != 0:
                    raise RuntimeError(f"Timed out waiting for the {args[0]} test processes to exit")
            result = subprocess.CompletedProcess(args, process.returncode, stdout, stderr)
            result.check_returncode()
            return result
    finally:
        api.CloseHandle(job)


def command(*args, capture=False, **kwargs):
    kwargs.setdefault("cwd", ROOT)
    if capture:
        kwargs["stdout"] = subprocess.PIPE
        kwargs["encoding"] = "utf-8"
    args = list(map(str, args))
    if os.name == "nt" and kwargs.get("timeout") is not None:
        result = windows_timed_run(args, text=True, **kwargs)
    else:
        result = subprocess.run(args, text=True, check=True, **kwargs)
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
        skill_files = sorted((source / "packages/engine/skills").glob("*/SKILL.md"))
        for resource in ["APP_MEMORY.md", "ado-windows.ps1", *(p.relative_to(source / "packages/engine").as_posix() for p in skill_files)]:
            if archive.read(prefix + resource) != (source / "packages/engine" / resource).read_bytes():
                raise RuntimeError(f"Packaged {resource} differs from source in {package.name}")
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
                    def run(*cmd, timeout=300, **options):
                        command(*cmd,cwd=snapshot,env=env,stdout=file,stderr=subprocess.STDOUT,timeout=timeout,**options)

                    def run_suite(*cmd):
                        # These suites stream progress. Bound stalls separately from total time
                        # when Git, Electron and Windows installers compete for resources.
                        run(*cmd,timeout=1320,idle_timeout=240)

                    if group == "engine":
                        run(sys.executable, "-m", "unittest", "discover", "-s", "scripts/tests")
                        run_suite("node","scripts/run-tests.js","--suite=engine")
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
                            # Use the same installation, with a separate process budget for each suite.
                            for desktop_group in ("setup","conversations","queue","navigation","drafts","workspace"):
                                run_suite("node","apps/desktop/tests/packaged.cjs",installed/"CodeFactory.exe",
                                          "--group",desktop_group)
                            prefix = "application/resources/app/engine/"
                            license_path = "application/LICENSE-CodeFactory"
                        else:
                            run(sys.executable,"apps/editor/package.py")
                            package = snapshot / f"apps/editor/dist/CodeFactory-Editor-{version}.vsix"
                            for editor_group in ("workflows","language"):
                                # Budget separately for the installer, editor group and job cleanup.
                                timeout = 900 + (1200 if editor_group == "workflows" else 540) + 60
                                run(sys.executable,"apps/editor/tests/installed.py",editor,package,tmp/"editor-test",
                                    "--group",editor_group,timeout=timeout)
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
    if sys.argv[1:2] == ["--inside-job"]:
        raise SystemExit(run_inside_job(sys.argv[2], sys.argv[3:]))
    raise SystemExit(main())
