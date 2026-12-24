"""Check a freshly installed VSIX in an isolated editor. Pass the editor executable, VSIX, and a scratch folder."""
from argparse import ArgumentParser
from pathlib import Path
import os
import subprocess
import sys
import tempfile
import zipfile
import socket
import json
import time

WORKFLOW_IDLE_SECONDS = 180
WORKFLOW_WALL_SECONDS = 1200
OTHER_GROUP_SECONDS = 540
RECEIPT_GRACE_SECONDS = 15
INSTALL_PREPARE_SECONDS = 300
INSTALL_IDLE_SECONDS = 180
INSTALL_WALL_SECONDS = 900
EXTENSION_ID = 'codefactory-tools.codefactory-editor'


def staged_member_sizes(archive):
    expected = {item.filename.removeprefix('extension/'): item.file_size for item in archive.infolist()
                if item.filename.startswith('extension/') and not item.is_dir()}
    # VS Code writes this manifest under a different name before the payload files.
    if 'extension.vsixmanifest' in archive.namelist():
        expected['.vsixmanifest'] = archive.getinfo('extension.vsixmanifest').file_size
    return expected


def extension_registered(index):
    try:
        # Avoid holding the empty [] index open during replacement on Windows.
        if index.stat().st_size <= 2:
            return False
        entries = json.loads(index.read_bytes())
    except (OSError, ValueError):
        # A concurrent profile update can leave the index temporarily unavailable.
        return False
    return isinstance(entries, list) and any(
        isinstance(entry, dict) and isinstance(entry.get('identifier'), dict)
        and entry['identifier'].get('id') == EXTENSION_ID for entry in entries
    )


def install_progress(extensions, expected):
    # VS Code extracts into a staging directory and renames it when complete.
    # Keep candidates separate so a rename cannot look like a second copy.
    counts, sizes = {}, {}
    has_index = False
    for folder, _, files in os.walk(extensions):
        relative = Path(folder).relative_to(extensions).parts
        if relative:
            candidate, *subdirs = relative
            for name in files:
                limit = expected.get('/'.join([*subdirs, name]))
                if limit is None:
                    continue
                counts[candidate] = counts.get(candidate, 0) + 1
                try:
                    size = (Path(folder) / name).stat().st_size
                except OSError:
                    continue  # The staging directory can move during the scan.
                # Count streamed bytes, excluding metadata VS Code adds to package.json.
                sizes[candidate] = sizes.get(candidate, 0) + min(size, limit)
        else:
            has_index = 'extensions.json' in files
    return has_index, max(counts.values(), default=0), max(sizes.values(), default=0)


def install_vsix(command, env, extensions, expected):
    started = last_progress = time.monotonic()
    profile_initialized = registered = False
    most_files = most_bytes = 0
    print('Starting VSIX installation in the isolated editor profile.', flush=True)
    with subprocess.Popen(command, env=env) as process:
        try:
            while process.poll() is None:
                has_index, count, size = install_progress(extensions, expected)
                now = time.monotonic()
                if has_index and not profile_initialized:
                    # The CLI creates an empty index before extracting the VSIX.
                    profile_initialized = True
                    last_progress = now
                    print(f'Observed the extension profile index after {now - started:.1f}s.', flush=True)
                if count > most_files or size > most_bytes:
                    if not most_files and count:
                        print(f'Observed VSIX extraction after {now - started:.1f}s.', flush=True)
                    most_files, most_bytes = max(count, most_files), max(size, most_bytes)
                    last_progress = now
                if has_index and not registered and extension_registered(extensions / 'extensions.json'):
                    registered = True
                    last_progress = now
                    print(f'Observed extension registration after {now - started:.1f}s.', flush=True)
                # Cold CLI startup and profile scans can be silent before the first
                # package member appears. After extraction starts, each new high
                # water mark shows the installer has advanced.
                idle_limit = INSTALL_IDLE_SECONDS if most_files else INSTALL_PREPARE_SECONDS
                if now - started >= INSTALL_WALL_SECONDS:
                    reason = f'reached its {INSTALL_WALL_SECONDS}s total limit'
                elif now - last_progress >= idle_limit:
                    reason = (f'was still running after {idle_limit}s without install progress'
                              if profile_initialized or most_files else
                              f'did not initialize the profile or extract files within {idle_limit}s')
                else:
                    time.sleep(1)
                    continue
                if process.poll() is None:
                    raise TimeoutError(f'{extensions}: VSIX installer {reason} '
                                       f'({most_files}/{len(expected)} package files observed, '
                                       f'{most_bytes}/{sum(expected.values())} bytes, registered={registered})')
            if process.returncode:
                raise subprocess.CalledProcessError(process.returncode, command)
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
    print(f'VSIX installer exited successfully after {time.monotonic() - started:.1f}s.', flush=True)


def read_if_present(path):
    for attempt in range(5):
        try:
            return path.read_bytes()
        except FileNotFoundError:
            return None
        except PermissionError:
            # Windows CRT opens report a sharing violation as EACCES as well. A
            # persistently unreadable error receipt must never be treated as absent.
            if os.name != 'nt' or attempt == 4:
                raise
            time.sleep(.05 * 2**attempt)


def wait_for_editor(process, run, group, expected):
    receipt = run / 'verified.txt'
    workflows = group == 'workflows'
    phases = json.loads(Path(__file__).with_name('installed-checkpoints.json').read_text(encoding='utf-8')) if workflows else []
    allowed = {name.encode('utf-8'): index for index, name in enumerate(phases)}
    last_index = -1
    started = last_progress = time.monotonic()
    wall = WORKFLOW_WALL_SECONDS if workflows else OTHER_GROUP_SECONDS
    transition = None
    last_phase = 'editor startup'
    while True:
        status = process.poll()
        for suffix in ('.error', '.driver-error'):
            error = read_if_present(run / (receipt.name + suffix))
            if error is not None:
                break
        result = read_if_present(receipt) if error is None else None
        now = time.monotonic()
        if workflows:
            # The driver publishes its last checkpoint before any terminal receipt.
            # Read progress after the receipts so even a same-poll finish is logged.
            progress = read_if_present(run / (receipt.name + '.progress')) or b''
            for line in progress.split(b'\n')[:-1]:  # A writer can be between bytes of a checkpoint.
                index = allowed.get(line.removesuffix(b'\r'), -1)
                if index > last_index:
                    last_index = index
                    last_phase, last_progress = phases[index], now
                    print(f'Completed installed VS Code {group}: {last_phase} ({now-started:.0f}s)', flush=True)
        if error is not None:
            raise AssertionError(f'{run}: {error.decode("utf-8", errors="replace")}')
        if status not in (None, 0):
            raise subprocess.CalledProcessError(status, process.args)
        if result is not None and result != expected.encode('ascii'):
            raise AssertionError(f'{run}: unexpected test receipt {result!r}')
        if now - started >= wall and (workflows or status is None):
            raise TimeoutError(f'{run}: installed VS Code {group} reached its {wall}s total limit; last completed: {last_phase}')
        if result is not None and status == 0:
            return
        if (workflows and result is not None) or status == 0:
            # A launcher may exit just before its extension host publishes the receipt.
            # A successful workflow receipt starts a final idle interval for editor shutdown.
            if transition is None:
                transition = now
                if result is not None:
                    last_phase = 'test receipt'
            if result is None and now - transition >= RECEIPT_GRACE_SECONDS:
                raise AssertionError(f'{run}: missing test receipt after VS Code exited; last completed: {last_phase}')
            if result is not None and now - transition >= WORKFLOW_IDLE_SECONDS:
                raise TimeoutError(f'{run}: VS Code did not quit within {WORKFLOW_IDLE_SECONDS}s after publishing its test receipt')
        elif workflows and now - last_progress >= WORKFLOW_IDLE_SECONDS:
            raise TimeoutError(f'{run}: no completed workflow phase for {WORKFLOW_IDLE_SECONDS}s; last completed: {last_phase}')
        time.sleep(.25)


def run_editor(args, env, run, group, expected):
    with subprocess.Popen(args, env=env, stdout=sys.stdout, stderr=sys.stderr) as process:
        try:
            wait_for_editor(process, run, group, expected)
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()


def run_group(exe, package, scratch, group, environment):
    print(f'Starting installed VS Code {group} checks.', flush=True)
    scratch.mkdir(parents=True,exist_ok=True)
    run=Path(tempfile.mkdtemp(prefix='editor-',dir=scratch))
    extensions=run/'extensions'
    user=run/'user'
    (user/'User').mkdir(parents=True)
    (user/'User'/'settings.json').write_text(json.dumps({'window.title':'CodeFactory QA '+run.name,'window.dialogStyle':'custom','workbench.startupEditor':'none','telemetry.telemetryLevel':'off','security.workspace.trust.enabled':False,'window.restoreWindows':'none','workbench.welcomePage.walkthroughs.openOnInstall':False,'update.mode':'none'}))
    workspace=run/'workspace'; workspace.mkdir()
    # The disposable project must have its own ignore rules even when the caller
    # selects a scratch folder ignored by an enclosing checkout.
    subprocess.run(['git','init','--quiet',str(workspace)],check=True)
    env={k:v for k,v in environment.items() if not k.startswith('VSCODE_') and k != 'ELECTRON_RUN_AS_NODE'}
    env['CODEFACTORY_HOME']=str(run/'data')
    env['CODEFACTORY_PROFILE']=str(run/'absent.json')
    env['CODEFACTORY_QA_RECEIPT']=str(run/'verified.txt')
    env['CODEFACTORY_QA_TITLE']='CodeFactory QA '+run.name
    env['VSCODE_CLI_DISABLE_UPDATE']='1'
    env['VSCODE_SKIP_PRELAUNCH']='1'
    args=[str(exe),'--user-data-dir='+str(user),'--extensions-dir='+str(extensions),'--disable-updates','--skip-welcome','--disable-telemetry','--skip-release-notes','--disable-workspace-trust']
    # Use the editor's shipped CLI module for package installation, then run its real extension host.
    cli=exe.parent/'resources'/'app'/'out'/'cli.js'
    if not cli.is_file():
        cli=max(exe.parent.glob('*/resources/app/out/cli.js'),key=lambda f:f.stat().st_mtime)
    with zipfile.ZipFile(package) as archive:
        expected = staged_member_sizes(archive)
        install_vsix([str(exe),str(cli),*args[1:],'--install-extension',str(package),'--force'],
                     {**env,'ELECTRON_RUN_AS_NODE':'1'}, extensions, expected)
        installed=next(extensions.glob(EXTENSION_ID+'-*'))
        for member in archive.namelist():
            if member.startswith('extension/') and not member.endswith('/'):
                actual=(installed/member[len('extension/'):]).read_bytes()
                if member=='extension/package.json':
                    manifest=json.loads(actual)
                    manifest.pop('__metadata',None)  # Installation bookkeeping added by VS Code.
                    assert manifest==json.loads(archive.read(member)), member
                else:
                    assert actual==archive.read(member), member
    tests=Path(__file__).with_name('activation.cjs')
    if env.get('CODEFACTORY_QA_NATIVE_UI'):
        if not env.get('CODEFACTORY_PLAYWRIGHT'):
            raise SystemExit('Set CODEFACTORY_PLAYWRIGHT to run the installed webview and native dialog checks.')
        args.append('--force-renderer-accessibility')
    if env.get('CODEFACTORY_PLAYWRIGHT'):
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0))
            port=sock.getsockname()[1]
        env['CODEFACTORY_QA_PORT']=str(port)
        args.extend(['--remote-debugging-address=127.0.0.1','--remote-debugging-port='+str(port)])
    # VS Code suppresses all native confirmation dialogs in --extensionTestsPath
    # mode. A separate disposable driver activates the normally installed VSIX.
    driver=run/'driver'
    driver.mkdir()
    (driver/'package.json').write_text(json.dumps({'name':'local-editor-test-driver','publisher':'fixture','version':'0.0.1',
        'engines':{'vscode':'^1.95.0'},'activationEvents':['onStartupFinished'],'main':'./main.cjs'}))
    (driver/'main.cjs').write_text('''const vscode=require("vscode");
    exports.activate=()=>{setTimeout(async()=>{
      try {await require(process.env.CODEFACTORY_QA_TEST_MODULE).run(vscode);}
      catch(error) {
        const fs=require("fs"), file=process.env.CODEFACTORY_QA_RECEIPT+".driver-error";
        fs.writeFileSync(file+".tmp",String(error.stack || error.message));
        fs.renameSync(file+".tmp",file);
      }
      finally {await vscode.commands.executeCommand("workbench.action.quit");}
    },0);};''')
    env['CODEFACTORY_QA_TEST_MODULE']=str(tests)
    # The checker captures both output streams in its persistent vscode.log. A log
    # inside this profile stays locked on Windows if an editor helper outlives the window.
    expected='streamed' if env.get('CODEFACTORY_QA_PORT') or env.get('CODEFACTORY_QA_NATIVE_UI') else 'activated'
    run_editor([*args,'--new-window','--extensionDevelopmentPath='+str(driver),str(workspace)],env,run,group,expected)
    print(f'Installed VS Code {group} checks passed in {exe.name}.', flush=True)
    if group == 'language':
        print('TypeScript diagnostics, declaration and reference navigation, selected unsaved text, and image delivery passed.')
    if group == 'workflows' and env.get('CODEFACTORY_QA_NATIVE_UI'):
        print('Native command rejection, failing test, approved edit, passing rerun, session resume and private report passed.')
        print('Ask/Plan/Act, private plan, explicit execution, context compaction, scoped memory, native transcript import and task worktree application passed.')
        print('Scoped instructions, large-file range read, native diff approval and declined edit passed.')
        print('Reviewed restart, background jobs, overlapping panels, message delivery, long history, compaction and prompt suggestions passed.')


def main(argv=None):
    parser=ArgumentParser(description=__doc__)
    parser.add_argument('exe', type=Path)
    parser.add_argument('package', type=Path)
    parser.add_argument('scratch', type=Path)
    parser.add_argument('--group', choices=('workflows','language'))
    args=parser.parse_args(argv)
    if args.group:
        groups=(args.group,)
    elif os.environ.get('CODEFACTORY_QA_LANGUAGE_ONLY'):
        groups=('language',)
    elif os.environ.get('CODEFACTORY_QA_NATIVE_UI'):
        groups=('workflows','language')
    else:
        groups=('activation',)
    for group in groups:
        environment=os.environ.copy()
        if args.group:
            environment['CODEFACTORY_QA_NATIVE_UI']='1'
        if group == 'language':
            environment['CODEFACTORY_QA_LANGUAGE_ONLY']='1'
        else:
            environment.pop('CODEFACTORY_QA_LANGUAGE_ONLY', None)
        run_group(args.exe.resolve(),args.package.resolve(),args.scratch.resolve(),group,environment)


if __name__ == '__main__':
    main()
