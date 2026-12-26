"""Build the extension package using Python's standard library."""
from pathlib import Path
import json
import xml.etree.ElementTree as ET
import zipfile

HERE = Path(__file__).resolve().parent
ENGINE = HERE.parents[1] / 'packages' / 'engine'
BRAND = HERE.parents[1] / 'assets' / 'brand'
LICENSE_PATH = 'extension/LICENSE.txt'
def engine_files():
    modules = sorted(p for p in ENGINE.glob('*.js') if not p.name.endswith(('.test.js','.spec.js')))
    resources = [*modules, ENGINE/'APP_MEMORY.md', ENGINE/'ado-windows.ps1', *sorted(ENGINE.glob('skills/*/SKILL.md'))]
    return [('engine/'+p.relative_to(ENGINE).as_posix(), p.read_bytes()) for p in resources] + [('engine/package.json', b'{"type":"module"}')]

def build(output_dir=HERE / 'dist'):
    meta = json.loads((HERE / 'package.json').read_text())
    out = output_dir / ('CodeFactory-Editor-' + meta['version'] + '.vsix')
    out.parent.mkdir(exist_ok=True)
    identity = f'<Identity Language="en-US" Id="{meta["name"]}" Version="{meta["version"]}" Publisher="{meta["publisher"]}"/>'
    manifest = f'''<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
<Metadata>{identity}<DisplayName>CodeFactory</DisplayName><Description xml:space="preserve">Workspace conversations with configured models.</Description>
<Tags>chat</Tags><Categories>Machine Learning</Categories><GalleryFlags>Public</GalleryFlags>
<Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="{meta['engines']['vscode']}"/><Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace"/></Properties>
<License>{LICENSE_PATH}</License><Icon>extension/{meta['icon']}</Icon></Metadata>
<Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/>
<Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
<Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="{LICENSE_PATH}" Addressable="true"/>
<Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="extension/{meta['icon']}" Addressable="true"/></Assets></PackageManifest>'''
    types = {'json':'application/json','cjs':'application/javascript','js':'application/javascript','mjs':'application/javascript','html':'text/html','css':'text/css','png':'image/png','svg':'image/svg+xml','txt':'text/plain','md':'text/markdown','ps1':'application/octet-stream','vsixmanifest':'text/xml'}
    content_types = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' + ''.join(f'<Default Extension="{ext}" ContentType="{mime}"/>' for ext,mime in types.items()) + '</Types>'
    with zipfile.ZipFile(out, 'w', compression=zipfile.ZIP_DEFLATED) as vsix:
        vsix.writestr('extension.vsixmanifest',manifest)
        vsix.writestr('[Content_Types].xml',content_types)
        vsix.write(HERE.parents[1] / 'LICENSE', LICENSE_PATH)
        for name in ('package.json','host.mjs','usage-summary.mjs','context-panel.mjs','language.cjs','rename.cjs','edit-diagnostics.cjs','extension.cjs','panel-activation.cjs','conversation-browser.cjs','update.cjs','media/chat.html','media/chat.js','media/subagents.js','media/turn-timeline.js','media/actions.js','media/context.js','media/chat.css','media/transcript.js','media/transcript.css','media/model-picker.js','media/act-permissions.js','media/mcp-settings.js','media/router-settings.js','media/insights.js','media/context-help.js'):
            vsix.write(HERE/name, 'extension/'+name)
        vsix.write(BRAND/'factory-c.png', 'extension/'+meta['icon'])
        glyph = BRAND/'factory-c.svg'
        vsix.write(glyph, 'extension/media/factory-c.svg')
        # Use the desktop light theme's accent to keep the tab glyph legible on white.
        light = ET.parse(glyph).getroot()
        light.set('fill', '#226551')
        ET.register_namespace('', 'http://www.w3.org/2000/svg')
        vsix.writestr('extension/media/factory-c-light.svg', ET.tostring(light, encoding='utf-8'))
        for name,content in engine_files(): vsix.writestr('extension/'+name, content)
    print(out)
    return out
if __name__ == '__main__': build()
