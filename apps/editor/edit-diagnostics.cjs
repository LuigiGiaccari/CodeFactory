const path = require("node:path");

exports.editDiagnostics = function(vscode,{rootOf,fileFor,relative,bounded,severities}) {
  const maxFiles=256, maxProblems=4096, maxReport=12;
  function inScope(root,uri) {
    if (uri.scheme!=="file") return false;
    const name=relative(root,uri);
    return name && !path.isAbsolute(name) && !name.split("/").some(part=>part===".." || part.toLowerCase()===".git");
  }
  function key(d) { return JSON.stringify([d.severity,d.source,d.code?.value??d.code,d.message]); }
  function snapshot(root,editedUri) {
    const files=new Map();
    let scanned=0, incomplete=false;
    const edited=editedUri.toString();
    // Give the edited document first place in the budget on every snapshot.
    const all=[[editedUri,vscode.languages.getDiagnostics(editedUri)],...vscode.languages.getDiagnostics().filter(([uri])=>uri.toString()!==edited)];
    for (const [uri,diagnostics] of all) {
      if (!inScope(root,uri)) continue;
      if (files.size>=maxFiles || scanned+diagnostics.length>maxProblems) {incomplete=true;break;}
      scanned+=diagnostics.length;
      const counts=new Map();
      for (const d of diagnostics) {
        if (d.severity!==0 && uri.toString()!==edited) continue;
        const id=key(d);
        counts.set(id,(counts.get(id)||0)+1);
      }
      files.set(uri.toString(),{uri,counts,diagnostics});
    }
    return {files,incomplete};
  }
  async function beforeEdit(ref,{workspace}) {
    const root=await rootOf(workspace);
    // New files do not exist yet. The engine has already validated this path.
    return snapshot(root,vscode.Uri.file(path.resolve(root,ref)));
  }
  async function afterEdit(ref,baseline,{workspace,signal}) {
    const root=await rootOf(workspace), uri=vscode.Uri.file(await fileFor(root,ref));
    const doc=await vscode.workspace.openTextDocument(uri);
    if (doc.languageId==="plaintext") return "";
    if (!vscode.window.visibleTextEditors.some(editor=>editor.document===doc))
      await vscode.window.showTextDocument(doc,{viewColumn:vscode.ViewColumn.Beside,preserveFocus:true,preview:true});
    function changes() {
      const current=snapshot(root,uri), candidates=[];
      for (const [id,entry] of current.files) {
        if (!baseline.files.has(id) && baseline.incomplete) continue;
        const counts=new Map(baseline.files.get(id)?.counts);
        for (const d of entry.diagnostics) {
          if (d.severity!==0 && id!==uri.toString()) continue;
          const k=key(d);
          if (counts.get(k)) counts.set(k,counts.get(k)-1);
          else candidates.push({uri:entry.uri,d});
        }
      }
      return candidates;
    }
    // Providers often publish affected documents separately from the edited
    // file. Let related updates settle, with a hard upper bound on the wait.
    let timer,quiet,listener,onAbort;
    try {
      signal?.throwIfAborted();
      await new Promise(resolve=>{
        const settle=()=>{clearTimeout(quiet);quiet=setTimeout(resolve,750);};
        listener=vscode.languages.onDidChangeDiagnostics(event=>{
          if (event.uris.some(value=>inScope(root,value)) && changes().length) settle();
        });
        timer=setTimeout(resolve,3500);
        if (changes().length) settle();
        onAbort=resolve;
        signal?.addEventListener("abort",onAbort,{once:true});
      });
      signal?.throwIfAborted();
      const verified=new Map(), lines=[];
      for (const entry of changes()) {
        const name=relative(root,entry.uri);
        if (!verified.has(name)) {
          try { await fileFor(root,name); verified.set(name,true); } catch { verified.set(name,false); }
        }
        if (!verified.get(name)) continue;
        const {d}=entry;
        if (lines.length===maxReport) {lines.push("Further diagnostics omitted.");break;}
        lines.push(severities[d.severity]+" "+name+":"+(d.range.start.line+1)+":"+(d.range.start.character+1)+" "+bounded(d.message,240));
      }
      return lines.length ? "New editor diagnostics:\n"+lines.join("\n") : "";
    } finally {clearTimeout(timer);clearTimeout(quiet);listener?.dispose();if (onAbort) signal?.removeEventListener("abort",onAbort);}
  }
  return {beforeEdit,afterEdit};
};
