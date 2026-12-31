"""Package an installed, unmodified Electron distribution for the current platform."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile
sys.dont_write_bytecode=True

HERE=Path(__file__).resolve().parent
EDITOR=HERE.parent/'editor'
BRAND=HERE.parents[1]/'assets'/'brand'
spec=importlib.util.spec_from_file_location('editor_packager',EDITOR/'package.py')
packager=importlib.util.module_from_spec(spec)
spec.loader.exec_module(packager)
def source_revision():
    # git archive substitutes the commit before packaging outside a checkout.
    archived = '$Format:%H$'
    if re.fullmatch(r'[0-9a-f]{40,64}', archived):
        return archived, False
    root = HERE.parents[1]
    if (root/'.git').exists():
        try:
            revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=root, text=True).strip()
            status = subprocess.check_output(['git', 'status', '--porcelain', '--', 'apps/desktop',
                                             'apps/editor', 'packages/engine', 'assets/brand', 'LICENSE'], cwd=root, text=True)
            if re.fullmatch(r'[0-9a-f]{40,64}', revision):
                return revision, bool(status.strip())
        except (OSError, subprocess.CalledProcessError):
            pass
    return '', False

def build(dist):
    version=json.loads((HERE/'package.json').read_text())['version']
    expected=json.loads((HERE/'package.json').read_text())['devDependencies']['electron']
    if (dist/'version').read_text().strip() != expected: raise ValueError(f'Expected stock Electron {expected}')
    windows=(dist/'electron.exe').is_file()
    if not windows and not (dist/'electron').is_file(): raise ValueError('Provide a Windows or Linux x64 Electron distribution.')
    for notice in ('LICENSE','LICENSES.chromium.html'):
        if not (dist/notice).is_file(): raise ValueError(f'Electron distribution is missing {notice}')
    out=HERE/'dist'; out.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out) as name:
        tmp=Path(name)
        appdir=tmp/'application'
        shutil.copytree(dist,appdir,ignore=shutil.ignore_patterns('default_app.asar'))
        shutil.copyfile(HERE.parents[1]/'LICENSE',appdir/'LICENSE-CodeFactory')
        (appdir/('electron.exe' if windows else 'electron')).rename(appdir/('CodeFactory.exe' if windows else 'codefactory'))
        if windows:
            subprocess.run(['node', HERE/'packaging'/'embed-icon.mjs', appdir/'CodeFactory.exe',
                            BRAND/'factory-c.ico'], check=True)
        app=appdir/'resources'/'app'; app.mkdir()
        for filename in ('main.cjs','menu.cjs','conversation-tabs.cjs','projects.cjs','browser.cjs','terminal.cjs','workspace-files.cjs','preload.cjs','review-preload.cjs','review-revisions.cjs','updates.cjs','package.json'):
            shutil.copyfile(HERE/filename,app/filename)
        for filename in ('crash-monitor.cjs','crash-records.cjs','crash-review.cjs','crash-review-preload.cjs'):
            shutil.copyfile(HERE/filename,app/filename)
        if windows:
            for filename in ('launch-update.vbs','apply-update.ps1','update-worker.ps1','install.ps1'):
                shutil.copyfile(HERE/filename,app/filename)
        for filename in ('host.mjs','context-panel.mjs','usage-summary.mjs'):
            shutil.copyfile(EDITOR/filename,app/filename)
        for filename,data in packager.engine_files():
            dest=app/filename; dest.parent.mkdir(parents=True,exist_ok=True); dest.write_bytes(data)
        media=app/'media'; media.mkdir()
        icon='factory-c.ico' if windows else 'factory-c.png'
        shutil.copyfile(BRAND/icon,media/icon)
        for filename in ('chat.css','chat.js','turn-timeline.js','subagents.js','actions.js','context.js','model-picker.js','act-permissions.js','mcp-settings.js','router-settings.js','insights.js','context-help.js'):
            shutil.copyfile(EDITOR/'media'/filename,media/filename)
        for suffix in ('js','css'):
            shutil.copyfile(EDITOR/'media'/f'transcript.{suffix}', media/f'markdown.{suffix}')
        for filename in ('appearance.css','theme.js','appearance.js','review.html','review.js'):
            shutil.copyfile(HERE/filename,media/filename)
        for filename in ('crash-review.html','crash-review.js','crash-review.css'):
            shutil.copyfile(HERE/filename,media/filename)
        shutil.copyfile(HERE/'media'/'review-anchors.js',media/'review-anchors.js')
        for filename in ('sidebar.css','pane-size.js','turn-diff.js','quick-open.js','preview-annotation.js','source-locations.js','file-text-search.js','changed-files.js','find-ranges.js','attachment-find.js','prompt-history.js','diff-find.js','project-diffs.js','file-history.js','file-tabs.js','document-preview.js','projects.js','workspace-navigation.js','conversation-hierarchy.js','conversation-menu.js','tree-menu.js','drafts.js','workspace-schedules.js','syntax.js','file-compare.js','sidebar.js','workbench.css','workbench.js','compact-paste.js','passage-bookmarks.js','command-palette.js','job-monitor.js','followup-queue.js','restore-selection.js','transcript-find.js','transcript.css','transcript.js'):
            shutil.copyfile(HERE/'media'/filename,media/filename)
        # Both clients use the same workflow dialogs and chat controller.
        template=(EDITOR/'media'/'chat.html').read_text(encoding='utf-8')
        head,body=template.split('<body>',1)
        _,dialogs=body.split('</main>',1)
        sidebar=(HERE/'media'/'sidebar.html').read_text(encoding='utf-8')
        sidebar=sidebar.replace('{{brandmark}}',(BRAND/'factory-c.svg').read_text(encoding='utf-8').strip())
        workbench=(HERE/'media'/'workbench.html').read_text(encoding='utf-8')
        revision, modified = source_revision()
        workbench=workbench.replace('{{sourceCommit}}',revision).replace('{{modified}}',str(modified).lower())
        styles=''.join(f'<link rel="stylesheet" href="{name}.css">' for name in ('appearance','sidebar','workbench','markdown','transcript'))
        head=head.replace('{{source}}',"'self'").replace('{{css}}','chat.css').replace('<link rel="stylesheet" href="{{transcriptCss}}">',styles)
        head=head.replace("img-src data:", "img-src data: cf-preview:; frame-src cf-preview:")
        head=head.replace('</head>','<script src="theme.js"></script><script src="appearance.js"></script></head>')
        scripts=''.join(f'<script src="{name}.js"></script>' for name in ('pane-size','turn-diff','quick-open','preview-annotation','source-locations','file-text-search','changed-files','find-ranges','attachment-find','prompt-history','diff-find','project-diffs','file-history','file-tabs','document-preview','projects','workspace-navigation','conversation-hierarchy','conversation-menu','tree-menu','drafts','workspace-schedules','syntax','file-compare','sidebar','workbench','compact-paste','passage-bookmarks','command-palette','job-monitor','followup-queue','restore-selection','transcript-find','markdown','transcript'))
        dialogs=dialogs.replace('{{timeline}}','turn-timeline.js').replace('{{contextHelp}}','context-help.js').replace('{{context}}','context.js').replace('{{actions}}','actions.js').replace('<script src="{{transcript}}"></script>',scripts).replace('{{modelPicker}}','model-picker.js').replace('{{actPermissions}}','act-permissions.js').replace('{{mcpSettings}}','mcp-settings.js').replace('{{routerSettings}}','router-settings.js').replace('{{insights}}','insights.js').replace('{{subagents}}','subagents.js').replace('{{js}}','chat.js')
        page=head+'<body>'+sidebar+workbench+dialogs
        (media/'index.html').write_text(page,encoding='utf-8')
        if windows:
            shutil.copyfile(HERE/'install.ps1',tmp/'install.ps1')
            result=out/f'CodeFactory-Desktop-{version}-windows-x64.zip'
            with zipfile.ZipFile(result,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=2) as archive:
                for file in sorted(tmp.rglob('*')):
                    if file.is_file(): archive.write(file,file.relative_to(tmp))
        else:
            result=out/f'CodeFactory-Desktop-{version}-linux-x64.tar.gz'
            with tarfile.open(result,'w:gz') as archive: archive.add(appdir,arcname='codefactory')
        print(result)
if __name__=='__main__':
    args=argparse.ArgumentParser()
    args.add_argument('--electron-dist',type=Path,default=Path(os.environ.get('ELECTRON_DIST',HERE/'node_modules'/'electron'/'dist')))
    build(args.parse_args().electron_dist)
