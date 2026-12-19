"""Check a freshly installed VSIX in an isolated editor. Pass the editor executable, VSIX, and a scratch folder."""
from pathlib import Path
import os
import subprocess
import sys
import tempfile
import zipfile
import socket
import json

exe, package, scratch=map(lambda name:Path(name).resolve(),sys.argv[1:4])
scratch.mkdir(parents=True,exist_ok=True)
run=Path(tempfile.mkdtemp(prefix='editor-',dir=scratch))
extensions=run/'extensions'
user=run/'user'
(user/'User').mkdir(parents=True)
(user/'User'/'settings.json').write_text(json.dumps({'window.title':'CodeFactory QA '+run.name,'workbench.startupEditor':'none','telemetry.telemetryLevel':'off','security.workspace.trust.enabled':False,'window.restoreWindows':'none','workbench.welcomePage.walkthroughs.openOnInstall':False,'update.mode':'none'}))
workspace=run/'workspace'; workspace.mkdir()
env={k:v for k,v in os.environ.items() if not k.startswith(('VSCODE_','CURSOR_')) and k != 'ELECTRON_RUN_AS_NODE'}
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
subprocess.run([str(exe),str(cli),*args[1:],'--install-extension',str(package),'--force'],env={**env,'ELECTRON_RUN_AS_NODE':'1'},check=True,timeout=90)
installed=next(extensions.glob('codefactory-tools.codefactory-editor-*'))
with zipfile.ZipFile(package) as archive:
    assert (installed/'extension.cjs').read_bytes()==archive.read('extension/extension.cjs')
tests=Path(__file__).with_name('activation.cjs')
if env.get('CODEFACTORY_QA_NATIVE_UI'):
    args.append('--force-renderer-accessibility')
elif env.get('CODEFACTORY_PLAYWRIGHT'):
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        port=sock.getsockname()[1]
    env['CODEFACTORY_QA_PORT']=str(port)
    args.extend(['--remote-debugging-address=127.0.0.1','--remote-debugging-port='+str(port)])
with (run/'app.log').open('w',encoding='utf8') as log:
    subprocess.run([*args,'--new-window','--extensionDevelopmentPath='+str(installed),'--extensionTestsPath='+str(tests),str(workspace)],env=env,check=True,timeout=100,stdout=log,stderr=log)
import time
for attempt in range(60):
    if (run/'verified.txt').is_file(): break
    time.sleep(.25)
expected='streamed' if env.get('CODEFACTORY_QA_PORT') or env.get('CODEFACTORY_QA_NATIVE_UI') else 'activated'
assert (run/'verified.txt').read_text()==expected
print('Packaged extension installed and activated in '+exe.name+'.')
