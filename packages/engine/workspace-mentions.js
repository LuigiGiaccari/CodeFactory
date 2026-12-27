import fs from "node:fs/promises";
import {searchWorkspace} from "./search.js";
import {targetFile} from "./workspace.js";
import {readText, validText} from "./text-file.js";
import {readSelection} from "./attachments.js";

const maximumFileBytes = 64000;
const revision=stat=>[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(":");

export async function searchMentions(workspace, query, editorContext, signal) {
  if (!workspace || typeof query !== "string" || !query.trim() || query.length > 128)
    throw Error("Type part of a workspace filename or symbol.");
  const root = await fs.realpath(workspace);
  // Resolve only exact paths returned by workspace search. A typed line
  // suffix must never broaden a filename search or select a different file.
  const range=!editorContext && /^(.*?)(?:#L|:)(\d+)(?:-L?(\d+))?$/i.exec(query);
  if (range) {
    const [,name,first,last=first]=range;
    const line=Number(first), endLine=Number(last);
    if (!name || line<1 || !Number.isSafeInteger(endLine) || endLine<line || endLine-line>=256)
      throw Error("Use a line range of 1 to 256 lines, starting at line 1 or later.");
    const lookup=JSON.parse(await searchWorkspace({query:name,mode:"path"},root,signal,{previewLocations:true}));
    const path=name.replaceAll("\\","/").replace(/^(?:\.\/)+/,"");
    if (!lookup.matches.some(item=>item.path===path)) return [];
    const {stat}=await targetFile(root,path);
    if (!stat?.isFile()) return [];
    const selected=await readSelection(root,path,line,endLine,{clipEnd:true});
    return [{kind:"file",path,line,endLine:selected.endLine,clipped:selected.endLine!==endLine,
      revision:revision(stat),detail:selected.text.slice(0,200)}];
  }
  const symbols = async () => {
    if (!/^[$_\p{ID_Start}][$\p{ID_Continue}]*$/u.test(query)) return [];
    if (editorContext) return editorContext.mentionSymbols(root,query,signal);
    // Desktop has no language server. Show identifier locations with the actual
    // source line so callers can distinguish declarations and references.
    const data = await searchWorkspace({query,mode:"text"},root,signal,{previewLocations:true});
    return JSON.parse(data).matches.flatMap(({path,line,text,snippetOffset})=>{
      const identifier = /[$_\p{ID_Start}][$\p{ID_Continue}]*/gu;
      for (const match of text.matchAll(identifier)) {
        if (match.index === snippetOffset)
          return [{kind:"symbol",path,line,label:match[0],detail:text.trim()}];
      }
      return [];
    }).slice(0,12);
  };
  const [files, locations] = await Promise.allSettled([
    searchWorkspace({query,mode:"path"},root,signal,{previewLocations:true}),symbols(),
  ]);
  signal?.throwIfAborted();
  if (files.status==="rejected") throw files.reason;
  const matches=JSON.parse(files.value).matches.slice(0,12).map(({path})=>({kind:"file",path}));
  if (locations.status==="fulfilled") return [...matches,...locations.value];
  // Filename matches are usable even while the editor's symbol provider is unavailable.
  if (editorContext && matches.length) return matches;
  throw locations.reason;
}

export async function snapshotMention(workspace, item, editorContext) {
  const root = await fs.realpath(workspace);
  const {file,stat} = await targetFile(root,item.path);
  if (!stat?.isFile() || stat.nlink!==1) throw Error("Choose a regular workspace file without aliases.");
  if (editorContext) return editorContext.mention(root,item);
  if (item.kind==="file" && item.line) {
    if (item.revision && revision(stat)!==item.revision) throw Error("The file changed. Search again before attaching it.");
    const selected=await readSelection(root,item.path,item.line,item.endLine);
    const latest=await targetFile(root,item.path);
    if (!latest.stat || revision(stat)!==revision(latest.stat)) throw Error("The file changed. Search again before attaching it.");
    return selected;
  }
  if (item.kind==="symbol") {
    const selected = await readSelection(root,item.path,item.line,item.line);
    if (!selected.text.includes(item.label)) throw Error("The symbol moved. Search again.");
    return selected;
  }
  if (stat.size > maximumFileBytes) throw Error("Choose a text file of 64 KB or less.");
  const text = await readText(file,stat);
  if (!validText(text)) throw Error("Choose a UTF-8 text file.");
  return {name:item.path,text};
}
