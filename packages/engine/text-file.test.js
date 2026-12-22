import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { workspaceCall } from "./workspace.js";
import { modeCall, toolsForMode } from "./modes.js";

async function setup(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-text-"));
  t.after(() => fs.rm(temp,{recursive:true,force:true,maxRetries:4}));
  const root = path.join(temp,"project"), home = path.join(temp,"private");
  await Promise.all([root,home].map(p=>fs.mkdir(p)));
  const file = path.join(root,"example.txt");
  const tool = (name,args,approval,signal) => workspaceCall({name,arguments:JSON.stringify({path:"example.txt",...args})},root,approval,signal);
  return {root,home,file,tool};
}

test("range reads preserve original UTF-8 bytes and inclusive lines in large mixed-ending files",async t=>{
  const {file,tool}=await setup(t);
  const marker = "☃";
  // A CR/LF and a multibyte codepoint each straddle a 64 KiB read boundary.
  const text = "a".repeat(65535)+"\r\n"+"b".repeat(65534)+marker+"\n" + "third\rfourth\r\n"
    + ("tail\n".repeat(120000));
  await fs.writeFile(file,text);
  await assert.rejects(tool("read_file",{}),/startLine and endLine/);
  assert.equal(await tool("read_file",{startLine:2,endLine:3}),"b".repeat(65534)+marker+"\nthird\r");
  assert.equal(await tool("read_file",{startLine:4,endLine:4}),"fourth\r\n");
  assert.equal(await tool("read_file",{startLine:120004}),"tail\n");
  await assert.rejects(tool("read_file",{startLine:120005}),/120004 lines/);
  for (const range of [{startLine:0},{startLine:3,endLine:2},{endLine:257},{startLine:null},{endLine:1.5}])
    await assert.rejects(tool("read_file",range),/inclusive range/);
  await fs.writeFile(file,"\uFEFFfirst\nlast");
  assert.equal(await tool("read_file",{endLine:1}),"\uFEFFfirst\n");
  assert.equal(await tool("read_file",{startLine:2}),"last");
});

test("a near match identifies the passage and difference without authorizing a write",async t=>{
  const {root,home,file,tool}=await setup(t);
  const content="\uFEFFfirst\r\nheading\r\n  const width = 24;\r\nreturn width;\r\nend";
  await fs.writeFile(file,content);
  const args={path:"example.txt",oldText:"heading\n  const width = 42;\nreturn width;",newText:"change"};
  const approveEdit=()=>assert.fail("approximate matches must not reach approval");
  await assert.rejects(tool("replace_text",args,approveEdit),/lines 2–4[\s\S]*differing line: 3[\s\S]*42;[\s\S]*24;/);
  await assert.rejects(modeCall({name:"replace_text",arguments:JSON.stringify(args)},{
    home,root,approveEdit,session:{mode:"act",actPermissions:{read:false,edit:true,commands:false,mcp:false,web:false}}
  }),err=>/differing line: 3/.test(err.message) && !err.message.includes("24;"));
  await assert.rejects(tool("replace_text",{oldText:"completely unrelated",newText:"x"},approveEdit),err=>
    /No exact match/.test(err.message) && !err.message.includes("Closest passage"));
  assert.equal(await fs.readFile(file,"utf8"),content);
});

test("strict decoding rejects invalid chunks, binary text, oversized ranges and missing files",async t=>{
  const {file,tool}=await setup(t);
  const read = () => tool("read_file",{startLine:1,endLine:1});
  await assert.rejects(read(),/does not exist/);
  await fs.writeFile(file,Buffer.concat([Buffer.from("one\nunselected"),Buffer.from([255])]));
  await assert.rejects(read(),/UTF-8/);
  let asked=false;
  await assert.rejects(tool("replace_text",{oldText:"one",newText:"two"},()=>{ asked=true; return true; }),/UTF-8/);
  assert.equal(asked,false);
  await fs.writeFile(file,"one\n\0");
  await assert.rejects(read(),/binary/);
  await fs.writeFile(file,"x".repeat(512 * 1024 + 1));
  await assert.rejects(read(),/512 KiB/);
  await fs.writeFile(file,"");
  assert.equal(await read(),"");
  await assert.rejects(tool("read_file",{startLine:2}),/0 lines/);
});

test("bounded reads stop after collected lines; targeted edits can update a large file without returning it",async t=>{
  const {file,tool}=await setup(t);
  // An early completed range should not scan or decode the multi-megabyte tail.
  const body="\n".repeat(1024*1024)+"unique before\n";
  await fs.writeFile(file,body);
  await fs.appendFile(file,Buffer.from([255]));
  assert.equal(await tool("read_file",{startLine:1,endLine:1}),"\n");
  await assert.rejects(tool("replace_text",{oldText:"before",newText:"after"},()=>true),/UTF-8/);
  await fs.writeFile(file,body);
  const reply=await tool("replace_text",{oldText:"before",newText:"after"},proposal=>{
    assert.ok(proposal.diff.length<128);
    assert.match(proposal.diff,/@@ -1048575,3 \+1048575,3 @@/);
    assert.match(proposal.diff,/-unique before\n\+unique after/);
    return true;
  });
  assert.equal(reply,"Replaced text in example.txt at line 1048577.");
  assert.ok((await fs.readFile(file,"utf8"))===body.replace("before","after"));
  await assert.rejects(tool("replace_text",{oldText:"after",newText:"A".repeat(512*1024+1)},()=>true),/512 KiB/);
  await fs.truncate(file,8*1024*1024+1);
  await assert.rejects(tool("replace_text",{oldText:"after",newText:"A"},()=>true),/8 MiB/);
});

test("workspace targets reject directory aliases and preserve the original line terminator on deletions",async t=>{
  const {root,file,tool}=await setup(t);
  const nested=path.join(root,"nested");
  await fs.mkdir(nested);
  await fs.writeFile(path.join(nested,"example.txt"),"before");
  await fs.symlink(nested,path.join(root,"alias"),process.platform==="win32"?"junction":"dir");
  for (const [name,args] of [["read_file",{}],["replace_text",{oldText:"before",newText:"after"}],["write_file",{content:"after"}]])
    await assert.rejects(tool(name,{...args,path:"alias/example.txt"},()=>true),/workspace directory/);
  if (process.platform!=="win32") await assert.rejects(tool("read_file",{path:"nested\\example.txt"}),/relative workspace file path/);
  await fs.writeFile(file,"first\r\nlast\n");
  await tool("replace_text",{oldText:"last\n",newText:""},()=>true);
  assert.equal(await fs.readFile(file,"utf8"),"first\r\n");
  await fs.writeFile(file,"first\r\nlast");
  await assert.rejects(tool("replace_text",{oldText:"last",newText:""},()=>true),/preceding line break/);
  await tool("replace_text",{oldText:"\nlast",newText:""},()=>true);
  assert.equal(await fs.readFile(file,"utf8"),"first");
});

test("approved files can share a new nested directory and use the normal edit checkpoint",async t=>{
  const {root}=await setup(t);
  const parent="generated/plans/current";
  const changes=[];
  let release;
  const ready = new Promise(resolve=>{ release=resolve; });
  let approvals=0;
  const write = name => {
    const ref=parent+"/"+name+".md", content="# "+name+"\n";
    return workspaceCall({name:"write_file",arguments:JSON.stringify({path:ref,content})},root,async(proposal,compare)=>{
      assert.deepEqual(proposal,{path:ref,content,exists:false});
      assert.equal(compare,undefined);
      await assert.rejects(fs.stat(path.join(root,"generated")),{code:"ENOENT"});
      if (++approvals===2) release();
      await ready;
      return true;
    },undefined,undefined,async edit=>{
      assert.equal(edit.stat,undefined);
      assert.equal(edit.file,path.join(root,ref));
      assert.equal(edit.content,content);
      return async()=>changes.push(await fs.readFile(edit.file,"utf8"));
    });
  };
  assert.deepEqual(await Promise.all([write("one"),write("two")]),["Wrote "+parent+"/one.md","Wrote "+parent+"/two.md"]);
  assert.deepEqual(changes.sort(),["# one\n","# two\n"]);
  assert.deepEqual((await fs.readdir(path.join(root,parent))).sort(),["one.md","two.md"]);
});

test("unapproved, cancelled, and read-only operations leave missing parent directories untouched",async t=>{
  const {root,home,tool}=await setup(t);
  const ref="new/deeper/file.txt", write={path:ref,content:"text"};
  const noApproval=()=>assert.fail("this operation cannot propose a new file");
  await assert.rejects(tool("read_file",{path:ref},noApproval),{code:"ENOENT"});
  await assert.rejects(tool("replace_text",{path:ref,oldText:"a",newText:"b"},noApproval),{code:"ENOENT"});
  await assert.rejects(tool("write_file",{path:ref,content:"\0"},noApproval),/valid UTF-8/);
  for (const bad of ["../invalid/file.txt","new/.git/config/file"])
    await assert.rejects(tool("write_file",{path:bad,content:"text"},noApproval),/outside/);
  assert.match(await tool("write_file",write,()=>false),/did not approve/);
  assert.match(await tool("write_file",write,()=>({revision:"Change the name"})),/requested changes/);
  const stop=new AbortController();
  await assert.rejects(tool("write_file",write,()=>{ stop.abort(); return true; },stop.signal),{name:"AbortError"});
  for (const [mode,message] of [["ask",/read-only/],["plan",/only Markdown/]]) {
    await assert.rejects(modeCall({name:"write_file",arguments:JSON.stringify(write)},
      {root,home,session:{mode},approveEdit:noApproval}),message);
  }
  assert.deepEqual(await fs.readdir(root),[]);
});

test("a nested target created during approval keeps the competing writer's contents",async t=>{
  const {root,tool}=await setup(t);
  const ref="created/while/reviewing.md";
  await assert.rejects(tool("write_file",{path:ref,content:"proposed"},async()=>{
    await fs.mkdir(path.join(root,"created","while"),{recursive:true});
    await fs.writeFile(path.join(root,ref),"concurrent");
    return true;
  }),/changed during approval/);
  assert.equal(await fs.readFile(path.join(root,ref),"utf8"),"concurrent");
});

test("nested writes reject linked parents both before and after the edit review",async t=>{
  const {root,home,tool}=await setup(t);
  const linkType=process.platform==="win32"?"junction":"dir";
  const linked=path.join(root,"linked");
  await fs.symlink(home,linked,linkType);
  const args={path:"linked/deeper/note.md",content:"fixture"};
  await assert.rejects(tool("write_file",args,()=>assert.fail("linked parent reached approval")),/workspace directory/);
  await fs.unlink(linked);
  await assert.rejects(tool("write_file",args,async()=>{
    await fs.symlink(home,linked,linkType);
    return true;
  }),/workspace directory/);
  assert.deepEqual(await fs.readdir(home),[]);
});

test("exact replacement preserves BOM, mixed EOLs, markers and final newline with bounded contextual diff",async t=>{
  const {file,tool}=await setup(t);
  const original="\uFEFFprefix\r\none\r\ntwo\nthree\r\nuntouched 🧪";
  await fs.writeFile(file,original);
  let delta;
  const result=await tool("replace_text",{oldText:"one\ntwo\nthree",newText:"eins\nzwei\ndrei"},proposal=>{
    delta=proposal;
    return true;
  });
  assert.equal(result,"Replaced text in example.txt at line 2.");
  assert.equal(delta.kind,"replace");
  assert.equal(delta.exists,true);
  assert.match(delta.diff,/@@ -1,5 \+1,5 @@/);
  assert.match(delta.diff,/-one\n-two\n-three\n\+eins\n\+zwei\n\+drei/);
  const expected="\uFEFFprefix\r\neins\r\nzwei\ndrei\r\nuntouched 🧪";
  assert.equal(delta.content,expected);
  assert.deepEqual(await fs.readFile(file),Buffer.from(expected));
  await tool("replace_text",{oldText:"🧪",newText:"Ω\n"},()=>true);
  assert.equal((await fs.readFile(file,"utf8")).at(-1),"Ω");
  await fs.writeFile(file,"first\r\nlast\r\n");
  await tool("replace_text",{oldText:"last\n",newText:"end"},()=>true);
  assert.equal(await fs.readFile(file,"utf8"),"first\r\nend\r\n");
  const text=Array.from({length:400},(_,i)=>"fixture "+i+"x".repeat(600)).join("\n");
  await fs.writeFile(file,text);
  await tool("replace_text",{oldText:text,newText:text.replaceAll("fixture","updated")},p=>{
    assert.ok(p.diff.length<12000); assert.match(p.diff,/lines omitted/); return true;
  });
});

test("ambiguous, missing, denied, cancelled and superseded requests leave local changes intact",async t=>{
  const {file,tool,root}=await setup(t);
  const original="aaaa\nnext\n";
  await fs.writeFile(file,original);
  let approved=0;
  const yes=()=>{approved++;return true;};
  for (const [needle,reason] of [["aaa",/More than one match/],["absent",/No exact match/],["",/nonempty/]])
    await assert.rejects(tool("replace_text",{oldText:needle,newText:"NEW"},yes),reason);
  assert.equal(approved,0);
  assert.match(await tool("replace_text",{oldText:"next",newText:"NEW"},()=>false),/did not approve/);
  const feedback=await tool("replace_text",{oldText:"next",newText:"NEW"},()=>({revision:"Keep the lowercase wording."}));
  assert.match(feedback,/requested changes to "example.txt"/);
  assert.match(feedback,/Keep the lowercase wording/);
  const edit = changes => tool("replace_text",{oldText:"next",newText:"NEW"},()=>changes);
  const changeNotes = "Old lines 2 · New lines 2\n- next\n+ NEW\nComment: Keep this label lowercase.";
  assert.match(await edit({revision:"",changeNotes}),/Comments on "example.txt":\nOld lines 2 · New lines 2/);
  assert.match(await edit({revision:"",changeNotes:"a".repeat(8193)}),/did not approve/);
  assert.equal(await fs.readFile(file,"utf8"),original);
  const stop = new AbortController();
  await assert.rejects(tool("replace_text",{oldText:"next",newText:"NEW"},()=>{stop.abort();return true;},stop.signal),{name:"AbortError"});
  assert.equal(await fs.readFile(file,"utf8"),original);
  await assert.rejects(tool("replace_text",{oldText:"next",newText:"NEW"},async()=>{
    await fs.writeFile(file,"user edit\n");return true;
  }),/changed during approval/);
  assert.equal(await fs.readFile(file,"utf8"),"user edit\n");
  let waiting=0, release;
  const ready=new Promise(resolve=>{release=resolve;});
  const simultaneous=async()=>{if (++waiting===2) release(); await ready; return true;};
  const attempts = await Promise.allSettled(["first","second"].map(newText=>
    tool("replace_text",{oldText:"user edit",newText},simultaneous)));
  assert.equal(attempts.filter(r=>r.status==="fulfilled").length,1);
  assert.match(await fs.readFile(file,"utf8"),/^(first|second)\n$/);
  assert.deepEqual(await fs.readdir(root),["example.txt"]);
});

test("inserting and deleting lines with matching context retains its UTF-8 bytes and mixed line endings",async t=>{
  const {file,tool}=await setup(t);
  for (const finalBreak of ["","\n","\r\n","\r"]) {
    const prefix="\uFEFFα🌍\r\n";
    const tail="two\n三\r\nfin"+finalBreak;
    const start=prefix+tail, expected=prefix+"added\n"+tail;
    const lf=text=>text.replace(/\r\n?/g,"\n");
    const verify=(original,changed,addition)=>async proposal=>{
      assert.deepEqual(Buffer.from(proposal.content),Buffer.from(changed));
      assert.deepEqual(await fs.readFile(file),Buffer.from(original));
      const actual=proposal.diff.split("\n").filter(line=>/^[+-]/.test(line));
      assert.deepEqual(actual,[addition]);
      return true;
    };
    await fs.writeFile(file,start);
    await tool("replace_text",{oldText:lf(start),newText:lf(expected)},verify(start,expected,"+added"));
    assert.deepEqual(await fs.readFile(file),Buffer.from(expected));
    await tool("replace_text",{oldText:lf(expected),newText:lf(start)},verify(expected,start,"-added"));
    assert.deepEqual(await fs.readFile(file),Buffer.from(start));
  }
  // Deleting a final line may make an earlier intact context line the last
  // line. Keep that existing terminator when it already ends the result.
  await fs.writeFile(file,"first\r\nlast\n");
  await tool("replace_text",{oldText:"first\nlast\n",newText:"first\n"},()=>true);
  assert.deepEqual(await fs.readFile(file),Buffer.from("first\r\n"));
});

test("Ask excludes precise mutations and Plan reads and replaces only allowed project or private Markdown",async t=>{
  const {root,home}=await setup(t);
  const session={sessionId:"example",mode:"ask"};
  const askNames=toolsForMode("ask").map(tool=>tool.function.name);
  assert.ok(askNames.includes("read_file") && !askNames.includes("replace_text"));
  const invoke=(name,args,approveEdit=()=>true)=>modeCall({name,arguments:JSON.stringify(args)},
    {root,home,session,approveEdit});
  await assert.rejects(invoke("replace_text",{path:"README.md",oldText:"before",newText:"after"}),/read-only/);
  session.mode="plan";
  await assert.rejects(invoke("replace_text",{path:"code.js",oldText:"before",newText:"after"}),/only Markdown/);
  await invoke("write_file",{path:"PLAN.md",content:"# Plan\r\nbefore\r\n"});
  await invoke("replace_text",{path:"PLAN.md",oldText:"before",newText:"after"},change=>{
    assert.equal(change.kind,"replace");
    assert.ok(path.isAbsolute(change.path) && !change.path.startsWith(root));
    return true;
  });
  assert.equal(await invoke("read_file",{path:"plan/PLAN.md",startLine:2,endLine:2}),"after\r\n");
  assert.deepEqual(await fs.readdir(root),[]);
});

test("Windows readers scanning edit files cannot strand an approved private plan", {skip:process.platform!=="win32"}, async t=>{
  const {root,home}=await setup(t);
  const session={sessionId:"example",mode:"plan"};
  const content="# Workflow plan\n";
  let published,reader,exited;
  const link=fs.link.bind(fs);
  t.mock.method(fs,"link",async (tmp,file)=>{
    await link(tmp,file);
    published=file;
    // At publication an indexer attempts to open the staging name and edit
    // lock without delete sharing. Keep any acquired handles through cleanup.
    const script=`
      $ErrorActionPreference='Stop'
      $handles=@()
      try {
        foreach ($entry in Get-ChildItem -LiteralPath $env:CF_TEST_EDIT_DIR -Filter '.codefactory-*' -Force) {
          try { $handles += [IO.File]::Open($entry.FullName,'Open','Read','ReadWrite') }
          catch [IO.IOException] { if (($_.Exception.GetBaseException().HResult -band 65535) -ne 32) { throw } }
        }
        [Console]::WriteLine('ready')
        [void][Console]::ReadLine()
      } finally { foreach ($handle in $handles) { $handle.Dispose() } }
      $plan=Get-ChildItem -LiteralPath $env:CF_TEST_EDIT_DIR -Filter 'PLAN.md'
      if ($plan.Attributes -band [IO.FileAttributes]::Temporary -or $plan.Length -ne [int]$env:CF_TEST_EDIT_SIZE) {
        throw "Unexpected published plan attributes or length: $($plan.Attributes), $($plan.Length)"
      }`;
    reader=spawn("powershell.exe",["-NoProfile","-NonInteractive","-Command",script],
      {env:{...process.env,CF_TEST_EDIT_DIR:path.dirname(file),CF_TEST_EDIT_SIZE:String(Buffer.byteLength(content))},
        windowsHide:true,stdio:["pipe","pipe","inherit"]});
    exited=once(reader,"exit");
    const [ready]=await Promise.race([once(reader.stdout,"data"),exited]);
    assert.equal(String(ready).trim(),"ready");
  });
  try {
    const result=await modeCall({name:"write_file",arguments:JSON.stringify({path:"PLAN.md",content})},
      {root,home,session,approveEdit:()=>true});
    assert.equal(result,"Wrote PLAN.md");
  } finally {
    reader?.stdin.end();
    if (exited) assert.equal((await exited)[0],0);
  }
  assert.equal(session.planFile,"PLAN.md");
  assert.equal(await fs.readFile(published,"utf8"),content);
  assert.deepEqual(await fs.readdir(path.dirname(published)),["PLAN.md"]);
});

test("Windows shared readers leave the next edit and its replacement lock available", {skip:process.platform!=="win32"}, async t=>{
  const {root,tool}=await setup(t);
  const readers=[];
  const link=fs.link.bind(fs);
  t.mock.method(fs,"link",async(tmp,file)=>{
    await link(tmp,file);
    for (const entry of await fs.readdir(root)) {
      if (entry.startsWith(".codefactory-")) readers.push(await fs.open(path.join(root,entry),"r"));
    }
  });
  const edit=content=>tool("write_file",{path:"PLAN.md",content},()=>true);
  try {
    assert.equal(await edit("first"),"Wrote PLAN.md");
    assert.equal(readers.length,2);
    assert.deepEqual(await fs.readdir(root),["PLAN.md"]);
    assert.equal(await edit("second"),"Wrote PLAN.md");
  } finally { await Promise.all(readers.map(reader=>reader.close())); }
  assert.equal(await fs.readFile(path.join(root,"PLAN.md"),"utf8"),"second");
  assert.deepEqual(await fs.readdir(root),["PLAN.md"]);
});
