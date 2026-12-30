import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import {targetFile} from "../../../packages/engine/workspace.js";
import language from "../language.cjs";
import languageFlow from "./language-flow.cjs";
import installedUI from "./installed-ui.cjs";

async function setup(t) {
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-editor-analysis-"));
  t.after(()=>fs.rm(temp,{force:true,recursive:true}));
  const root=path.join(temp,"root"); await fs.mkdir(root);
  const documents=new Map(),diagnostics=new Map();
  function uri(fsPath) { return {scheme:"file",fsPath,toString:()=>fsPath}; }
  class Position { constructor(line,character){Object.assign(this,{line,character});} }
  const doc=name=>documents.get(path.resolve(root,name));
  const names=["lib.ts","app.ts","../elsewhere.ts"];
  for (const name of names) {
    const file=path.resolve(root,name);
    await fs.writeFile(file,"hello");
    const document={version:1,isDirty:false,uri:uri(file),languageId:"typescript",lineCount:1,
      lineAt:()=>({text:"hello"}),getText:()=>"hello",offsetAt:p=>p.character};
    documents.set(file,document);diagnostics.set(file,[]);
  }
  let provider, listener;
  const vscode={Uri:{file:uri},Position,workspace:{isTrusted:true,openTextDocument:async u=>documents.get(u.fsPath),
    onDidChangeTextDocument:fn=>{listener=fn;return {dispose(){listener=undefined;}};}},
    window:{visibleTextEditors:[{document:doc("lib.ts")}]},languages:{
      getDiagnostics:u=>u?diagnostics.get(u.fsPath):[...diagnostics].map(([file,list])=>[uri(file),list]),
      onDidChangeDiagnostics:()=>({dispose(){}}),
    },commands:{executeCommand:async(command,uri,pos,name)=>{
      assert.equal(command,"vscode.executeDocumentRenameProvider");
      assert.equal(name,"hi");return provider();
    }}};
  const tools=language.createEditorContext(vscode,targetFile,()=>undefined).tools;
  return {root,doc,tools,diagnostics,provide(fn){provider=fn;},changed(name){listener?.({document:doc(name)});}};
}
const range={start:{line:0,character:0},end:{line:0,character:5}};

test("workspace edit feedback retains duplicate counts, excludes moved errors, old errors, external files and cross-file warnings",async t=>{
  const {root,doc,tools,diagnostics}=await setup(t);
  const problem=(message,severity=0,line=0)=>({message,severity,range:{start:{line,character:0}},code:23});
  const put=(name,...items)=>diagnostics.set(doc(name).uri.fsPath,items);
  put("app.ts",problem("old"),problem("duplicate"));
  const baseline=await tools.beforeEdit("lib.ts",{workspace:root});
  put("app.ts",problem("old",0,3),problem("duplicate"),problem("duplicate"),problem("fresh"),problem("warning",1));
  put("lib.ts",problem("local warning",1));put("../elsewhere.ts",problem("private external error"));
  const report=await tools.afterEdit("lib.ts",baseline,{workspace:root});
  assert.match(report,/warning lib.ts:1:1 local warning/);
  assert.match(report,/error app.ts:1:1 fresh/);
  assert.equal(report.split("duplicate").length,2);
  assert.doesNotMatch(report,/old|external|app.ts:1:1 warning/);
});

test("rename provider rejects dirty buffers, revisions, document changes, mixed resource edits and workspace escapes",async t=>{
  const {root,doc,tools,provide,changed}=await setup(t);
  const invoke=()=>tools.prepareRename({path:"lib.ts",line:1,column:1,newName:"hi"},{workspace:root});
  const edit=(names=["lib.ts","app.ts"],extra=0)=>({
    entries:()=>names.map(name=>[doc(name).uri,[{range,newText:"hi"}]]),
    _allEntries:()=>Array.from({length:names.length+extra}),
  });
  provide(()=>edit());
  const plan=await invoke();
  assert.deepEqual(plan.files.map(f=>f.spans),Array(2).fill([{start:0,end:5,line:1,column:1,newText:"hi"}]));
  doc("lib.ts").version++;
  assert.throws(()=>plan.verifyEditor(),/changed/);
  const updated=await invoke();
  doc("app.ts").version++;
  assert.throws(()=>updated.verifyEditor(),/changed/);
  doc("app.ts").isDirty=true;
  await assert.rejects(invoke(),/changed/);
  doc("app.ts").isDirty=false;
  provide(()=>{changed("app.ts");return edit();});
  await assert.rejects(invoke(),/changed/);
  // Older providers expose only the text projection, so they cannot prove
  // that their edit contains no hidden file operations. Decline the preview.
  provide(()=>({entries:()=>edit().entries()}));
  await assert.rejects(invoke(),/unsupported/);
  provide(()=>edit(["lib.ts"],1));
  await assert.rejects(invoke(),/unsupported/);
  provide(()=>edit(["lib.ts","../elsewhere.ts"]));
  await assert.rejects(invoke(),/outside/);
});

test("installed language check waits for the approved source and its new caller diagnostic, bounded separately from the reply",async t=>{
  let now=0;
  t.mock.method(Date,"now",()=>now);
  const uri="typed/usage.ts", source="typed/measure.ts";
  const changed="export function measure(n: number) { return n > 0; }\n";
  const doc={uri:source,getText:()=>now>=23000 ? changed : "original"};
  const problem=(type,line=1)=>({code:2322,range:{start:{line}},message:"Type '"+type+"' is not assignable to type 'string'."});
  const vscode={workspace:{textDocuments:[doc]},languages:{getDiagnostics:target=>{
    assert.equal(target,uri);
    return now>=24500 ? [problem("boolean")] : [problem("number"),problem("boolean",0)];
  }}};
  const wait=()=>languageFlow.waitForDiagnostic(vscode,uri,source,async ms=>{now+=ms;});
  await wait();
  assert.equal(now,24500);
  doc.getText=()=>"original";
  await assert.rejects(wait(),/did not reload.*measure\.ts/);
  assert.equal(now,54500);
  doc.getText=()=>changed;
  vscode.languages.getDiagnostics=()=>[problem("number")];
  await assert.rejects(wait(),/boolean error 2322.*usage\.ts.*number/);
  assert.equal(now,84500);
});

test("installed editor checks the exact answer while the turn saves, then requires Send to be ready",async()=>{
  async function check({render=15000,finish=27000,replace=false,running=true}={}) {
    let now=0;
    const row={querySelector:key=>({textContent:key==="b" ? "CodeFactory" :
      now<render || (replace && now>=finish) ? "other" : "answer"})};
    const document={querySelector:key=>({
      "#chat > article:last-child":row,"#send":{disabled:now<finish},
      "#turnActivity":{dataset:{running:running && now<finish ? "true" : undefined}},
    })[key]};
    const frame={
      async waitForFunction(fn,arg,{timeout}) {
        assert.equal(timeout,20000);
        const poll=vm.runInNewContext("("+fn+")",{document});
        for (const until=now+timeout;now<=until;now+=1000) {
          const value=poll(arg);
          if (value) return {jsonValue:async()=>value};
        }
        throw Error("timeout");
      },
      evaluate:async()=>({sendDisabled:now<finish}),
    };
    await installedUI.reply(frame,"answer");
    return now;
  }
  assert.equal(await check(),27000);
  assert.equal(await check({finish:1000}),15000);
  await assert.rejects(check({render:22000}),/timeout/);
  await assert.rejects(check({running:false}),/timeout/);
  await assert.rejects(check({finish:37000}),/timeout/);
  await assert.rejects(check({replace:true}),/timeout/);
});

test("tool-free follow-up and summary requests quoting fixture prompts reach their own provider handlers",()=>{
  for (const prompt of [
    "Rename the measure function to estimate using the language provider.",
    "Trace the measured type error to its declaration and references.",
    "Change the inspected fixture so its next edit produces a new type diagnostic.",
  ]) {
    for (const content of [JSON.stringify({history:[{text:prompt}]}),"[m1] user: "+prompt]) {
      assert.equal(languageFlow.reply({messages:[{role:"system",content:"Summarize earlier messages"},
        {role:"user",content}]}),undefined);
    }
  }
});
