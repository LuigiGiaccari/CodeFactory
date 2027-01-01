import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

const textLimit=64000;
class OversizedAttachment extends Error {}

function withSource(item,file,workspace) {
  if (workspace) {
    const relative=path.relative(workspace,file).split(path.sep).join("/");
    if (relative.split("/").every(part=>part && part!=="." && part!=="..") &&
        !/[:\\\p{Cc}]/u.test(relative) && relative.split("/").at(-1)===item.name)
      item.sourcePath=relative;
  }
  return item;
}

export function attachmentNames(attachments,local=false) {
  // A page-derived label is for the local composer only. Never copy it into
  // a provider message, a receipt heading or a retry reference.
  const items=Array.from(attachments.values(),item=>local && item.kind==="image" && item.captureLabel?
    {...item,name:item.captureLabel}:item);
  return items.map((item,index)=>{
    const peers=items.filter(other=>other.name===item.name);
    if (peers.length===1) return item.name;
    const ordinal=label=>label+" (attachment "+(index+1)+")";
    const source=item.sourcePath;
    if (!source) return ordinal(item.name);
    const otherPaths=peers.map(other=>other.sourcePath).filter(other=>other && other!==source);
    const parts=source.split("/");
    let label="./"+source;
    for (let depth=2;depth<=parts.length;depth++) {
      const suffix=parts.slice(-depth).join("/");
      if (!otherPaths.some(other=>other===suffix || other.endsWith("/"+suffix))) {
        label=suffix;
        break;
      }
    }
    return peers.filter(other=>other.sourcePath===source).length>1 ? ordinal(label) : label;
  });
}

// The renderer only receives display labels and a one-use capability.
// Retain the identity of skipped files so a later retry can detect edits.
async function fileVersion(file) {
  try {
    const s=await fs.stat(file,{bigint:true});
    return s.isFile() ? [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(":") : null;
  } catch { return null; }
}

async function textFile(filename) {
  const file=await fs.open(filename,"r");
  try {
    const info=await file.stat();
    if (!info.isFile()) throw Error("Choose a regular text file.");
    if (info.size>textLimit) throw new OversizedAttachment("Choose a text file of 64 KB or less.");
    const buffer=Buffer.alloc(textLimit+1);
    let length=0;
    while (length<buffer.length) {
      const {bytesRead}=await file.read(buffer,length,buffer.length-length,length);
      if (!bytesRead) break;
      length+=bytesRead;
    }
    const bytes=buffer.subarray(0,length);
    if (length>textLimit) throw new OversizedAttachment("Choose a text file of 64 KB or less.");
    if (bytes.includes(0)) throw Error("This is not a UTF-8 text file.");
    let text;
    try { text=new TextDecoder("utf-8",{fatal:true}).decode(bytes); }
    catch { throw Error("This is not a UTF-8 text file."); }
    return {name:path.basename(filename),text};
  } finally {await file.close();}
}

// A queued item owns an independent snapshot manifest. Opening its picker never
// changes the ordinary composer, including while its attachments are in flight.
export function queuedAttachmentPanels(api,getEngine) {
  const store=api.draftAttachments || api.savedTabDrafts;
  let linePicker;
  return async function open(key,workspace,id) {
    if (!store || !workspace || typeof id!=="string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id))
      throw Error("Choose a queued follow-up in this workspace.");
    const owner=key+".followup."+id;
    let response={};
    const panel=contextPanel({...api,queueReferences:true,draftAttachments:store,savedTabDrafts:undefined,editorContext:undefined,
      chooseBatchOverflow:false,chooseSelectionPreview:undefined,skippedFilePreview:undefined,readAttachmentSource:undefined,
      chooseAttachmentFiles:images=>api.chooseAttachmentFiles(images,true)},getEngine,(type,data)=>{
      if (type==="batchAttached") response.summary=data.summary;
      if (type==="attachmentPreview") response.preview=data;
      if (type==="chooseLines") {linePicker={panel,owner,name:data.name,token:data.token}; response.lines=data;}
    });
    await panel.selectDraft(owner,undefined,false,workspace);
    const original=new Set(panel.references().map(ref=>ref.id));
    async function action(message) {
      if (["addLines","previewLines","findLines","cancelLines"].includes(message.action)) {
        const selected=linePicker;
        if (selected?.owner!==owner || selected.token!==message.token) throw Error("Choose the source file again.");
        if (message.action==="previewLines")
          return {items:panel.references(),page:await api.queueLinePreview(workspace,selected.name,message.page)};
        if (message.action==="findLines") {
          const cursor=message.more && selected.query===message.query ? selected.cursor : undefined;
          const found=await api.queueLineSearch(workspace,selected.name,message.query,cursor);
          selected.query=message.query;selected.cursor=found.nextCursor;
          return {items:panel.references(),found:{matches:found.matches.map(({line,column})=>({line,column})),
            more:!!found.nextCursor,truncated:found.truncated}};
        }
        if (message.action==="cancelLines") {linePicker=undefined;return {items:panel.references()};}
        await selected.panel.handle({...message,type:"addLines"},workspace);
        linePicker=undefined;
        return {items:selected.panel.references()};
      }
      if (message.action==="discard") await panel.reset();
      else if (["attach","attachImage","attachSelection","removeAttachment","attachmentPreview"].includes(message.action))
        await panel.handle({...message,type:message.action,id:message.attachmentId},workspace);
      else throw Error("Invalid follow-up attachment action.");
      if (response.lines) response.lines.page=await api.queueLinePreview(workspace,response.lines.name);
      return {...response,items:panel.references()};
    }
    function values(refs) {
      if (!Array.isArray(refs) || !refs.length || refs.length>8 ||
          refs.some(ref=>typeof ref?.id!=="string") || new Set(refs.map(ref=>ref.id)).size!==refs.length)
        throw Error("Review the attachment list on this queued follow-up.");
      try { return panel.values(refs); }
      catch {throw Error("A queued attachment is unavailable. Remove or replace it before sending.");}
    }
    async function discardAdded(items) {
      const current=await store.load(owner,workspace), next=new Map(current);
      for (const {id} of items) if (!original.has(id)) next.delete(id);
      if (next.size!==current.size) await store.save(owner,workspace,next,current);
    }
    return {action,values,receiptHeadings:panel.receiptHeadings,reset:()=>store.save(owner,workspace,new Map()),discardAdded};
  };
}

export function contextPanel(api,getEngine,post) {
  const parkedAttachments=new Map();
  let attachments=new Map();
  const store=api.draftAttachments;
  const savedTabs=api.savedTabDrafts;
  const restoredTabs=new Map();
  let draftKey, draftWorkspace, source, result, setupAttachments;
  let removedAttachment, pendingBatch, skippedBatch;
  // One reversible decision per recently opened composer. Only desktop mention
  // snapshots qualify. Never retain general attachment history or images here.
  const choiceReceipts=new Map();
  // Paths chosen outside the workspace stay local to this panel.
  const pickedPaths=new WeakMap();
  // Do not put original files in saved drafts or outgoing attachments. Keep
  // lineage only as long as a live snapshot is holding onto it.
  const sourceUpdates=new Map();
  const trims=new WeakMap();
  function priorTrim(item) {
    const prior=trims.get(item);
    return prior && prior.keys.every(id=>attachments.has(id)) ? prior : undefined;
  }
  async function undoTrim({id,draftKey:key,original}) {
    const current=attachments.get(id), prior=priorTrim(current);
    if (!key || key!==draftKey || !prior) return;
    const target=original ? prior.root : prior;
    const next=new Map();
    for (const [k,v] of attachments) {
      if (k===prior.keys[0]) next.set(target.id,target.item);
      else if (!prior.keys.includes(k)) next.set(k,v);
    }
    await replace(next,undefined,{replacedId:prior.keys[0],replacementId:target.id,updatedSource:true});
  }
  let mentionSearch, mentionResults;
  function clearMentions() {
    mentionSearch?.abort();
    mentionResults=undefined;
  }
  async function findMentions(message,workspace) {
    if (!draftKey || message.draftKey!==draftKey) return;
    clearMentions();
    if (!workspace || !message.query) return;
    const controller=new AbortController();
    mentionSearch=controller;
    try {
      if (api.editorContext && !api.canManageProfile()) throw Error("Open a trusted workspace to search for mentions.");
      const items=await api.workspaceMentions.searchMentions(workspace,message.query,api.editorContext,controller.signal);
      if (controller.signal.aborted) return;
      // Only offer to combine full lines in the same workspace file revision.
      const first=items[0];
      if (first?.kind==="file" && first.line && first.revision && !first.clipped && api.readAttachmentSource) {
        for (const [id,existing] of attachments) {
          const range=existing.sourceRange;
          if (!range || range.repository || range.path!==first.path || range.revision!==first.revision ||
              range.startColumn || range.endColumn!=null || !range.includeBreak ||
              (message.editedId!==id && (existing.endLine<first.line || existing.startLine>first.endLine)) ||
              (existing.startLine===first.line && existing.endLine===first.endLine)) continue;
          const update=message.editedId===id;
          const union={...first,line:update ? first.line : Math.min(first.line,existing.startLine),
            endLine:update ? first.endLine : Math.max(first.endLine,existing.endLine),combine:id};
          if (union.endLine-union.line>=256) continue;
          try {
            const merged=await api.workspaceMentions.snapshotMention(workspace,union,api.editorContext);
            union.tokens=Math.ceil(Buffer.byteLength("Selected code: "+merged.name+":"+union.line+"-"+union.endLine+"\n"+merged.text)/4);
            union.detail=merged.text.slice(0,200);
            if (update) {
              const before=Math.ceil(Buffer.byteLength("Selected code: "+existing.name+":"+existing.startLine+"-"+existing.endLine+"\n"+existing.text)/4);
              union.update={from:existing.startLine,to:existing.endLine,delta:union.tokens-before,
                ...(message.compare && {previous:existing.text,current:merged.text})};
            }
            items.push(union);
          } catch { /* The uncombined request may still fit the selection limit. */ }
          break;
        }
      }
      if (controller.signal.aborted) return;
      mentionResults={items,workspace,draftKey,token:randomUUID()};
      post("mentionResults",{items,draftKey,token:mentionResults.token,request:message.request});
    } catch (error) {
      if (!controller.signal.aborted) post("mentionResults",{items:[],error:error.message,draftKey,request:message.request});
    }
  }
  function references(refs,local=false) {
    const names=attachmentNames(attachments,local);
    const all=Array.from(attachments,([id,a],i)=>({
      id,kind:a.kind || "text",name:names[i],
      ...(api.queueReferences && a.kind!=="missing" && {contentKey:createHash("sha256").update(a.bytes ?? a.text ?? "").digest("hex")}),
      label:a.kind==="selection"?names[i]+" · lines "+a.startLine+"–"+a.endLine:names[i],
    }));
    return refs===undefined ? all : Array.from(selected(refs).keys(),id=>all.find(item=>item.id===id));
  }
  function selected(refs) {
    if (refs===undefined) return attachments;
    if (!Array.isArray(refs) || refs.length>8) throw Error("Review the retry attachments again.");
    const subset=new Map();
    for (const {id} of refs) {
      if (!attachments.has(id)) throw Error("An original attachment is unavailable. Review the retry attachments again.");
      subset.set(id,attachments.get(id));
    }
    return subset;
  }
  function report(change) {
    const items=references(undefined,true);
    // Keep search metadata local to the composer, out of receipts and retries.
    for (const ref of items) {
      const item=attachments.get(ref.id), range=item.sourceRange;
      if (item.kind==="image" && /^Viewport [^\n]+\nRegion [^\n]+\n/.test(item.caption||""))
        ref.annotationComment=item.caption.replace(/^Viewport [^\n]+\nRegion [^\n]+\n/,"");
      if (range) {
        ref.sourceKey=JSON.stringify([range.repository,range.path]);
        if (item.startLine===item.endLine && item.text.length<=32 && item.text.trim())
          ref.excerptLabel=item.text.trim();
      }
      if (item.excerptParts?.length) ref.snapshotRanges=item.excerptParts.map(({start,end})=>[start,end]);
      ref.groupUpdated=[...sourceUpdates.values()].some(entry=>entry.group?.has(ref.id));
      if (sourceUpdates.has(ref.id)) {
        ref.updated=true;
        if (sourceUpdates.get(ref.id).group) ref.updateCount=sourceUpdates.get(ref.id).group.size;
        ref.updateOrder=Array.from(sourceUpdates.keys()).indexOf(ref.id);
      }
      if (range && !range.repository) ref.workspacePath=range.path;
      if (item.sourceDiff) {
        const {path,repository,subfolder}=item.sourceDiff;
        ref.diffSource={path:[subfolder,path].filter(Boolean).join("/"),repository};
      }
      if (item.kind==="selection" && (range?.startColumn || range?.endColumn!==undefined))
        ref.columns={first:1+(range.startColumn||0),last:range.endColumn};
      const excerpt=range?.excerpt;
      if (item.kind==="selection" && typeof excerpt?.batch==="string" && Array.isArray(excerpt.lines) &&
          excerpt.lines.length>0 && excerpt.lines.length<=256 && excerpt.lines.every(Number.isSafeInteger) &&
          [0,1,2,3,5].includes(excerpt.padding) && typeof excerpt.revision==="string")
        ref.excerpt={...excerpt,name:item.name,path:range.path,repository:range.repository};
      // Coverage includes actual padding, but never a partial line. Keep it
      // separate from editable search hits and out of send/retry references.
      const revision=ref.excerpt?.revision || range?.revision;
      if (ref.columns && typeof revision==="string")
        ref.partial={path:range.path,repository:range.repository,revision,startLine:item.startLine,endLine:item.endLine,
          first:ref.columns.first,last:ref.columns.last,includeBreak:!!range.includeBreak};
      if (item.kind==="selection" && typeof revision==="string" && !range.startColumn && range.endColumn===undefined &&
          item.startLine>0 && item.startLine<=item.endLine && item.endLine-item.startLine<256)
        ref.coverage={path:range.path,repository:range.repository,revision,
          lines:Array.from({length:item.endLine-item.startLine+1},(_,i)=>item.startLine+i)};
    }
    const paths=Array.from(attachments.values(),item=>item.sourcePath);
    const diffKeys=Array.from(attachments.values()).filter(item=>item.kind==="text" && item.name.startsWith("Diff · "))
      .map(item=>createHash("sha256").update(item.text).digest("hex"));
    post("attached",{draftKey,name:items.map(item=>item.label).join(", "),items,...change,
      ...(skippedBatch && {retryToken:skippedBatch.token}),
      ...(api.savedTabDrafts && paths.some(Boolean) && {draftPaths:paths}),
      ...(diffKeys.length && {diffKeys}),
      ...(removedAttachment && {undoRemoval:{id:removedAttachment.id,label:removedAttachment.label,
        ...(removedAttachment.choiceIds && {choices:true,ids:removedAttachment.choiceIds}),
        trimmed:!!removedAttachment.replacementId && !removedAttachment.swap,
        ...(removedAttachment.batch && {batch:true}),
        ...(removedAttachment.swap && {swapped:true})}})});
  }
  // Retire a choice when that path has a newer attachment. Preserve the
  // current order and contents of every file added after the decisions.
  function rebaseChoices(next,receipt) {
    const {previous}=receipt;
    const source=item=>item.sourceRange?.path || item.sourcePath;
    const choiceIds=receipt.choiceIds.filter(id=>{
      const saved=previous.get(id);
      return !next.has(id) && ![...next.values()].some(item=>source(saved) && source(item)===source(saved) &&
        item.sourceRange?.repository===saved.sourceRange?.repository &&
        item.startLine===saved.startLine && item.endLine===saved.endLine);
    });
    if (!choiceIds.length) return;
    const restored=new Map();
    for (const [id,item] of previous) {
      if (next.has(id)) restored.set(id,next.get(id));
      else if (choiceIds.includes(id)) restored.set(id,item);
    }
    for (const [id,item] of next) restored.set(id,item);
    return {...receipt,previous:restored,id:choiceIds[0],choiceIds};
  }
  async function replace(next,removed,change) {
    if (!removed && !change?.restoredChoices && removedAttachment?.choiceIds &&
        next.size>attachments.size && [...attachments.keys()].every(id=>next.has(id)))
      removed=rebaseChoices(next,removedAttachment);
    if (store && draftKey) await store.save(draftKey,draftWorkspace,next,attachments);
    attachments=next;
    for (const id of sourceUpdates.keys()) if (!next.has(id)) sourceUpdates.delete(id);
    // Each consecutive removal strictly reduces the set (at most eight).
    if (removed && change?.removedId && removedAttachment?.single)
      removed.earlier=removedAttachment;
    removedAttachment=removed;
    report(change);
  }
  async function readFullLines(workspace,name,startLine,endLine) {
    const item=await (await getEngine()).readSelection(workspace,name,startLine,endLine);
    if (api.readAttachmentSource) item.sourceRange={path:item.name,startColumn:0,includeBreak:true};
    return item;
  }
  const isDiff=item=>!!item.sourceDiff || (item.kind==="text" && !item.sourcePath &&
    item.name.startsWith("Diff · ") && /\n@@ -\d/.test(item.text));
  const canCheck=item=>api.readAttachmentSource && item && item.kind!=="missing" && (item.sourceRange || item.sourcePath || isDiff(item));
  const fingerprint=value=>createHash("sha256").update(value.bytes || value.text).digest("hex");
  async function compareSource(item,relocating=false) {
    // Older Git snapshots contain only a display label. Never guess the
    // original repository or read a path parsed from that label.
    if (isDiff(item) && !item.sourceDiff) return {status:"unavailable"};
    let current;
    try { current=await api.readAttachmentSource(draftWorkspace,item); }
    catch (error) { return {status:"unavailable",...(error.shortened && {shortened:error.shortened})}; }
    const revision=fingerprint(current);
    if (relocating) return {status:"changed",current,revision:fingerprint({text:JSON.stringify([item.sourceRange?.path || item.sourcePath,revision])})};
    if (revision===fingerprint(item)) return {status:"current"};
    return {status:item.keptRevision===revision ? "kept" : "changed",revision,current};
  }
  async function checkSources({draftKey:key,request,batch}) {
    if (!key || key!==draftKey || !Number.isSafeInteger(request)) return;
    const snapshot=attachments;
    // Checks run outside the foreground queue. Only the preview may send file contents.
    const checked=await Promise.all(Array.from(snapshot,async ([id,item])=>{
      if (!canCheck(item)) return;
      const {status}=await compareSource(item);
      const result={id,status,...(isDiff(item) && {diff:true})};
      if (!batch && snapshot===attachments && key===draftKey) post("attachmentChecked",{draftKey:key,request,...result});
      return result;
    }));
    if (batch && snapshot===attachments && key===draftKey)
      post("attachmentChecked",{draftKey:key,request,results:checked.filter(Boolean)});
  }
  // Every offered choice is recomputed against the scoped source at confirmation.
  // Never move two columns from one line to different destinations.
  async function relatedMoves(original,ref) {
    const range=original.sourceRange, entries=[], choices=[];
    const offer=(changes,rows,kind)=>{
      const token=fingerprint({text:JSON.stringify([ref,kind,rows,[...changes].map(([id,item])=>[id,item.text,item.keptRevision])])});
      choices.push({token,changes,rows,kind});
    };
    for (const [id,item] of attachments) {
      if (item.kind!=="selection" || item.sourceRange?.path!==range.path ||
          (item.sourceRange.repository||"")!==(range.repository||"")) continue;
      const {status,revision}=await compareSource(item);
      if (ref ? status!=="unavailable" : status!=="changed") continue;
      const sourceRange={...item.sourceRange,path:ref || range.path,revision:undefined,excerpt:undefined};
      const next={...item,sourceRange,keptRevision:undefined};
      if (ref) {
        next.name=ref;
        if (next.sourcePath) next.sourcePath=ref;
      }
      const {matches=[],context={}}=await api.readAttachmentSource(draftWorkspace,next,true).catch(()=>({}));
      entries.push({id,item,next,revision,matches:ref ? matches.filter(line=>line===item.startLine) : matches,context});
    }
    const selected=entries.find(entry=>entry.item===original);
    if (!selected) return;
    const peers=entries.filter(({item})=>item.startLine===original.startLine && item.endLine===original.endLine);
    const row=(entry,to)=>({
      from:entry.item.startLine,end:entry.item.endLine,to,preview:entry.context[to],
      start:entry.next.sourceRange.startColumn||0,stop:entry.next.sourceRange.endColumn
    });
    const moved=({item,next},line)=>({...next,startLine:line,endLine:line+item.endLine-item.startLine});
    const common=entry=>entry.matches.filter(line=>entries.every(peer=>
      peer.item.startLine!==entry.item.startLine || peer.item.endLine!==entry.item.endLine || peer.matches.includes(line)));
    const exact=new Map(),rows=[];
    for (const entry of entries) {
      const targets=common(entry);
      if (targets.length!==1) continue;
      const [to]=targets;
      exact.set(entry.id,moved(entry,to));
      rows.push({...row(entry,to),related:entry.matches.length>1});
    }
    if (exact.has(selected.id) && exact.size>1) offer(exact,rows,ref?"Relink":"Follow");
    const paired=peers.length>1 && original.startLine===original.endLine;
    if (!ref && !exact.has(selected.id) && (paired || selected.matches.length>1)) {
      const targets=new Set(peers.flatMap(entry=>entry.matches));
      for (const to of targets) {
        const parts=[], changes=new Map();
        for (const entry of peers) {
          const value=moved(entry,to);
          const preview=peers.find(peer=>peer.context[to])?.context[to];
          if (!entry.matches.includes(to)) {
            const {current}=await compareSource(value);
            if (!current) break;
            value.text=current.text;
          }
          changes.set(entry.id,value);
          parts.push({...row(entry,to),preview});
        }
        if (changes.size===peers.length) offer(changes,parts,"Update");
      }
      if (paired) offer(new Map(peers.map(({id,item,revision})=>[id,{...item,keptRevision:revision}])),[],"Keep");
    }
    return {choices,paired};
  }
  async function updateSnapshots(message,changes) {
    const group=new Map(),next=new Map();
    let replacementId;
    for (const [id,item] of attachments) {
      if (!changes.has(id)) {next.set(id,item);continue;}
      const fresh=randomUUID();
      group.set(fresh,{id,item});
      next.set(fresh,changes.get(id));
      if (id===message.id) replacementId=fresh;
    }
    if (!replacementId) return;
    sourceUpdates.set(replacementId,{group});
    try {
      await replace(next,undefined,{resolvedId:message.id,resolvedRequest:message.request,
        replacedId:message.id,replacementId,updatedSource:true});
    } catch (error) {sourceUpdates.delete(replacementId);throw error;}
  }
  async function reviewParts(message,item) {
    const {id,request}=message,source=item.excerptSource;
    const saved=item.text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) || [];
    const parts=[];
    for (const {at,start,end} of item.excerptParts) {
      const part=saved.slice(at-1,at+end-start).join("");
      const result=await compareSource({kind:"selection",name:source.path,startLine:start,endLine:end,text:part,
        sourceRange:{...source,startColumn:0,includeBreak:/[\r\n]$/.test(part)}});
      if (attachments.get(id)!==item) return;
      if (result.status==="current") continue;
      const text=result.current?.text;
      if (text && message.part===at && message.revision===result.revision) {
        saved.splice(at-1,end-start+1,text);
        const updated=saved.join("");
        if (Buffer.byteLength(updated)>textLimit) throw Error("The new combined excerpt exceeds 64 KB.");
        await updateSnapshots(message,new Map([[id,{...item,text:updated}]]));
        return;
      }
      parts.push({at,start,end,part,text,revision:result.revision});
    }
    if (parts.length) post("attachmentSource",{id,request,status:"changed",parts});
  }
  async function reviewSource(message,item) {
    if (api.readAttachmentSource && item?.excerptSource && item.excerptParts) return reviewParts(message,item);
    if (!canCheck(item)) return;
    const {id,request}=message, key=draftKey;
    const send=data=>post("attachmentSource",{id,request,...(isDiff(item) && {diff:true}),...data});
    const locate=message.type==="resolveAttachmentSource" && typeof message.locate==="string" && !isDiff(item);
    const ref=locate && message.locate.trim().replaceAll("\\","/");
    let source=item;
    if (locate) {
      // Only a missing source can be rebound. All reads use the original
      // workspace/repository checks, including range and file size limits.
      const original=await compareSource(item);
      if (key!==draftKey || attachments.get(id)!==item) return;
      if (original.status!=="unavailable" || !ref || ref.length>4096 || /[:\p{Cc}]/u.test(ref) ||
          ref.split("/").some(part=>!part || part==="." || part===".." || part.toLowerCase()===".git")) {
        send({status:"unavailable",invalidLocation:true});
        return;
      }
      source={...item,name:item.sourceRange ? ref : path.posix.basename(ref),
        sourcePath:item.sourcePath && ref,
        sourceRange:item.sourceRange && {...item.sourceRange,path:ref,excerpt:undefined}};
    }
    const result=await compareSource(source,locate);
    const {status,revision}=result;
    let {current}=result;
    if (key!==draftKey || attachments.get(id)!==item) return;
    if (!current) { send({status,invalidLocation:locate,...(result.shortened && {shortened:result.shortened})});return; }
    // Re-read on confirmation. Bind the token to the path as well as the bytes,
    // including the case where a file was simply renamed.
    const action=message.type==="resolveAttachmentSource" && (!locate || !!message.revision);
    const identity=value=>process.platform==="win32"?value.toLowerCase():value;
    const duplicate=locate && [...attachments].find(([key,other])=>{
      const relative=other.sourceRange?.path || other.sourcePath;
      return key!==id && relative && !isDiff(other) &&
        (other.sourceRange?.repository || "")===(source.sourceRange?.repository || "") &&
        identity(relative.replaceAll("\\","/"))===identity(ref);
    });
    const group=source.sourceRange && (!action || message.group || message.follow) && await relatedMoves(item,ref);
    if (key!==draftKey || attachments.get(id)!==item) return;
    if (message.group) {
      const choice=group?.choices.find(entry=>entry.token===message.group);
      if (action && choice?.changes.has(id) && revision===message.revision &&
          (!duplicate || message.keepBoth===duplicate[0])) {
        try { await updateSnapshots(message,choice.changes); }
        catch { send({status:"failed"}); }
        return;
      }
      send({status:"failed"});
      return;
    }
    let verified=true;
    if (action && message.follow!==undefined) {
      if (group?.paired || locate || !source.sourceRange || !Number.isSafeInteger(message.follow) || message.follow<1 ||
          Math.abs(message.follow-source.startLine)>25) return;
      const moved={...source,startLine:message.follow,endLine:message.follow+source.endLine-source.startLine,
        sourceRange:{...source.sourceRange,revision:undefined,excerpt:undefined}};
      verified=(await compareSource(moved)).status==="current";
      if (key!==draftKey || attachments.get(id)!==item) return;
      if (verified) {
        source=moved;
        current={text:item.text};
      }
    }
    if (action && verified && message.revision===revision && (!duplicate || message.keepBoth===duplicate[0])) {
      const resolution={resolvedId:id,resolvedRequest:request};
      try {
        if (message.keep===true) {
          await replace(new Map(attachments).set(id,{...item,keptRevision:revision}),undefined,
            {...resolution,keptRevision:revision});
        } else {
          // Snapshot IDs are immutable, including IDs held by a failed send.
          const replacementId=randomUUID(), next=new Map();
          for (const [key,value] of attachments) {
            if (key===id) {
              const replacement={...source,...current,keptRevision:undefined};
              // An updated snapshot no longer represents the original search result.
              if (source.sourceRange?.excerpt) replacement.sourceRange={...source.sourceRange,excerpt:undefined};
              next.set(replacementId,replacement);
            }
            else next.set(key,value);
          }
          const bytes=Array.from(next.values()).reduce((sum,value)=>sum+(value.bytes?.length || 0),0);
          if (bytes>8*1024*1024) throw Error("Image limit exceeded.");
          sourceUpdates.set(replacementId,{id,item});
          try { await replace(next,undefined,{...resolution,replacedId:id,replacementId,updatedSource:true}); }
          catch (error) {sourceUpdates.delete(replacementId);throw error;}
        }
      } catch { send({status:"failed"}); }
      return;
    }
    const data=current.bytes ? {image:"data:"+current.mimeType+";base64,"+Buffer.from(current.bytes).toString("base64")} : {text:current.text};
    // Only the open preview needs the bounded line diff. Background checks
    // still exchange status alone, and keep/update still verify the revision.
    if (api.compareAttachment && !current.bytes && !item.bytes)
      data.comparison=api.compareAttachment(item.text,current.text);
    if (group?.choices.length || group?.paired)
      data.group={paired:group.paired,choices:group.choices.map(({token,rows,kind})=>({token,rows,kind}))};
    send({status,revision,changedAgain:action,...(locate && {candidate:ref}),...(duplicate && {duplicate:duplicate[0]}),...data});
  }
  async function applyLines({id,draftKey:key,startLine,endLine,ranges=[[startLine,endLine]],combine=false}) {
    const item=attachments.get(id);
    if (!key || key!==draftKey || !item || item.kind==="image" || item.kind==="missing" || isDiff(item)) return;
    const first=item.startLine ?? 1;
    const lines=item.text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) || [];
    if (!Array.isArray(ranges) || !ranges.length || ranges.length>8 ||
        ranges.some((pair,i)=>!Array.isArray(pair) || pair.length!==2 || !pair.every(Number.isSafeInteger) ||
          pair[0]<first || pair[1]>=first+lines.length || pair[0]>pair[1] || (i && pair[0]<=ranges[i-1][1])))
      throw Error("Choose ordered, non-overlapping lines within this attachment.");
    if (combine!==true && ranges.length+attachments.size-1>8) throw Error("These ranges exceed the eight attachment slots.");
    if (canCheck(item) && (await compareSource(item)).status!=="current")
      throw Error("The source changed or is unavailable. Review the attachment before shortening it.");
    const engine=await getEngine();
    if (key!==draftKey || attachments.get(id)!==item) return;
    // Slice only the immutable snapshot. Persist the entire group and its undo atomically.
    // Excerpt coordinates include the generated headings and blank separators.
    // Intersect with real source intervals before making any new snapshots.
    const spans=item.excerptParts ? ranges.flatMap(([low,high])=>item.excerptParts.flatMap(({at,start,end})=>{
      const a=Math.max(low,at), b=Math.min(high,at+end-start);
      return a>b ? [] : [{a,b,startLine:start+a-at,endLine:start+b-at}];
    })) : ranges.map(([a,b])=>({a,b,startLine:a,endLine:b}));
    if (!spans.length || spans.length>8) throw Error("Select between one and eight source ranges, excluding headings.");
    const name=item.excerptParts ? item.name.slice(0,-" · excerpts".length) : item.name;
    const fragments=spans.map(({a,b,startLine,endLine})=>{
      const text=lines.slice(a-first,b-first+1).join("");
      const replacement=engine.selection(name,startLine,endLine,text);
      const range=item.sourceRange || item.excerptSource;
      if (item.sourcePath) replacement.sourcePath=item.sourcePath;
      if (range || item.sourcePath) replacement.sourceRange={
        path:range?.path || item.sourcePath,repository:range?.repository,
        startColumn:startLine===first ? range?.startColumn ?? 0 : 0,
        endColumn:endLine===item.endLine ? range?.endColumn : undefined,includeBreak:/[\r\n]$/.test(text)
      };
      return replacement;
    });
    if (fragments.length===1 && fragments[0].text===item.text) return;
    if ((combine===true || spans.length>ranges.length) && fragments.length>1) {
      const excerptParts=[];
      let text="";
      for (const {startLine:start,endLine:end,text:part} of fragments) {
        if (text) text+="\n";
        text+="Lines "+start+"–"+end+"\n";
        excerptParts.push({at:1+text.match(/\r\n?|\n/g).length,start,end});
        text+=part;
      }
      if (Buffer.byteLength(text)>textLimit) throw Error("Shorten the combined excerpt to 64 KB.");
      // Keep navigation metadata separate from single-range source checks.
      // Combined snapshots cannot be replaced by a single file read.
      const source=item.excerptSource || item.sourceRange || (item.sourcePath && {path:item.sourcePath});
      const excerptSource=source && {path:source.path,repository:source.repository};
      fragments.splice(0,fragments.length,{kind:"text",name:name+" · excerpts",text,excerptParts,excerptSource});
    }
    const next=new Map(), replacementIds=[];
    for (const [key,value] of attachments) {
      if (key===id) for (const fragment of fragments) replacementIds.push(append(next,fragment));
      else next.set(key,value);
    }
    const label=attachmentNames(attachments)[Array.from(attachments.keys()).indexOf(id)];
    const parent=priorTrim(item);
    const previous={id,item,keys:replacementIds,spans:spans.map(({startLine,endLine})=>[startLine,endLine]),
      root:parent?.keys.length===1 ? parent.root : {id,item}};
    for (const fragment of fragments) trims.set(fragment,previous);
    const replacementId=replacementIds[0];
    await replace(next,{id,label,previous:attachments,replacementId,replacementIds},{replacedId:id,replacementId,updatedSource:true});
  }
  function append(next,item) {
    if (next.size>=8) throw Error("Remove an attachment before adding another (maximum eight).");
    if (item.kind==="image") {
      let total=item.bytes.length;
      for (const other of next.values()) if (other.kind==="image") total+=other.bytes.length;
      if (total>8*1024*1024) throw Error("The attached images exceed 8 MiB.");
    }
    const id=randomUUID();
    next.set(id,item);
    return id;
  }
  async function addAll(items,replacing) {
    const next=new Map(attachments);
    if (replacing) next.delete(replacing);
    let change;
    for (const item of items) {
      const id=append(next,item);
      if (replacing) {
        const reference=item.kind==="selection" ? item.name+"#L"+item.startLine : item.sourcePath;
        change={replacedId:replacing,replacementId:id,reference:reference && "@"+reference};
      }
    }
    await replace(next,undefined,change);
  }
  async function replaceExcerpts(items,replacing) {
    if (!replacing) return addAll(items);
    if (Array.isArray(replacing.extend) && replacing.extend.length && items.length===1) {
      const ids=new Set(replacing.extend), next=new Map(), incoming=items[0], candidate=incoming.sourceRange;
      let replacementId;
      for (const [id,item] of attachments) {
        if (!ids.has(id)) { next.set(id,item);continue; }
        const original=item.sourceRange;
        const revision=replacing.mergeColumns ? candidate?.revision : candidate?.excerpt?.revision;
        const containsColumns=replacing.mergeColumns ?
          incoming.startLine===incoming.endLine && !original?.includeBreak &&
            (candidate?.startColumn||0)<=(original?.startColumn||0) &&
            (candidate?.endColumn??Infinity)>=(original?.endColumn??Infinity) :
          !candidate?.startColumn && candidate?.endColumn===undefined &&
            (replacing.expandPartial || !original?.startColumn && original?.endColumn===undefined);
        if (!revision || !containsColumns || original?.path!==candidate.path ||
            (original.repository || "")!==(candidate.repository || "") ||
            revision!==(original.excerpt?.revision || original.revision) ||
            item.startLine<incoming.startLine || item.endLine>incoming.endLine)
          throw Error("The selected excerpts changed. Review them again.");
        if (!replacementId) replacementId=append(next,incoming);
        ids.delete(id);
      }
      if (ids.size) throw Error("An excerpt left this draft. Review the selection again.");
      return replace(next,{id:replacing.extend[0],previous:attachments,replacementIds:[replacementId],
        batch:true,label:"extended selection"});
    }
    // Compare the entire original batch before touching the draft. Replacing
    // it in place preserves unrelated files added before or after the search.
    const ids=[];
    for (const [id,item] of attachments) {
      if (item.kind==="selection" && item.sourceRange?.excerpt?.batch===replacing.batch) ids.push(id);
    }
    if (!replacing.batch || !ids.length || !Array.isArray(replacing.ids) || ids.length!==replacing.ids.length ||
        ids.some((id,i)=>id!==replacing.ids[i])) throw Error("These excerpts changed. Reopen the selection in your draft.");
    if (attachments.size-ids.length+items.length>8) throw Error("Remove an attachment before adding another (maximum eight).");
    const next=new Map();
    for (const [id,item] of attachments) {
      if (id===ids[0]) for (const excerpt of items) append(next,excerpt);
      if (!ids.includes(id)) next.set(id,item);
    }
    const combined=replacing.consolidate && items.length===1 && ids.length>1;
    await replace(next,combined ? {id:ids[0],previous:attachments,replacementIds:[...next.keys()].filter(id=>!attachments.has(id)),
      batch:true,label:"one range in place of "+ids.length+" excerpts"} : undefined);
  }
  async function chooseFiles(files,imagesOnly,prior) {
    const key=draftKey, snapshot=attachments;
    const versions=await Promise.all(files.map(fileVersion));
    if (draftKey!==key || snapshot!==attachments) return;
    const token=randomUUID();
    // Derive only the shortest distinct suffix, including for files chosen outside the project.
    // These display paths never become attachment source paths or provider input.
    const names=prior?.names ?? attachmentNames(files.map(file=>({
      name:path.basename(file),sourcePath:file.split(path.sep).join("/")
    })));
    const warnings=versions.map((v,i)=>!v ? "Unavailable. Choose the file again." :
      prior && prior.versions[i]!==v ? "Changed on disk. Choose the file again to confirm its new contents." : "");
    pendingBatch={files,imagesOnly,token,draftKey,attachments,names,versions,warnings};
    // Estimate text volume from existing metadata. Do not read unselected files.
    const incomingTokens=versions.map((v,i)=>!v || imagesOnly || /\.(png|jpe?g|gif|webp|bmp)$/i.test(files[i]) ?
      null : Math.ceil(Number(v.split(":")[2])/4));
    const existingTokens=Array.from(attachments.values(),item=>typeof item.text==="string" ?
      Math.ceil(Buffer.byteLength(item.text)/4) : null);
    post("chooseBatch",{token,files:names,warnings,items:references(),room:8-attachments.size,incomingTokens,existingTokens});
  }
  async function addFiles(files,imagesOnly=false,choice) {
    if (!files.length) return;
    if (!choice && api.chooseBatchOverflow && files.length>8-attachments.size)
      return chooseFiles(files,imagesOnly);
    const next=new Map(attachments), skipped=[], previews=[], repeats=[], retry=[...(choice?.omitted || [])];
    const replacements=choice?.replacements || [], swaps=[];
    const replacing=replacements[0];
    for (const id of replacements) next.delete(id);
    let firstAdded;
    for (const [index,file] of files.entries()) {
      const entry=choice?.selected[index];
      try {
        if (entry && await fileVersion(file)!==entry.version)
          throw Error("File changed. Choose it again to review the new contents.");
        if (next.size>=8) throw Error("The draft already has eight attachments.");
        const image=imagesOnly || /\.(png|jpe?g|webp)$/i.test(file);
        const item=image ? await api.readAttachmentImage(file) : await textFile(file);
        if (entry && await fileVersion(file)!==entry.version)
          throw Error("File changed while attaching. Choose it again.");
        withSource(item,file,draftWorkspace);
        pickedPaths.set(item,file);
        if (!choice && api.chooseBatchOverflow) {
          const duplicate=[...next].find(([,other])=>
            (item.sourcePath ? other.sourcePath===item.sourcePath : pickedPaths.get(other)===file) &&
            (image ? other.kind==="image" && !other.caption && Buffer.from(other.bytes).equals(item.bytes) :
              (!other.kind || other.kind==="text") && other.text===item.text));
          if (duplicate) {repeats.push(duplicate[0]);continue;}
        }
        const id=append(next,item);
        firstAdded ??= id;
        const attached=next.get(id);
        if (index<replacements.length) swaps.push({replacedId:replacements[index],replacementId:id,
          reference:"@"+(attached.sourcePath || attached.name),swap:true});
      } catch (error) {
        // Never substitute another selected file for a failed replacement.
        if (index<replacements.length) throw Error("Could not replace with "+entry.name+". "+error.message);
        if (entry) retry.push(entry);
        skipped.push((entry?.name || path.basename(file))+" — "+error.message);
        if (error instanceof OversizedAttachment && draftWorkspace && api.skippedFilePreview) {
          const preview=await api.skippedFilePreview(draftWorkspace,file).catch(()=>undefined);
          if (preview) previews.push(preview);
        }
      }
    }
    const count=next.size-attachments.size+replacements.length;
    if (choice) {
      const omitted=[...choice.omitted.map(item=>item.name),...skipped];
      if (count) {
        const change=swaps.length>1 ? {swaps} : swaps[0];
        await replace(next,{id:replacing || firstAdded,label:count+(count===1 ? " file" : " files"),batch:true,previous:attachments,
          ...(replacing && {swap:true,replacementId:firstAdded,swaps})},change);
      }
      skippedBatch=retry.length ? {token:randomUUID(),draftKey,imagesOnly,
        files:retry.map(item=>item.file),names:retry.map(item=>item.name),versions:retry.map(item=>item.version)} : undefined;
      post("batchAttached",{summary:count+" attached · "+omitted.length+" skipped",skippedCount:omitted.length,
        omitted,previews,retryToken:skippedBatch?.token});
      return;
    }
    if (count) await replace(next);
    if (repeats.length) post("reusedAttachments",{draftKey,ids:repeats});
    if (repeats.length && !count && !skipped.length) return;
    const status=count+" "+(count===1?"file":"files")+" attached.";
    post("batchAttached",{summary:status+(skipped.length ? " Skipped: "+skipped.join("; ") : ""),skippedCount:skipped.length,previews});
  }
  async function addAnnotation(item,replacing) {
    if (replacing && attachments.get(replacing)?.kind!=="image")
      throw Error("The original annotation is no longer in this draft.");
    const next=new Map(attachments);
    if (replacing) next.delete(replacing);
    const id=append(next,item);
    if (replacing) {
      const updated=new Map([...attachments].map(pair=>pair[0]===replacing ? [id,item] : pair));
      await replace(updated,undefined,{replacedId:replacing,replacementId:id});
    } else await replace(next);
    return id;
  }
  function add(item,unique=false) {
    if (unique && [...attachments.values()].some(other=>other.kind===item.kind && other.name===item.name && other.text===item.text)) return;
    if (item) return addAll([item]);
  }
  async function reset() {
    pendingBatch=skippedBatch=undefined;
    source=result=undefined;
    if (attachments.size) await replace(new Map());
    else {removedAttachment=undefined; report();}
    restoredTabs.delete(draftKey);
  }
  return {
    add,addAnnotation,addAll,replaceExcerpts,addFiles,findMentions,clearMentions,
    draftSnapshots(key) {
      return key===draftKey ? attachments : parkedAttachments.get(key);
    },
    discardParked(key) {parkedAttachments.delete(key);restoredTabs.delete(key);},
    async saveTab(source,composer,target=source,publish,{parkedWorkspace,keepSource,withoutFiles,snapshots}={}) {
      // Only a draft resolved against the desktop catalogue may address a parked chat.
      if (!savedTabs || (source!==draftKey && !parkedWorkspace))
        throw Error("The conversation changed. Keep editing and try again.");
      const workspace=parkedWorkspace || draftWorkspace;
      const items=snapshots ?? (withoutFiles ? new Map() : source===draftKey ? attachments : parkedAttachments.get(source) || new Map());
      const id=randomUUID();
      await savedTabs.updateTab(target,workspace,restoredTabs.get(target),items,{...composer,id});
      if (publish) {
        // Make the conversation visible only after its complete draft is durable.
        try { await publish(); }
        catch (error) {
          await savedTabs.updateTab(target,workspace,id,new Map());
          throw error;
        }
      }
      if (source===target) restoredTabs.set(target,id);
      else if (!keepSource) parkedAttachments.delete(source);
      return {draftKey:target,revision:id,hasText:!!(composer.text.trim() || composer.pending),hasAttachments:!!items.size};
    },
    async finishRestore(key,id) {
      if (store && key===draftKey && id && id===restoredTabs.get(key)) {
        await store.updateTab(key,draftWorkspace,id,attachments);
        restoredTabs.delete(key);
      }
    },
    async discardSavedTab() {
      if (!savedTabs || !restoredTabs.has(draftKey)) return;
      await savedTabs.updateTab(draftKey,draftWorkspace,restoredTabs.get(draftKey),new Map());
      restoredTabs.delete(draftKey);
      return {draftKey,hasText:false,hasAttachments:false};
    },
    reset,
    async attachmentDrafts(sessions,markText) {
      if (!api.imageDrafts || !draftKey) return;
      const prefix = draftKey.slice(0,draftKey.indexOf(".")+1);
      const ids = sessions.map(s=>s.sessionId);
      if (store) return store.withAttachments(prefix,ids,draftWorkspace,markText);
      const tabDrafts=savedTabs ? await savedTabs.withAttachments(prefix,ids,draftWorkspace,markText,true) : [];
      return ids.filter(id=>(prefix+id === draftKey ? attachments : parkedAttachments.get(prefix+id))?.size || tabDrafts.includes(id));
    },
    invalidateSelection() {source=result=undefined;clearMentions();},
    async selectDraft(key,adoptFrom,firstWorkspace,workspace) {
      pendingBatch=skippedBatch=undefined;
      if (key===draftKey) {draftWorkspace=workspace;return;}
      let composer;
      clearMentions();
      if (removedAttachment?.choiceIds && draftKey && draftKey!==adoptFrom) {
        const {choiceIds,previous}=removedAttachment;
        const removed=new Map(choiceIds.map(id=>[id,previous.get(id)]));
        choiceReceipts.set(draftKey,{workspace:draftWorkspace,removed,order:[...previous.keys()],ids:[...attachments.keys()]});
        if (choiceReceipts.size>8) choiceReceipts.delete(choiceReceipts.keys().next().value);
      }
      removedAttachment=undefined;
      sourceUpdates.clear();
      setupAttachments=firstWorkspace && attachments.size ? {from:draftKey,fromWorkspace:draftWorkspace,to:key} : undefined;
      if (draftKey && draftKey===adoptFrom) {
        if (store && attachments.size) await store.move(draftKey,draftWorkspace,key,workspace);
      } else {
        if (!store && draftKey && (attachments.size || restoredTabs.has(draftKey))) parkedAttachments.set(draftKey,attachments);
        if (store) {
          try { attachments=await store.load(key,workspace,value=>{composer=value;}); }
          catch {
            attachments=new Map([[randomUUID(),{kind:"missing",originalKind:"text",name:"Unreadable draft attachment list"}]]);
          }
        } else if (parkedAttachments.has(key) || !savedTabs || key.endsWith(".new")) {
          attachments=parkedAttachments.get(key) || new Map();
        } else {
          const saved=await savedTabs.load(key,workspace,value=>{composer=value;});
          attachments=composer ? saved : new Map();
        }
        parkedAttachments.delete(key);
      }
      const receipt=choiceReceipts.get(key);
      choiceReceipts.delete(key);
      if (receipt && receipt.workspace===workspace && receipt.ids.length===attachments.size &&
          receipt.ids.every(id=>attachments.has(id) && attachments.get(id).kind!=="missing")) {
        const choiceIds=[...receipt.removed.keys()];
        const previous=new Map(receipt.order.map(id=>[id,receipt.removed.get(id) || attachments.get(id)]));
        removedAttachment={id:choiceIds[0],label:"Attachment choices",choiceIds,previous};
      }
      draftKey=key;
      draftWorkspace=workspace;
      source=result=undefined;
      if (composer) restoredTabs.set(key,composer.id);
      return composer;
    },
    report,checkSources,
    async reconnectExcerpts({from,to,directory,before,after}) {
      const next=new Map(attachments);
      let changedId,first;
      for (const [id,item] of attachments) {
        const range=item.sourceRange;
        if (!range || range.repository || !(range.path===from || directory && range.path.startsWith(from+"/"))) continue;
        const path=to+range.path.slice(from.length);
        const revision=value=>before && before===value ? after : value;
        const moved={...item,name:item.name.endsWith(range.path) ? item.name.slice(0,-range.path.length)+path : path,
          sourceRange:{...range,path,revision:revision(range.revision),
            excerpt:range.excerpt && {...range.excerpt,revision:revision(range.excerpt.revision)}}};
        const {status}=await compareSource(moved);
        if (status!=="current") changedId ||= id;
        first ||= id;
        next.set(id,moved);
      }
      if (!first) throw Error("These excerpts are no longer in this draft.");
      await replace(next);
      return {id:changedId || first,changed:!!changedId};
    },
    references,
    receiptHeadings(refs) {
      const subset=selected(refs), names=attachmentNames(subset);
      return Array.from(subset.values(),(item,i)=>{
        if (names[i]===item.name) return null;
        if (item.kind==="image") return "Image: "+names[i]+" ("+item.width+"×"+item.height+")";
        if (item.kind==="selection") return "Selected code: "+names[i]+":"+item.startLine+"-"+item.endLine;
        return "Attachment: "+names[i];
      });
    },
    hasImage:refs=>Array.from(selected(refs).values()).some(item=>item.kind==="image"),
    values(refs) {
      const items=Array.from(selected(refs).values());
      if (items.some(item=>item.kind==="missing")) throw Error("Reattach or remove the missing attachments before sending.");
      return items;
    },
    async sent() {
      if (savedTabs) await this.discardSavedTab();
      await reset();
    },
    async sentRetry(refs,keepIds=[]) {
      const consumed=new Set(refs.map(ref=>ref.id).filter(id=>!keepIds.includes(id)));
      if (!consumed.size) return;
      const remaining=items=>new Map([...items].filter(([id])=>!consumed.has(id)));
      // Undoing a different chip removal must not bring a consumed snapshot back.
      const undo=removedAttachment && !consumed.has(removedAttachment.replacementId) &&
        !removedAttachment.replacementIds?.some(id=>consumed.has(id))
        ? {...removedAttachment,earlier:undefined,previous:remaining(removedAttachment.previous)} : undefined;
      await replace(remaining(attachments),undo);
    },
    async handle(message,workspace) {
      switch (message.type) {
        case "previewMention":
        case "attachMention": {
          const found=mentionResults;
          if (!found || found.workspace!==workspace || found.draftKey!==draftKey || found.token!==message.token ||
              !Number.isSafeInteger(message.index) || !found.items[message.index])
            throw Error("Search again before attaching this mention.");
          const item=found.items[message.index];
          if (message.type==="previewMention") {
            if (api.editorContext) break;
            let preview;
            try {
              const snapshot=await api.workspaceMentions.snapshotMention(workspace,item);
              preview=snapshot.text.slice(0,2000)+(snapshot.text.length>2000 ? "…" : "");
            } catch (error) { preview=error.message; }
            if (found===mentionResults) post("mentionPreview",{preview,index:message.index,token:found.token,draftKey});
            break;
          }
          clearMentions();
          const previous=attachments, next=new Map(attachments);
          const snapshot=await api.workspaceMentions.snapshotMention(workspace,item,api.editorContext);
          if (api.readAttachmentSource) {
            if (snapshot.kind==="selection") snapshot.sourceRange={path:item.path,startColumn:0,includeBreak:true,
              ...(item.revision && {revision:item.revision})};
            else snapshot.sourcePath=item.path;
          }
          if (draftKey!==found.draftKey || previous!==attachments) throw Error("The draft changed. Search again.");
          const original=next.get(message.reconnect);
          if (original && !item.line && original.sourcePath===item.path && (original.kind || "text")===(snapshot.kind || "text") &&
              typeof snapshot.text==="string" && original.text===snapshot.text) {
            post("mentionAttached",{id:message.reconnect,token:found.token,draftKey});
            break;
          }
          const identical=item.revision && [...next.entries()].find(([,existing])=>
            existing.sourceRange?.revision===item.revision && existing.sourceRange.path===item.path &&
            existing.startLine===item.line && existing.endLine===item.endLine && existing.text===snapshot.text);
          if (identical && !item.combine) {
            post("mentionAttached",{id:identical[0],token:found.token,draftKey});
            break;
          }
          if (item.combine && !next.delete(item.combine)) throw Error("That excerpt changed. Search again.");
          const id=append(next,snapshot);
          await replace(next,undefined,item.combine ? {replacedId:item.combine,replacementId:id,updatedSource:true} : undefined);
          post("mentionAttached",{id,token:found.token,draftKey});
          break;
        }
        case "adoptSetupAttachments":
          if (setupAttachments && setupAttachments.to===message.draftKey && draftKey===message.draftKey && !attachments.size) {
            if (store) {
              await store.move(setupAttachments.from,setupAttachments.fromWorkspace,draftKey,draftWorkspace);
              attachments=await store.load(draftKey,draftWorkspace);
            } else attachments=parkedAttachments.get(setupAttachments.from);
            parkedAttachments.delete(setupAttachments.from);
            setupAttachments=undefined;
            report();
          }
          break;
        case "replaceDraftFile": {
          const {id,draftKey:key}=message, previous=attachments;
          if (!api.chooseAttachment || !api.confirmAction || !key || key!==draftKey || !previous.has(id)) break;
          const file=await api.chooseAttachment();
          if (!file || draftKey!==key || previous!==attachments) break;
          const label=references().find(ref=>ref.id===id).label;
          if (!await api.confirmAction("Replace "+label+" in this draft?",file)) break;
          const item=/\.(png|jpe?g|webp)$/i.test(file) ? await api.readAttachmentImage(file) : await textFile(file);
          if (draftKey!==key || previous!==attachments) break;
          const checked=new Map(previous);
          checked.delete(id);
          const replacementId=append(checked,withSource(item,file,draftWorkspace));
          // Keep the order of every chip, including any independently attached duplicates.
          const next=new Map([...previous].map(pair=>pair[0]===id ? [replacementId,item] : pair));
          await replace(next,{id,label,previous,replacementId,swap:true},
            {replacedId:id,replacementId,reference:"@"+(item.sourcePath || item.name),swap:true});
          break;
        }
        case "reviewSkippedBatch": {
          const batch=skippedBatch;
          if (!batch || message.token!==batch.token || batch.draftKey!==draftKey) break;
          await chooseFiles(batch.files,batch.imagesOnly,batch);
          break;
        }
        case "copyAttachment": {
          if (message.draftKey!==draftKey || !attachments.has(message.id)) break;
          const next=new Map(attachments);
          const original=attachments.get(message.id), copy={...original};
          if (pickedPaths.has(original)) pickedPaths.set(copy,pickedPaths.get(original));
          append(next,copy);
          await replace(next);
          break;
        }
        case "compareSnapshots": {
          if (message.draftKey!==draftKey) break;
          const first=attachments.get(message.first), second=attachments.get(message.second);
          if (typeof first?.text==="string" && typeof second?.text==="string" && first.kind!=="missing" && second.kind!=="missing")
            post("snapshotComparison",{first:message.first,second:message.second,draftKey,left:first.text,right:second.text,
              starts:[first,second].map(file=>file.startLine || 1)});
          break;
        }
        case "estimateBatch": {
          const batch=pendingBatch;
          if (!batch || message.token!==batch.token || batch.attachments!==attachments ||
              !Array.isArray(message.indices) || message.indices.length>8 || !Array.isArray(message.kept)) break;
          // Read only explicitly checked files. Use the same serialized headings,
          // escapes and image costs as the composer, rounding the total once.
          const {turnAttachments}=await getEngine();
          const cost=item=>{
            try {
              const {sections,images}=turnAttachments([item],{estimateOnly:true});
              return (Buffer.byteLength(JSON.stringify(sections[0]))-2)/4+(images[0]?.tokens || 0);
            } catch {return null;}
          };
          const before=Array.from(attachments.values(),cost);
          const after=before.filter((_,i)=>message.kept.includes(i));
          for (const i of message.indices) {
            if (pendingBatch!==batch) break;
            const file=batch.files[i];
            if (!Number.isSafeInteger(i) || !file || batch.warnings[i] || batch.imagesOnly ||
                /\.(png|jpe?g|webp)$/i.test(file)) {after.push(null);continue;}
            if (!batch.estimates) batch.estimates=new Map();
            if (!batch.estimates.has(i)) batch.estimates.set(i,await textFile(file).then(cost,()=>null));
            after.push(batch.estimates.get(i));
          }
          if (pendingBatch===batch && batch.attachments===attachments)
            post("batchCost",{token:batch.token,request:message.request,before,after});
          break;
        }
        case "acceptBatch": {
          const batch=pendingBatch;
          if (!batch || message.token!==batch.token) break;
          pendingBatch=undefined;
          const {indices,replacing,replacements=replacing ? [replacing] : []}=message;
          if (!indices) break;
          if (batch.attachments!==attachments || batch.draftKey!==draftKey)
            throw Error("The draft changed. Choose files again.");
          if (!Array.isArray(indices) || !indices.length || !Array.isArray(replacements) || replacements.length>indices.length ||
              indices.length>8-attachments.size+replacements.length || new Set(replacements).size!==replacements.length ||
              replacements.some(id=>!attachments.has(id)) || new Set(indices).size!==indices.length ||
              indices.some(i=>!Number.isInteger(i) || i<0 || i>=batch.files.length)) throw Error("Choose files that fit.");
          if (indices.some(i=>batch.warnings[i])) throw Error("Choose the unavailable or changed files again.");
          const entries=batch.files.map((file,i)=>({file,name:batch.names[i],version:batch.versions[i]}));
          const omitted=entries.filter((_,i)=>!indices.includes(i));
          await addFiles(indices.map(i=>batch.files[i]),batch.imagesOnly,{replacements,omitted,selected:indices.map(i=>entries[i])});
          break;
        }
        case "attach": {
          if (api.chooseAttachmentFiles) { await addFiles(await api.chooseAttachmentFiles(false)); break; }
          const file=await api.chooseAttachment();
          if (file) await add(withSource(await textFile(file),file,workspace));
          break;
        }
        case "attachImage": {
          if (api.chooseAttachmentFiles) { await addFiles(await api.chooseAttachmentFiles(true),true); break; }
          const file=await api.chooseImage();
          if (file) await add(withSource(await (await getEngine()).readImage(file),file,workspace));
          break;
        }
        case "attachSelection": {
          if (!workspace) throw Error("Choose a workspace before attaching code.");
          if (api.editorContext) await add(await api.editorContext.selection(workspace));
          else if (api.chooseSelectionPreview) {
            const preview=await api.chooseSelectionPreview(workspace);
            if (preview) post("openSelectionPreview",preview);
          } else {
            const file=await api.chooseSelectionFile();
            if (!file) break;
            const name=path.relative(workspace,file);
            if (!name || path.isAbsolute(name) || name===".." || name.startsWith(".."+path.sep))
              throw Error("Choose a source file inside this workspace.");
            source={name:name.split(path.sep).join("/"),workspace,token:randomUUID()};
            post("chooseLines",{name:source.name,token:source.token});
          }
          break;
        }
        case "addLines": {
          if (!source || message.token!==source.token || source.workspace!==workspace) throw Error("Choose the source file again.");
          const item=await readFullLines(workspace,source.name,message.startLine,message.endLine);
          await add(item);source=undefined;post("linesAdded");
          break;
        }
        case "keepAnnotationText": {
          if (Array.isArray(message.ids)) {
            const ids=new Set(message.ids);
            if (!ids.size || message.draftKey!==draftKey || [...ids].some(id=>{
              const item=attachments.get(id);
              return item?.kind!=="image" || !/^Viewport [^\n]+\nRegion [^\n]+\n/.test(item.caption||"");
            })) throw Error("The annotations changed. Reopen the selection.");
            const next=new Map(),swaps=[];
            for (const [id,item] of attachments) {
              if (!ids.has(id)) {next.set(id,item);continue;}
              const edit=Array.isArray(message.edits) && message.edits.find(entry=>entry?.id===id);
              const text=edit ? edit.comment : item.caption.replace(/^Viewport [^\n]+\nRegion [^\n]+\n/,"");
              if (edit && (typeof text!=="string" || !text.trim() || text.length>1000)) throw Error("Check the paused comment.");
              const custom=edit && typeof edit.name==="string" && edit.name.trim().slice(0,60).replace(/[<>:"|/\\*\p{Cc}]/gu," ");
              const replacementId=append(next,{kind:"text",name:custom || item.captureLabel?.replace(/\.png$/i,"") || "Preview comment",text});
              swaps.push({replacedId:id,replacementId,swap:true});
            }
            await replace(next,{id:swaps[0].replacedId,swap:true,replacementId:swaps[0].replacementId,
              label:ids.size+(ids.size===1?" screenshot":" screenshots")+" with comments",previous:attachments,swaps},
              swaps.length===1 ? swaps[0] : {swaps});
            break;
          }
          const image=attachments.get(message.id);
          if (message.draftKey!==draftKey || image?.kind!=="image" || !image.caption)
            throw Error("The annotation changed. Reopen its preview.");
          const text=image.caption.replace(/^Viewport [^\n]+\nRegion [^\n]+\n/,"");
          await addAnnotation({kind:"text",name:image.captureLabel?.replace(/\.png$/i,"") || "Preview comment",text},message.id);
          break;
        }
        case "removeAttachment": {
          if (api.imageDrafts && Array.isArray(message.choiceIds)) {
            const ids=[...new Set(message.choiceIds)];
            if (!ids.length || message.draftKey!==draftKey || ids.some(id=>!attachments.has(id) ||
                !["selection","text"].includes(attachments.get(id).kind || "text")))
              throw Error("The attachments changed. Review the choices again.");
            const next=new Map(attachments);
            for (const id of ids) next.delete(id);
            await replace(next,{id:ids[0],choiceIds:ids,label:"Attachment choices",previous:attachments},
              {removedChoices:ids});
          } else if (attachments.has(message.id)) {
            const next=new Map(attachments);
            next.delete(message.id);
            const index=Array.from(attachments.keys()).indexOf(message.id);
            await replace(next,api.imageDrafts ? {id:message.id,single:true,
              label:attachmentNames(attachments)[index],previous:attachments} : undefined,
              {removedId:message.id});
          }
          break;
        }
        case "applyAttachmentLines": {
          try { await applyLines(message); }
          catch (error) { post("attachmentRangeError",{id:message.id,message:error.message}); }
          break;
        }
        case "undoAttachmentTrim":
          await undoTrim(message);
          break;
        case "undoAttachmentRemoval": {
          if (removedAttachment && message.draftKey===draftKey && message.id===removedAttachment.id) {
            if (removedAttachment.choiceIds) {
              const {choiceIds,previous}=removedAttachment;
              if (message.one && !choiceIds.includes(message.one)) throw Error("Review the current attachment choices.");
              const remaining=message.one ? choiceIds.filter(id=>id!==message.one) : [];
              const next=new Map(previous);
              for (const id of remaining) next.delete(id);
              if (next.size>8) throw Error("Remove an attachment before restoring these choices (maximum eight).");
              await replace(next,remaining.length ? {...removedAttachment,id:remaining[0],choiceIds:remaining} : undefined,
                {restoredChoices:message.one ? [message.one] : choiceIds});
              break;
            }
            const replacedId=removedAttachment.replacementId;
            const swaps=removedAttachment.swaps?.map(pair=>({undoSwap:true,replacedId:pair.replacementId,replacementId:pair.replacedId}));
            await replace(removedAttachment.previous,removedAttachment.earlier,swaps?.length>1 ? {swaps} : replacedId ?
              {replacedId,replacementId:message.id,...(removedAttachment.swap ? {undoSwap:true} : {updatedSource:true})} : {restoredId:message.id});
          }
          break;
        }
        case "reattach": {
          const item=attachments.get(message.id);
          if (item?.kind!=="missing") break;
          let replacement;
          if (item.originalKind==="selection") {
            const file=await api.chooseSelectionFile();
            if (file) replacement=await readFullLines(workspace,path.relative(workspace,file),item.startLine,item.endLine);
          } else if (item.originalKind==="image") {
            const file=await api.chooseImage();
            if (file) replacement=withSource(await (await getEngine()).readImage(file),file,workspace);
          } else {
            const file=await api.chooseAttachment();
            if (file) replacement=withSource(await textFile(file),file,workspace);
          }
          if (replacement) await addAll([replacement],message.id);
          break;
        }
        case "undoSourceUpdate":
        case "dismissSourceUpdate": {
          const prior=sourceUpdates.get(message.id);
          if (!prior || message.draftKey!==draftKey || !attachments.has(message.id)) break;
          if (message.type==="dismissSourceUpdate") {
            sourceUpdates.delete(message.id);
            report();
            break;
          }
          // Keep unrelated edits, including another file's resolution.
          if (prior.group && [...prior.group.keys()].some(id=>!attachments.has(id))) {
            sourceUpdates.delete(message.id);
            report();
            break;
          }
          const next=new Map(Array.from(attachments,([id,item])=>{
            const original=prior.group?.get(id) || (!prior.group && id===message.id && prior);
            return original ? [original.id,original.item] : [id,item];
          }));
          if (Array.from(next.values()).reduce((sum,item)=>sum+(item.bytes?.length || 0),0)>8*1024*1024)
            throw Error("Remove another image before restoring this attachment.");
          await replace(next,undefined,{replacedId:message.id,replacementId:prior.group?.get(message.id)?.id || prior.id,updatedSource:true,returnToSource:true});
          break;
        }
        case "resolveAttachmentSource":
          await reviewSource(message,attachments.get(message.id));
          break;
        case "searchAttachments": {
          if (message.draftKey!==draftKey || typeof message.query!=="string" || !message.query || message.query.length>512) break;
          // Scan only the snapshots already attached to this composer. Do not
          // open disk files or send bodies from unselected files to the UI.
          const literal=message.query.replace(/[.*+?^\$\{\}()|[\]\\]/g,"\\$&");
          const source=message.word ? "(?<![\\p{L}\\p{M}\\p{N}_])"+literal+"(?![\\p{L}\\p{M}\\p{N}_])" : literal;
          const pattern=new RegExp(source,message.matchCase ? "gu" : "giu");
          const names=attachmentNames(attachments);
          const results=Array.from(attachments,([id,item],i)=>{
            const name=item.sourceRange?.path || item.sourcePath || names[i];
            if (item.kind==="image" || item.kind==="missing") return {id,name,count:null};
            let count=0;
            for (const _ of item.text.matchAll(pattern)) count++;
            return {id,name,count};
          });
          post("attachmentCounts",{request:message.request,results});
          break;
        }
        case "attachmentThumbnail":
        case "attachmentPreview": {
          if (message.removedChoice && message.type==="attachmentPreview") {
            if (!draftKey || message.draftKey!==draftKey || !removedAttachment?.choiceIds?.includes(message.id)) break;
            const retained=removedAttachment.previous.get(message.id);
            post("attachmentPreview",{id:message.id,text:retained?.text ?? retained?.caption ?? "Snapshot unavailable."});
            break;
          }
          const item=attachments.get(message.id);
          if (message.type==="attachmentThumbnail" && item?.kind!=="image") break;
          if (!item) throw Error("Choose an attachment to review.");
          const name=attachmentNames(attachments,true)[Array.from(attachments.keys()).indexOf(message.id)];
          if (item.kind==="image") {
            if (!["image/png","image/jpeg","image/webp"].includes(item.mimeType)) throw Error("Unsupported image format.");
            post(message.type,{id:message.id,name,image:"data:"+item.mimeType+";base64,"+Buffer.from(item.bytes).toString("base64"),width:item.width,height:item.height,caption:item.caption});
          } else {
            const extension=path.extname(item.name).toLowerCase();
            const markdown=item.kind!=="missing" && [".md",".markdown",".mdown",".mkd"].includes(extension);
            const prose=item.kind==="missing" || [".txt",".text"].includes(extension) || /^readme$/i.test(item.name);
            const source=item.sourceRange || item.excerptSource;
            const sourceLocation=api.readAttachmentSource && !isDiff(item) && item.kind!=="missing"
              ? {path:source?.path ?? item.sourcePath,repository:source?.repository,
                  startLine:item.startLine ?? 1,endLine:item.endLine,excerptParts:item.excerptParts,
                  ...(source?.startColumn && {startColumn:source.startColumn}),
                  ...(source?.endColumn!==undefined && {endColumn:source.endColumn}),
                  priorText:sourceUpdates.get(message.id)?.item?.text,
                  trimRanges:priorTrim(item)?.spans} : undefined;
            if (sourceLocation && item.excerptSource && item.excerptParts) {
              const lines=item.text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) || [];
              try {
                for (const {at,start,end} of item.excerptParts) {
                  const part=lines.slice(at-1,at+end-start).join("");
                  const current=await api.readAttachmentSource(draftWorkspace,{
                    kind:"selection",name:source.path,startLine:start,endLine:end,
                    sourceRange:{...source,startColumn:0,includeBreak:/[\r\n]$/.test(part)}
                  });
                  if (current.text!==part) {sourceLocation.excerptWarning="Source changed. Check original line numbers.";break;}
                }
              } catch { sourceLocation.excerptWarning="Source unavailable. The saved excerpt is unchanged."; }
              if (attachments.get(message.id)!==item) return;
            }
            post("attachmentPreview",{id:message.id,name,format:markdown ? "markdown" : prose ? "prose" : "source",
              ...(sourceLocation && {sourceLocation}),
              ...(api.queueReferences && item.kind==="selection" && {startLine:item.startLine,endLine:item.endLine}), canTrim:item.kind!=="missing" && !isDiff(item),
              text:item.kind==="missing" ? "This saved attachment is unavailable. Reattach it from the composer or remove it." : item.text});
          }
          if (message.type==="attachmentPreview") await reviewSource(message,item);
          break;
        }
        case "queryContext": {
          if (!api.editorContext || !workspace) throw Error("Open a workspace in VS Code to inspect its language information.");
          result=undefined;
          const data=await api.editorContext.query(workspace,message.query);
          result={workspace,token:randomUUID(),items:data.items};
          post("contextResults",{...data,token:result.token,request:message.request});
          break;
        }
        case "openContext":
        case "attachContext": {
          if (!result || result.workspace!==workspace || result.token!==message.token || !Number.isSafeInteger(message.index))
            throw Error("Search again before using this result.");
          const item=result.items[message.index];
          if (!item) throw Error("Choose a result first.");
          if (message.type==="openContext") await api.editorContext.open(workspace,item);
          else {
            const location=item.path+":"+item.line+":"+item.column;
            await add({name:location,text:[location,[item.severity,item.source,item.code].filter(x=>x!=null).join(" "),item.label,item.detail].filter(Boolean).join("\n")});
            post("contextAttached");
          }
          break;
        }
        default: return false;
      }
      return true;
    },
  };
}
