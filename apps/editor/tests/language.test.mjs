import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {targetFile} from "../../../packages/engine/workspace.js";
import {selection} from "../../../packages/engine/attachments.js";
import language from "../language.cjs";

test("language queries return bounded workspace locations and retain the exact dirty selection",async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"cf-language-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const root=path.join(tmp,"src");
  await fs.mkdir(root);
  const file=path.join(root,"main.ts"),outside=path.join(tmp,"secret.ts");
  await fs.writeFile(file,"on disk");await fs.writeFile(outside,"private");
  const uri=fsPath=>({scheme:"file",fsPath,toString:()=>fsPath});
  const local=uri(file),external=uri(outside);
  const range={start:{line:0,character:2},end:{line:0,character:4}};
  const problem={range,severity:0,message:"Incorrect value",code:42};
  const doc={uri:local,languageId:"typescript",lineCount:1,
    lineAt:()=>({text:"a dirty line"}),offsetAt:p=>p.character,getText:r=>{assert.equal(r,range);return "di";}};
  const editor={document:doc,selection:range};
  const api={workspace:{isTrusted:true,openTextDocument:async()=>doc},languages:{getDiagnostics:()=>[
    [external,Array(1100).fill(problem)],[uri(path.join(root,".git","config")),[problem]],
    [local,Array.from({length:140},(_,i)=>({...problem,message:"Incorrect value "+i}))],
  ]},Uri:{file:uri},Position:class{constructor(line,character){Object.assign(this,{line,character});}}};
  const adapter=language.createEditorContext(api,targetFile,()=>editor,selection);
  const result=await adapter.query(root,{kind:"diagnostics"});
  assert.equal(result.truncated,true);assert.equal(result.items.length,64);
  assert.ok(result.items.every(i=>i.path==="main.ts" && i.line===1 && i.column===3 && i.code==="42"));
  assert.deepEqual(await adapter.selection(root),{kind:"selection",name:"main.ts",text:"di",startLine:1,endLine:1});
  range.end={line:256,character:0};
  assert.equal((await adapter.selection(root)).endLine,256);
  range.end={line:256,character:1};
  await assert.rejects(adapter.selection(root),/256 lines/);
  range.end={line:0,character:4};
  const symbol={uri:local,selectionRange:range,name:"calculate",detail:"function"};
  const providers={
    "vscode.executeHoverProvider":[{range,contents:[{value:"Signature: calculate()"}]}],
    "vscode.executeWorkspaceSymbolProvider":[{name:symbol.name,location:{uri:local,range}}],
    "vscode.prepareCallHierarchy":[symbol],
    "vscode.provideIncomingCalls":[{from:symbol}],
    "vscode.provideOutgoingCalls":[{to:symbol}],
  };
  api.commands={executeCommand:async(command,...args)=>{
    assert.ok(Object.hasOwn(providers,command));
    if(command==="vscode.executeWorkspaceSymbolProvider") assert.equal(args[0],"calc");
    return providers[command];
  }};
  for (const kind of ["hover","workspaceSymbols","incomingCalls","outgoingCalls"]) {
    const result=await adapter.query(root,kind==="workspaceSymbols"?{kind,query:"calc"}:{kind,path:"main.ts",line:1,column:2});
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].path,"main.ts");
    assert.equal(result.items[0].column,3);
    if(kind==="hover") assert.equal(result.items[0].detail,"Signature: calculate()");
    else assert.equal(result.items[0].label,"calculate");
  }
  for (const ref of [outside,"../secret.ts",".git/config"])
    await assert.rejects(adapter.query(root,{kind:"symbols",path:ref}));
  await assert.rejects(adapter.query(root,{kind:"definitions",path:"main.ts",line:8,column:1}),/within this document/);
  await assert.rejects(adapter.query(root,{kind:"definitions",path:"main.ts",line:0}),/valid editor query/);
  api.workspace.isTrusted=false;
  await assert.rejects(adapter.query(root,{kind:"diagnostics"}),/trusted workspace/);
});
