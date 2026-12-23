function createDraftBrowser(by,api,storage,showComposer) {
  const dialog=by("draftsDialog"), query=by("draftsQuery"), status=by("draftsStatus");
  const project=by("draftsProject"), folder=by("draftsFolder"), list=by("draftsList");
  const filters=by("draftsFilters");
  filters.onclick=()=>{filters.ariaExpanded=String(filters.ariaExpanded!=="true");};
  const prefix="codefactory.draft.", privateFiles=new Map();
  const date=new Intl.DateTimeFormat(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
  let rows=[], generation=0, opening=false;
  // Keep the text in the same store as its composer. The host resolves the
  // opaque keys to current project locations and checks saved file manifests.
  function remember(key,hasDraft) {
    try {
      if (hasDraft) storage.setItem(prefix+key+".edited",String(Date.now()));
      else storage.removeItem(prefix+key+".edited");
    } catch { /* A missing timestamp must never block saving the draft. */ }
  }
  document.addEventListener("draft-input",({detail})=>remember(detail.draftKey,detail.hasText || privateFiles.has(detail.draftKey)));
  api.onMessage(message=>{
    const key=message.draftKey;
    if (!key) return;
    if (message.type==="deletedChatDraft") {
      privateFiles.delete(key);
      remember(key,false);
    } else if (message.type==="attached" && api.secondary) {
      const names=message.items.map(item=>item.name);
      const old=privateFiles.get(key);
      if (names.length) privateFiles.set(key,names);
      else privateFiles.delete(key);
      if ((old || names.length) && JSON.stringify(old)!==JSON.stringify(names))
        remember(key,names.length || storage.getItem(prefix+key)?.trim());
    }
  });
  const projectKey=row=>row.projectId || "-";
  const location=row=>[row.projectName || "Without a project",row.folder.split(/[\\/]/).pop(),row.treeLabel].filter(Boolean).join(" · ");
  function folders() {
    const paths=new Set(rows.filter(row=>!project.value || project.value===projectKey(row)).map(row=>row.folder));
    folder.replaceChildren(new Option("All folders",""));
    for (const path of paths) folder.add(new Option(path,path));
  }
  function text(tag,value,needle) {
    const node=document.createElement(tag);
    appendSearchHighlights(node,value,needle);
    return node;
  }
  function render() {
    const needle=query.value.trim().toLowerCase();
    const active=Number(!!project.value)+Number(!!folder.value);
    filters.textContent=active ? "Filters ("+active+")" : "Filters";
    list.replaceChildren();
    for (const row of rows) {
      if ((project.value && project.value!==projectKey(row)) || (folder.value && folder.value!==row.folder)) continue;
      const title=row.first ? "New conversation" : row.title || "Untitled conversation";
      const index=row.text.toLowerCase().indexOf(needle);
      if (index<0 && ![title,...row.filenames].some(value=>value.toLowerCase().includes(needle))) continue;
      const li=document.createElement("li"), button=document.createElement("button");
      button.type="button";
      const stamp=text("time",row.edited ? date.format(row.edited) : "Earlier draft");
      if (row.edited) {
        stamp.dateTime=new Date(row.edited).toISOString();
        stamp.title="Last edited "+new Date(row.edited).toLocaleString();
      }
      button.append(text("strong",title,needle),stamp,text("small",location(row)));
      button.title=row.folder;
      if (row.text) {
        let start=Math.max(0,index-24);
        while (start && start<index && !/\s/.test(row.text[start-1])) start++;
        button.append(text("span",(start ? "…" : "")+row.text.slice(start,start+320),needle));
      }
      if (row.filenames.length) {
        const files=text("small","Files · ");
        const first=row.filenames.findIndex(name=>name.toLowerCase().includes(needle));
        appendSearchHighlights(files,(first>0 ? "…" : "")+row.filenames.slice(Math.max(first,0)).join(", "),needle);
        button.append(files);
      }
      button.onclick=async()=>{
        if (opening) return;
        opening=true;
        try {
          await api.resumeDraft(row.key);
          dialog.close();
          showComposer();
        } catch (error) {status.textContent=error.message;}
        finally {opening=false;}
      };
      li.append(button);
      list.append(li);
    }
    const count=list.childElementCount;
    status.textContent=count ? count+" draft"+(count===1?"":"s")+" · Most recent first"
      : rows.length ? "No matching drafts. Try a different search or filter." : "No unsent drafts here.";
  }
  by("draftsToggle").onclick=async()=>{
    const ticket=++generation;
    query.value="";
    filters.ariaExpanded="false";
    filters.textContent="Filters";
    status.textContent="Finding drafts…";
    rows=[];
    project.replaceChildren(new Option("All projects",""));
    folders();
    list.replaceChildren();
    by("draftsScope").textContent=api.secondary ? "This tab’s private drafts and saved drafts. Opening a draft sends nothing."
      : "Main tab and saved drafts only. Opening a draft sends nothing.";
    dialog.showModal();
    query.focus();
    try {
      const keys=new Set(privateFiles.keys());
      for (let i=0;i<storage.length;i++) {
        const key=storage.key(i);
        if (key?.startsWith(prefix) && /^[a-f0-9]{64}\.[^.]+$/.test(key.slice(prefix.length)) && storage.getItem(key)?.trim())
          keys.add(key.slice(prefix.length));
      }
      const drafts=await api.listDrafts([...keys]);
      if (ticket!==generation) return;
      rows=drafts.map(row=>({
        ...row,
        text:(storage.getItem(prefix+row.key) || row.text || "").trim(),
        filenames:privateFiles.get(row.key) || row.filenames || [],
        edited:Math.max(Number(storage.getItem(prefix+row.key+".edited")) || 0,row.edited || 0)
      })).filter(row=>row.text || row.filenames.length).sort((a,b)=>b.edited-a.edited);
      const names=new Map(rows.map(row=>[projectKey(row),row.projectName || "Without a project"]));
      for (const [key,label] of names) project.add(new Option(label,key));
      folders();
      render();
    } catch (error) {if (ticket===generation) status.textContent=error.message;}
  };
  query.oninput=folder.onchange=render;
  project.onchange=()=>{folders();render();};
  query.onkeydown=event=>{
    if (event.isComposing || !["Enter","ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const first=list.querySelector("button");
    if (event.key==="Enter") first?.click();
    else first?.focus();
  };
  list.onkeydown=event=>{
    if (!["ArrowDown","ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const item=event.target.closest("li");
    if (event.key==="ArrowDown") item.nextElementSibling?.firstChild.focus();
    else (item.previousElementSibling?.firstChild || query).focus();
  };
  dialog.onclose=()=>{++generation;rows=[];list.replaceChildren();query.value="";};
}
