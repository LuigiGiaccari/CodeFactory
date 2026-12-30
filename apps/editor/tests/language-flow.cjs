const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs/promises");
const {setTimeout:delay}=require("node:timers/promises");
const attachments=require("../../../tests/attachment-fixture.cjs");
const caller="typed/usage.ts", source="typed/measure.ts";
const question="Trace the measured type error to its declaration and references.";
const introduce="Change the inspected fixture so its next edit produces a new type diagnostic.";
const changedSource="export function measure(n: number) { return n > 0; }\n";
const rename="Rename the measure function to estimate using the language provider.";
const renamed="Renamed the declaration and its references.";
const done="Found the reported error, declaration and reference.";
function completion(text) {
  return {choices:[{message:{role:"assistant",content:text},finish_reason:"stop"}]};
}
function call(id,name,args) {
  return {choices:[{message:{role:"assistant",tool_calls:[{id,type:"function",function:{name,arguments:JSON.stringify(args)}}]},finish_reason:"tool_calls"}]};
}
exports.reply=function(body) {
  const last=body.messages.at(-1), promptAt=body.messages.findLastIndex(m=>m.role==="user"), prompt=body.messages[promptAt]?.content;
  if (typeof prompt!=="string") return;
  if (prompt===rename) {
    if (last.role==="user") {
      assert.ok(body.tools.some(tool=>tool.function.name==="rename_symbol"));
      return call("rename-fixture","rename_symbol",{path:source,line:1,column:18,newName:"estimate"});
    }
    assert.match(last.content,/Renamed the symbol in 2 file/);
    return completion(renamed);
  }
  if (prompt===introduce) {
    if (last.role==="user") return call("diagnostic-edit","write_file",{path:source,content:changedSource});
    if (last.role==="tool") {
      assert.match(last.content,/New editor diagnostics:[\s\S]*typed\/usage\.ts:2:[0-9]+[^\n]*boolean/i);
      assert.doesNotMatch(last.content,/number.*assignable to type 'string'/);
      return completion("Observed the new boolean diagnostic.");
    }
  }
  if (prompt.split("\n",1)[0]!==question) return;
  if (last.role==="user") {
    assert.ok(body.tools.some(t=>t.function.name==="editor_context"));
    assert.match(prompt,/2322|assignable/);
    return call("typed-problem","editor_context",{kind:"diagnostics",path:caller});
  }
  if (last.role!=="tool") return;
  const result=JSON.parse(last.content);
  if (last.tool_call_id==="typed-problem") {
    assert.ok(result.items.some(i=>i.path===caller && i.line===2 && i.code==="2322"));
    return call("typed-declaration","editor_context",{kind:"definitions",path:caller,line:2,column:25});
  }
  if (last.tool_call_id==="typed-declaration") {
    assert.ok(result.items.some(i=>i.path===source && i.line===1));
    return call("typed-reference","editor_context",{kind:"references",path:source,line:1,column:18});
  }
  assert.ok(result.items.some(i=>i.path===caller && i.line===2));
  return completion(done);
};

// Invoking Apply only dismisses the approval. Wait for the editor to reload the
// write and TypeScript to replace the caller's old 2322 before timing the reply.
async function waitForDiagnostic(vscode,uri,editedUri,wait=delay) {
  const deadline=Date.now()+30000;
  for (;;) {
    const applied=!editedUri || vscode.workspace.textDocuments.some(doc=>
      doc.uri.toString()===editedUri.toString() && doc.getText().trim()===changedSource.trim());
    const problems=vscode.languages.getDiagnostics(uri);
    if (applied && problems.some(d=>d.code===2322 && (!editedUri ||
        d.range.start.line===1 && /\bboolean\b/i.test(d.message)))) return;
    const remaining=deadline-Date.now();
    if (remaining<=0) {
      if (!applied) throw Error("The editor did not reload the approved change to "+source+".");
      const expected=editedUri ? "boolean error 2322 on line 2" : "error 2322";
      throw Error("Expected TypeScript "+expected+" in "+caller+". Observed: "+
        JSON.stringify(problems.map(d=>[d.code,d.range.start.line+1,d.message])));
    }
    await wait(Math.min(250,remaining));
  }
}
exports.waitForDiagnostic=waitForDiagnostic;

exports.verify=async function(frame,vscode,{send,reply,fresh,native}) {
  const workspace=vscode.workspace.workspaceFolders[0].uri.fsPath;
  const join=name=>path.join(workspace,name);
  await fs.mkdir(join("typed"),{recursive:true});
  await fs.writeFile(join("typed/tsconfig.json"),JSON.stringify({compilerOptions:{strict:true,noEmit:true},include:["*.ts"]}));
  await fs.writeFile(join(source),"export function measure(n: number) { return n+1; }\n");
  await fs.writeFile(join(caller),'import {measure} from "./measure";\nconst count: string = measure(1);\n');
  const uri=vscode.Uri.file(join(caller));
  const ts=await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(ts,vscode.ViewColumn.Beside);
  const declaration=await vscode.workspace.openTextDocument(vscode.Uri.file(join(source)));
  const originalDeclaration=declaration.getText();
  await waitForDiagnostic(vscode,uri);
  await vscode.commands.executeCommand("codefactory.open");
  await fresh(frame);
  const dialog=frame.locator("#editorContextDialog");
  const verifyMention=require("../../../tests/composer-mentions-fixture.cjs");
  await verifyMention(frame,{query:"measure",option:/^measure(?:\(\))? · typed\/measure\.ts:1$/,
    reference:"@typed/measure.ts#L1",expected:"export function measure"});
  await verifyMention(frame,{query:"measure.ts",option:"File · typed/measure.ts",
    reference:"@typed/measure.ts",expected:"export function measure"});
  async function setQueryField(id,value) {
    const field=dialog.locator(id);
    if (!await field.isVisible() || !await field.isEnabled()) return;
    // CDP text insertion can go to the source editor if native focus changes.
    // Dispatch the input event on the webview field that owns this query.
    await field.evaluate((input,text)=>{
      input.value=text;
      input.dispatchEvent(new Event("input",{bubbles:true}));
    },value);
  }
  async function inspect(kind,file,pattern) {
    if (!await dialog.isVisible()) await frame.locator("#editorContext").click();
    await dialog.locator("#contextKind").selectOption(kind);
    await setQueryField("#contextPath",file);
    await setQueryField("#contextLine","2");
    await setQueryField("#contextColumn","25");
    await dialog.locator("#queryContext").click();
    const option=dialog.locator("#contextResults option").filter({hasText:pattern}).first();
    try { await option.waitFor({state:"attached"}); }
    catch (error) {
      const state=await dialog.evaluate(node=>({
        open:node.open,kind:node.querySelector("#contextKind").value,path:node.querySelector("#contextPath").value,
        status:node.querySelector("[role=status]").textContent,
        options:Array.from(node.querySelector("#contextResults").options,option=>option.textContent),
      }));
      throw Error("Editor context query "+JSON.stringify(state)+" did not show "+pattern+". "+error.message);
    }
    await dialog.locator("#contextResults").selectOption(await option.getAttribute("value"));
  }
  await inspect("definitions",caller,/measure\.ts/i);
  await dialog.locator("#openContext").click();
  for (let i=0;i<30 && path.relative(join(source),vscode.window.activeTextEditor?.document.uri.fsPath || "")!=="";i++) await delay(100);
  assert.equal(path.relative(join(source),vscode.window.activeTextEditor.document.uri.fsPath),"");
  assert.equal(vscode.window.activeTextEditor.selection.start.line,0);
  assert.equal(vscode.window.activeTextEditor.selection.start.character,16);
  await vscode.commands.executeCommand("codefactory.open");
  assert.ok(vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputWebview,
    "Opening CodeFactory must finish activating the chat before returning to the caller.");
  await inspect("symbols",source,/^measure(?:\(\))? · typed\/measure\.ts:1:17$/);
  assert.equal(declaration.getText(),originalDeclaration,"A symbol lookup must leave the open declaration intact.");
  assert.equal(declaration.isDirty,false,"Looking up a symbol must not edit the source buffer.");
  await inspect("diagnostics",caller,/2322|assignable/);
  await dialog.locator("#attachContext").click();
  await dialog.waitFor({state:"hidden"});
  await send(frame,question);
  await reply(frame,done);
  // The built-in TypeScript service publishes diagnostics for visible files.
  // Keep the dependent caller in its own group while the proposal is reviewed.
  await vscode.window.showTextDocument(ts,{viewColumn:vscode.ViewColumn.Three,preview:false,preserveFocus:true});
  await send(frame,introduce);
  await native("Editor diagnostics","ApproveEdit");
  await waitForDiagnostic(vscode,uri,declaration.uri);
  await reply(frame,"Observed the new boolean diagnostic.");
  await send(frame,rename);
  await native("Semantic rename","ApproveEdit");
  await reply(frame,renamed);
  assert.match(await fs.readFile(join(source),"utf8"),/function estimate\(/);
  assert.match(await fs.readFile(join(caller),"utf8"),/import \{estimate\}[\s\S]*estimate\(1\)/);

  await fresh(frame);
  const textFile=join("typed/selection.txt"), imageFile=join("typed/swatch.png");
  await fs.writeFile(textFile,attachments.outside+"\nplaceholder\n"+attachments.outside);
  await fs.writeFile(imageFile,attachments.png);
  const editor=await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(textFile)),vscode.ViewColumn.Beside);
  const middle=attachments.outside+attachments.selected+attachments.outside;
  assert.ok(await editor.edit(edit=>edit.replace(editor.document.lineAt(1).range,middle)));
  editor.selection=new vscode.Selection(1,attachments.outside.length,1,attachments.outside.length+attachments.selected.length);
  assert.ok(editor.document.isDirty);
  await vscode.commands.executeCommand("codefactory.attachSelection");
  await frame.waitForFunction(()=>document.querySelector("#attachment").textContent.includes("selection.txt"));
  await frame.locator("#attachImage").click();
  await native("Image attachment","SelectFile",imageFile);
  await frame.locator("#reviewAttachments").click();
  const review=frame.locator("#attachmentsDialog[open]");
  const image=review.locator("#pendingAttachments option").filter({hasText:"swatch.png"});
  await image.waitFor({state:"attached"});
  assert.ok(!(await review.innerText()).includes(attachments.outside));
  await review.locator("#pendingAttachments").selectOption(await image.getAttribute("value"));
  await frame.waitForFunction(()=>document.querySelector("#attachmentImage").naturalWidth===2);
  await review.locator("#closeAttachments").click();
  await send(frame,attachments.prompt);
  await reply(frame,attachments.answer);
  assert.ok((await fs.readFile(textFile,"utf8")).includes("placeholder"));
  await editor.document.save();
};
