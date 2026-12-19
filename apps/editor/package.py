"""Build the extension package using Python's standard library."""
from pathlib import Path
import json
import zipfile

HERE = Path(__file__).resolve().parent
ENGINE = HERE.parents[1] / 'packages' / 'engine'
def engine_files():
    modules = sorted(p for p in ENGINE.glob('*.js') if not p.name.endswith(('.test.js','.spec.js')))
    return [(f'engine/{p.name}', p.read_bytes()) for p in modules] + [('engine/package.json', b'{"type":"module"}')]

def build():
    meta = json.loads((HERE / 'package.json').read_text())
    out = HERE / 'dist' / ('CodeFactory-Editor-' + meta['version'] + '.vsix')
    out.parent.mkdir(exist_ok=True)
    identity = f'<Identity Language="en-US" Id="{meta["name"]}" Version="{meta["version"]}" Publisher="{meta["publisher"]}"/>'
    manifest = f'''<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
<Metadata>{identity}<DisplayName>CodeFactory</DisplayName><Description xml:space="preserve">Workspace conversations with configured models.</Description>
<Tags>chat</Tags><Categories>Machine Learning</Categories><GalleryFlags>Public</GalleryFlags>
<Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="{meta['engines']['vscode']}"/><Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace"/></Properties></Metadata>
<Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/>
<Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/></Assets></PackageManifest>'''
    types = {'json':'application/json','cjs':'application/javascript','js':'application/javascript','mjs':'application/javascript','html':'text/html','css':'text/css','vsixmanifest':'text/xml'}
    content_types = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' + ''.join(f'<Default Extension="{ext}" ContentType="{mime}"/>' for ext,mime in types.items()) + '</Types>'
    with zipfile.ZipFile(out, 'w', compression=zipfile.ZIP_DEFLATED) as vsix:
        vsix.writestr('extension.vsixmanifest',manifest)
        vsix.writestr('[Content_Types].xml',content_types)
        for name in ('package.json','host.mjs','context-panel.mjs','language.cjs','extension.cjs','media/chat.html','media/chat.js','media/actions.js','media/context.js','media/chat.css','media/transcript.js','media/transcript.css'):
            vsix.write(HERE/name, 'extension/'+name)
        for name,content in engine_files(): vsix.writestr('extension/'+name, content)
    print(out)
if __name__ == '__main__': build()
