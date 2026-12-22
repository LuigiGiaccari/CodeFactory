import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {createRequire} from "node:module";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import test from "node:test";

async function editorFixture(t) {
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),"codefactory-editor-selection-"));
  const extension=path.join(temp,"extension"),workspace=path.join(temp,"workspace");
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const source=fileURLToPath(new URL("../",import.meta.url));
  await fs.cp(source,extension,{recursive:true,filter:file=>!["tests","dist","node_modules"].includes(path.basename(file))});
  const engine=path.join(extension,"engine");
  await fs.mkdir(engine);
  await fs.writeFile(path.join(engine,"package.json"),'{"type":"module"}');
  for (const name of ["workspace","attachments","workspace-mentions"]) {
    const url=new URL("../../../packages/engine/"+name+".js",import.meta.url);
    await fs.writeFile(path.join(engine,name+".js"),"export * from "+JSON.stringify(url.href));
  }
  await fs.writeFile(path.join(engine,"index.js"),`export const createEngine=async()=>({
    models:()=>[],modelCatalog:()=>[],sessions:async()=>[],favoriteModels:async()=>[],actPermissions:async()=>({current:{}}),
  });`);
  const platform=path.join(extension,"node_modules","vscode");
  await fs.mkdir(platform,{recursive:true});
  await fs.writeFile(path.join(platform,"index.js"),"module.exports={}");
  const require=createRequire(path.join(extension,"extension.cjs"));
  const vscode=require("vscode"),commands=new Map(),panels=[];
  const file=path.join(workspace,"source.js");
  await fs.mkdir(workspace);
  await fs.writeFile(file,"selected");
  const document={uri:{scheme:"file",fsPath:file},offsetAt:pos=>pos.character,getText:()=>"selected"};
  const editor={document,selection:{start:{line:0,character:0},end:{line:0,character:8}}};
  const folder={uri:{fsPath:workspace}};
  Object.assign(vscode,{env:{},Uri:{joinPath:path.join},ViewColumn:{Active:1},
    commands:{registerCommand:(name,run)=>commands.set(name,run)},
    workspace:{isTrusted:true,workspaceFolders:[folder],getWorkspaceFolder:()=>folder,registerTextDocumentContentProvider(){}},
    window:{activeTextEditor:editor,onDidChangeActiveTextEditor(){},createWebviewPanel(){
      const posts=[],view={posts,active:true,webview:{postMessage:msg=>posts.push(msg),onDidReceiveMessage:fn=>{view.message=fn;}},
        onDidChangeViewState:fn=>{view.change=fn;},onDidDispose:fn=>{view.close=fn;},
        reveal(){view.change({webviewPanel:view});},dispose(){view.close();}};
      panels.push(view);
      return view;
    }}});
  const state={get(){},update(){}};
  require("./extension.cjs").activate({extensionPath:extension,extensionUri:extension,workspaceState:state,globalState:state,subscriptions:[]});
  t.after(()=>panels.forEach(panel=>panel.dispose()));
  return {run:name=>commands.get("codefactory."+name)(),panels,document};
}

const attached=panel=>panel.posts.filter(msg=>msg.type==="attached").at(-1)?.items ?? [];

test("Attach Selection cannot redirect a snippet to another panel in the same workspace",async t=>{
  const {run,panels,document}=await editorFixture(t);
  await run("attachSelection");
  const [first]=panels;
  assert.deepEqual(attached(first).map(item=>item.name),["source.js"]);
  await run("newConversationTab");
  const second=panels[1];
  await second.message({type:"ready"});
  assert.deepEqual(attached(second),[]);

  first.reveal();
  document.getText=()=>{second.reveal();return "changed panel";};
  const error=await run("attachSelection").catch(problem=>problem);
  assert.deepEqual(attached(second),[]);
  assert.match(error?.message ?? "",/conversation changed/i);
});

test("Attach Selection cannot redirect a snippet to a different draft within the panel",async t=>{
  const {run,panels,document}=await editorFixture(t);
  await run("open");
  const [panel]=panels;
  await panel.message({type:"ready"});
  let switched;
  document.getText=()=>{switched=panel.message({type:"new"});return "changed conversation";};
  const error=await run("attachSelection").catch(problem=>problem);
  await switched;
  assert.deepEqual(attached(panel),[]);
  assert.match(error?.message ?? "",/conversation changed/i);
  document.getText=()=>"selected";
  await run("attachSelection");
  assert.deepEqual(attached(panel).map(item=>item.name),["source.js"]);
});

test("Attach Selection can initialize a cold panel and never reopens a panel closed during validation",async t=>{
  const {run,panels,document}=await editorFixture(t);
  await run("open");
  const [panel]=panels;
  await run("attachSelection");
  assert.deepEqual(attached(panel).map(item=>item.name),["source.js"]);
  document.getText=()=>{panel.dispose();return "closed conversation";};
  await assert.rejects(run("attachSelection"),/conversation changed|closed/i);
  assert.equal(panels.length,1);
});
