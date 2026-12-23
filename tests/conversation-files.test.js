import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {pathToFileURL} from "node:url";
import vm from "node:vm";
import {conversationFileLocation,checkConversationFile,isConversationDocument} from "../packages/engine/conversation-file.js";

test("classifies absolute links without inspecting files before the user's click",async t=>{
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-local-links-"));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const root = path.join(tmp,"workspace");
  await fs.mkdir(root);
  const file = path.join(root,"test note.md");
  const resolve = (name,line) => conversationFileLocation(root,{path:name,line});
  for (const name of [file,pathToFileURL(file).href,"./test note.md"])
    assert.deepEqual(resolve(name,2),{file,relative:"test note.md",line:2});
  assert.equal(resolve(path.join(tmp,"outside.md")).relative,undefined);
  const driveRooted = name => "/" + path.relative(path.parse(root).root,name).split(path.sep).join("/");
  assert.deepEqual(resolve(driveRooted(file),2),resolve(file,2));
  assert.deepEqual(resolve(driveRooted(path.join(tmp,"outside.md"))),resolve(path.join(tmp,"outside.md")));
  assert.throws(()=>resolve(file,0));
  for (const name of ["https://example.test/a","command:calc","../outside",".git/config","//host/share/file",
    "file://host/share/file","file:///tmp/%2e%2e/example","file:///tmp/example?foo","name.txt:stream"])
    assert.throws(()=>resolve(name),undefined,name);
  await assert.rejects(checkConversationFile(resolve(file)));
  await fs.writeFile(file,"hello");
  await checkConversationFile(resolve(file));
  await fs.link(file,path.join(tmp,"alias"));
  await assert.rejects(checkConversationFile(resolve(file)),/aliases/);
});

test("the desktop native opener recognizes PDFs and image data before using a system viewer",async t=>{
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"cf-native-doc-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  for (const [name,data,accepted] of [["graph.png","\x89PNG\r\n\x1a\n",true],["notes.pdf","%PDF-1.6",true],
    ["fake.png","not an image",false],["script.bat","%PDF-script",false]]) {
    const file = path.join(root,name);
    await fs.writeFile(file,data,"latin1");
    const stat = await checkConversationFile({file});
    assert.equal(await isConversationDocument(file,stat),accepted);
  }
});

test("conversation parsing preserves prompt text and identifies complete web and file references",async()=>{
  const script = await fs.readFile(new URL("../apps/editor/media/transcript.js",import.meta.url),"utf8");
  const nodes = [];
  const createElement = () => ({setAttribute(){}});
  const {show,reference} = vm.runInNewContext(script + "\n;({show:showConversationPrompt,reference:conversationFileTarget})",
    {document:{createElement},URL});
  const refs = [], body = {replaceChildren(){nodes.length=0;},append(...parts){nodes.push(...parts);}};
  const text = ["Read D:\\General\\notes.txt:9, README.md, or [the map](</tmp/map file.txt#L2>).",
    "See <file:///D:/data/with%20spaces.txt> and www.example.test/help.",
    "Use 9.32 GB. [bad](command:calc) file://server/data.",
    "~~~","D:\\keep\\literal.md", "~~~"].join("\n");
  show(body,text,(label,name,implicit)=>{
    const target = reference(name,implicit);
    if (!target) return;
    refs.push([target.path,target.line]);
    return createElement();
  });
  assert.equal(nodes.map(n=>typeof n==="string" ? n : n.textContent).join(""),text);
  assert.deepEqual(refs,[["D:/General/notes.txt",9],["README.md",undefined],["/tmp/map file.txt",2],["file:///D:/data/with%20spaces.txt",undefined]]);
  assert.deepEqual(nodes.map(n=>n.href).filter(Boolean),["https://www.example.test/help"]);
});

test("saved-reply search uses the visible link labels and the cells of a flattened table",async()=>{
  const {replySearchBlocks} = await import("../apps/editor/media/transcript.js");
  assert.deepEqual(replySearchBlocks("Review [the guide](<D:/Project Docs/guide.md>) at www.example.test.\n"+
    "Counts: | File | Count | |---|---| | <file:///D:/notes.txt> | 2 |"),[
    "Review the guide at www.example.test. Counts:", "File","Count","file:///D:/notes.txt","2",
  ]);
});
