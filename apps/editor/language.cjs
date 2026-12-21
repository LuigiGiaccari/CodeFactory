const fs = require("node:fs/promises");
const path = require("node:path");

const kinds = ["diagnostics","symbols","workspaceSymbols","definitions","references","hover","incomingCalls","outgoingCalls"];
const severities = ["error","warning","information","hint"];
const tool = {
  type:"function", function:{name:"editor_context",
    description:"Query the editor language service for this workspace. Paths are relative; lines and UTF-16 columns are 1-based. Symbols lists a document outline. Definitions, references, hover and call hierarchy use the requested position. Omit a file and position to use the current editor cursor. An empty result means the provider reported no matches.",
    parameters:{type:"object",properties:{
      kind:{type:"string",enum:kinds},path:{type:"string"},line:{type:"integer",minimum:1},column:{type:"integer",minimum:1},query:{type:"string"},
    },required:["kind"],additionalProperties:false}},
};

function bounded(value,max) {
  const text=String(value ?? "");
  return text.length>max ? text.slice(0,max-1)+"…" : text;
}

function* outline(symbols,uri) {
  for (const symbol of symbols) {
    yield {uri:symbol.location?.uri || uri,range:symbol.selectionRange || symbol.location?.range || symbol.range,
      label:symbol.name,detail:symbol.detail || symbol.containerName};
    if (symbol.children?.length) yield* outline(symbol.children,uri);
  }
}

function diagnosticItem(uri,d) {
  return {uri,range:d.range,label:d.message,severity:severities[d.severity],source:d.source,
    code:typeof d.code==="object"?d.code.value:d.code};
}

async function providerResult(task,signal) {
  signal?.throwIfAborted();
  let timer,onAbort;
  try {
    return await Promise.race([task,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error("The language provider timed out.")),10000);
      onAbort=()=>reject(signal.reason);
      signal?.addEventListener("abort",onAbort,{once:true});
    })]);
  } finally {clearTimeout(timer);signal?.removeEventListener("abort",onAbort);}
}

exports.createEditorContext = function(vscode,targetFile,lastEditor,makeSelection) {
  const run=(command,...args)=>vscode.commands.executeCommand(command,...args);
  async function rootOf(workspace) {
    if (!vscode.workspace.isTrusted || !workspace) throw Error("Open a trusted workspace to inspect editor context.");
    return fs.realpath(workspace);
  }
  async function fileFor(root,ref) {
    const {file,stat}=await targetFile(root,ref);
    if (!stat || stat.nlink!==1) throw Error("Choose a regular file in this workspace.");
    return file;
  }
  function relative(root,uri) {
    if (uri?.scheme!=="file") throw Error("Choose a local workspace file.");
    return path.relative(root,uri.fsPath).split(path.sep).join("/");
  }
  function inScope(root,uri) {
    if (uri.scheme!=="file") return false;
    const name=relative(root,uri);
    return name && !path.isAbsolute(name) && !name.split("/").some(part=>part===".." || part.toLowerCase()===".git");
  }
  function pos(doc,line,column) {
    if (![line,column].every(n=>Number.isSafeInteger(n) && n>=1) || line>doc.lineCount || column>doc.lineAt(line-1).text.length+1)
      throw Error("Choose a line and column within this document.");
    return new vscode.Position(line-1,column-1);
  }
  async function query(workspace,options,signal) {
    const root=await rootOf(workspace);
    const {kind,path:ref,line,column,query:search=""}=options || {};
    if (!kinds.includes(kind) || typeof search!=="string" || search.length>256 ||
        (ref!==undefined && (typeof ref!=="string" || !ref)) ||
        ((line!==undefined || column!==undefined) && ![line,column].every(n=>Number.isSafeInteger(n) && n>=1)))
      throw Error("Choose a valid editor query and position.");
    const editor=lastEditor();
    const active=editor && !editor.document.isClosed ? editor : undefined;
    const docNeeded=kind!=="workspaceSymbols" && (kind!=="diagnostics" || ref!==undefined);
    let doc,uri,at;
    if (docNeeded) {
      if (!ref && !active) throw Error("Open a source file or specify a workspace path.");
      const file=await fileFor(root,ref || relative(root,active.document.uri));
      uri=vscode.Uri.file(file);
      doc=await vscode.workspace.openTextDocument(uri);
      at=line!==undefined?pos(doc,line,column):(active?.document===doc?active.selection.active:new vscode.Position(0,0));
    }

    async function* candidates() {
      if (kind==="diagnostics") {
        const files=uri?[[uri,vscode.languages.getDiagnostics(uri)]]:vscode.languages.getDiagnostics();
        for (const [file,problems] of files) {
          if (!inScope(root,file)) continue;
          for (const problem of problems) yield diagnosticItem(file,problem);
        }
      } else if (kind==="symbols" || kind==="workspaceSymbols") {
        const results=kind==="symbols"?await run("vscode.executeDocumentSymbolProvider",uri):
          await run("vscode.executeWorkspaceSymbolProvider",search);
        yield* outline(results || [],uri);
      } else if (kind==="hover") {
        for (const result of await run("vscode.executeHoverProvider",uri,at) || []) {
          const parts=result.contents.map(item=>typeof item==="string"?item:item.value);
          yield {uri,range:result.range || new vscode.Range(at,at),label:"Hover",detail:parts.join("\n")};
        }
      } else if (kind==="incomingCalls" || kind==="outgoingCalls") {
        const roots=await run("vscode.prepareCallHierarchy",uri,at);
        for (const symbol of (roots || []).slice(0,8)) {
          const incoming=kind==="incomingCalls";
          for (const result of await run(incoming?"vscode.provideIncomingCalls":"vscode.provideOutgoingCalls",symbol) || []) {
            const target=incoming?result.from:result.to;
            yield {uri:target.uri,range:target.selectionRange,label:target.name,detail:target.detail};
          }
        }
      } else {
        const command=kind==="definitions"?"vscode.executeDefinitionProvider":"vscode.executeReferenceProvider";
        const word=doc.getWordRangeAtPosition(at);
        for (const location of await run(command,uri,at) || []) yield {uri:location.targetUri || location.uri,
          range:location.targetSelectionRange || location.targetRange || location.range,
          label:word?doc.getText(word):kind==="definitions"?"Definition":"Reference"};
      }
    }
    const collect=async()=>{
      const items=[],verified=new Map(),seen=new Set();
      let scanned=0,bytes=0;
      for await (const candidate of candidates()) {
        signal?.throwIfAborted();
        if (++scanned>1024) return {items,truncated:true};
        if (!candidate.range || candidate.uri?.scheme!=="file") continue;
        const ref=relative(root,candidate.uri);
        if (!verified.has(ref)) {
          try {await fileFor(root,ref);verified.set(ref,true);} catch {verified.set(ref,false);}
        }
        if (!verified.get(ref)) continue;
        const {start,end}=candidate.range;
        const item={path:ref,line:start.line+1,column:start.character+1,endLine:end.line+1,endColumn:end.character+1,
          label:bounded(candidate.label,512)};
        for (const field of ["detail","severity","code","source"]) if (candidate[field]!=null) item[field]=bounded(candidate[field],field==="detail"?1600:100);
        if (search && ![item.path,item.label,item.detail,item.code].some(s=>s?.toLowerCase().includes(search.toLowerCase())) && kind!=="workspaceSymbols") continue;
        const serialized=JSON.stringify(item);
        if (seen.has(serialized)) continue;
        bytes+=Buffer.byteLength(serialized);
        if (items.length>=64 || bytes>24576) return {items,truncated:true};
        seen.add(serialized);items.push(item);
      }
      return {items,truncated:false};
    };
    return providerResult(collect(),signal);
  }

  async function selection(workspace,editor=lastEditor()) {
    if (!editor || editor.document.isClosed || editor.selection.isEmpty) throw Error("Select source code in the editor first.");
    const range=editor.selection,document=editor.document;
    if (document.offsetAt(range.end)-document.offsetAt(range.start)>64*1024) throw Error("Select up to 64 KiB of code.");
    const text=document.getText(range);
    const root=await rootOf(workspace),name=relative(root,document.uri);
    await fileFor(root,name);
    const endLine=range.end.character===0 && range.end.line>range.start.line?range.end.line:range.end.line+1;
    return makeSelection(name,range.start.line+1,endLine,text);
  }
  const symbolDocuments=new WeakMap();
  async function mentionSymbols(workspace,search,signal) {
    const root=await rootOf(workspace);
    const {items}=await query(root,{kind:"workspaceSymbols",query:search},signal);
    const choices=[],documents=new Map();
    for (const {path:ref,line,label} of items.slice(0,12)) {
      signal?.throwIfAborted();
      if (!documents.has(ref)) {
        const file=await fileFor(root,ref);
        documents.set(ref,await vscode.workspace.openTextDocument(vscode.Uri.file(file)));
      }
      const doc=documents.get(ref);
      if (doc.isClosed || line<1 || line>doc.lineCount) continue;
      const choice={kind:"symbol",path:ref,line,label};
      symbolDocuments.set(choice,{doc,version:doc.version});
      choices.push(choice);
    }
    return choices;
  }
  async function mention(workspace,item) {
    const file=await fileFor(await rootOf(workspace),item.path);
    const doc=await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    if (item.kind==="symbol") {
      const observed=symbolDocuments.get(item);
      if (observed?.doc!==doc || observed.version!==doc.version || doc.isClosed)
        throw Error("The document changed since this symbol was found. Search again.");
      return makeSelection(item.path,item.line,item.line,doc.lineAt(item.line-1).text);
    }
    const text=doc.getText();
    if (Buffer.byteLength(text)>64000 || !text.isWellFormed() || /[\x00-\x08\x0e-\x1f\x7f]/u.test(text))
      throw Error("Choose a UTF-8 text file of 64 KB or less.");
    return {name:item.path,text};
  }
  async function open(workspace,item) {
    const file=await fileFor(await rootOf(workspace),item.path);
    const doc=await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    const range=new vscode.Range(pos(doc,item.line,item.column),pos(doc,item.endLine,item.endColumn));
    await vscode.window.showTextDocument(doc,{viewColumn:vscode.ViewColumn.Beside,selection:range,preview:true});
  }
  const {beforeEdit,afterEdit}=require("./edit-diagnostics.cjs").editDiagnostics(vscode,{rootOf,fileFor,relative,inScope,bounded,severities});
  const {renameTool,renamePlanner}=require("./rename.cjs");
  const prepareRename=renamePlanner(vscode,{rootOf,fileFor,relative,pos,providerResult});
  return {query,open,selection,mention,mentionSymbols,tools:{definitions:[tool,renameTool],beforeEdit,afterEdit,prepareRename,
    invoke:async(call,{workspace,signal})=>JSON.stringify(await query(workspace,JSON.parse(call.arguments),signal))}};
};
