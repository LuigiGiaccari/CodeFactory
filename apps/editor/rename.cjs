// VS Code exposes only text edits through WorkspaceEdit.entries(). Check the
// complete entry count as well so a resource operation cannot be silently lost.
function textEntries(edit) {
  const entries = edit?.entries();
  if (!entries?.length) throw Error("The language provider found no rename edits.");
  const count = entries.reduce((sum,[,changes]) => sum + changes.length,0);
  if (!Array.isArray(edit._allEntries?.()) || edit._allEntries().length !== count ||
      entries.some(([,changes]) => changes.some(change => change.newEol !== undefined || typeof change.newText !== "string")))
    throw Error("This rename includes unsupported file, notebook or line-ending operations.");
  if (entries.length > 16 || count > 1000) throw Error("A rename can change up to 16 files and 1,000 occurrences.");
  return entries;
}

exports.renameTool = {type:"function",function:{name:"rename_symbol",
  description:"Rename a symbol and its references using the editor language provider. Use a relative file path and 1-based line and UTF-16 column. The user must approve a single preview of all changes.",
  parameters:{type:"object",properties:{path:{type:"string"},line:{type:"integer",minimum:1},column:{type:"integer",minimum:1},newName:{type:"string",minLength:1}},
    required:["path","line","column","newName"],additionalProperties:false}}};

exports.renamePlanner = function(vscode,{rootOf,fileFor,relative,pos,providerResult}) {
  return async function prepareRename(args,{workspace,signal}) {
    const {path:ref,line,column,newName} = args;
    if (typeof newName !== "string" || !newName.trim() || newName.length > 256 || /[\x00-\x1f\x7f]/u.test(newName))
      throw Error("Choose a nonempty symbol name on one line.");
    const root = await rootOf(workspace);
    const origin = vscode.Uri.file(await fileFor(root,ref));
    const source = await vscode.workspace.openTextDocument(origin), version = source.version;
    if (source.isDirty) throw Error("Save or discard unsaved editor changes before renaming.");
    const changed = new Set();
    const listener = vscode.workspace.onDidChangeTextDocument(event => changed.add(event.document.uri.toString()));
    try {
      const edit = await providerResult(vscode.commands.executeCommand("vscode.executeDocumentRenameProvider",origin,pos(source,line,column),newName),signal);
      const entries = textEntries(edit);
      const files = [], documents = [[source,version,relative(root,origin)]];
      let totalBytes = 0;
      for (const [uri,edits] of entries) {
        const name = relative(root,uri);
        const file = await fileFor(root,name);
        const {size} = await require("node:fs/promises").stat(file);
        totalBytes += size;
        if (totalBytes > 8 * 1024 * 1024) throw Error("Rename source files together exceed 8 MiB.");
        const doc = await vscode.workspace.openTextDocument(uri);
        const original = doc.getText();
        documents.push([doc,doc.version,name]);
        const spans = edits.map(({range,newText}) => {
          const start = pos(doc,range.start.line+1,range.start.character+1);
          const end = pos(doc,range.end.line+1,range.end.character+1);
          return {start:doc.offsetAt(start),end:doc.offsetAt(end),line:start.line+1,column:start.character+1,newText};
        }).sort((a,b) => a.start-b.start || a.end-b.end);
        files.push({path:name,original,spans});
      }
      function verifyEditor(applied=[]) {
        signal?.throwIfAborted();
        if (!vscode.workspace.isTrusted || documents.some(([doc,rev,name]) => !applied.includes(name) && (doc.isDirty || doc.isClosed || doc.version!==rev || changed.has(doc.uri.toString()))))
          throw Error("A rename document changed. Request a fresh preview.");
      }
      verifyEditor();
      return {newName,files,verifyEditor};
    } finally { listener.dispose(); }
  };
};
