function attachmentControls(by,post) {
  const click=(id,fn)=>{by(id).onclick=fn;};
  const say=(dialog,text)=>{by(dialog).querySelector("[role=status]").textContent=text;};
  let items=[],sourceToken,resultToken,matches=[],queryNumber=0;
  const chosen=()=>matches[Number(by("contextResults").value)];
  function showResult() {
    const item=chosen();
    by("openContext").disabled=by("attachContext").disabled=!item;
    by("contextDetail").textContent=item?[item.path+":"+item.line+":"+item.column,
      [item.severity,item.source,item.code].filter(x=>x!=null).join(" "),item.label,item.detail].filter(Boolean).join("\n"):"";
  }
  function clearResults() {
    ++queryNumber;matches=[];resultToken=undefined;
    by("contextResults").replaceChildren();showResult();
  }
  function updateFields() {
    const kind=by("contextKind").value;
    by("contextQueryField").hidden=kind!=="workspaceSymbols";
    by("contextPathField").hidden=kind==="workspaceSymbols";
    by("contextPath").placeholder=kind==="diagnostics"?"All workspace files":"Active source file";
    by("contextPositionFields").hidden=["diagnostics","symbols","workspaceSymbols"].includes(kind);
    clearResults();say("editorContextDialog","");
  }
  function query() {
    clearResults();
    const query={kind:by("contextKind").value};
    if (!by("contextPathField").hidden && by("contextPath").value.trim()) query.path=by("contextPath").value.trim();
    if (!by("contextQueryField").hidden) query.query=by("contextQuery").value.trim();
    if (!by("contextPositionFields").hidden) {
      if (by("contextLine").value) query.line=Number(by("contextLine").value);
      if (by("contextColumn").value) query.column=Number(by("contextColumn").value);
    }
    say("editorContextDialog","Searching…");post("queryContext",{query,request:queryNumber});
  }
  function clearPreview() {
    by("attachmentImage").hidden=true;
    by("attachmentImage").removeAttribute("src");
    by("attachmentText").textContent=by("attachmentInfo").textContent="";
  }
  function preview() {
    clearPreview();
    const id=by("pendingAttachments").value;
    if (id) post("attachmentPreview",{id});
  }
  function list(selected=by("pendingAttachments").value) {
    const select=by("pendingAttachments");
    select.replaceChildren(...items.map(item=>new Option(item.label,item.id)));
    if (items.some(item=>item.id===selected)) select.value=selected;
    if (items.length) preview();
    else by("attachmentsDialog").close();
  }
  click("attachSelection",()=>post("attachSelection"));
  click("attachImage",()=>post("attachImage"));
  function review(id) { by("attachmentsDialog").showModal(); list(id); }
  const chips=window.createAttachmentChips?.(by,post,review);
  if (!chips) click("reviewAttachments",()=>review());
  by("pendingAttachments").onchange=preview;
  by("attachmentsDialog").onclose=()=>{
    clearPreview();
    if (chips && document.activeElement===document.body)
      (by("attachment").querySelector("button") || by("prompt")).focus();
  };
  click("removeAttachment",()=>post("removeAttachment",{id:by("pendingAttachments").value}));
  click("closeAttachments",()=>by("attachmentsDialog").close());
  click("addLines",()=>{
    const startLine=Number(by("selectionStart").value),endLine=Number(by("selectionEnd").value);
    if (!Number.isSafeInteger(startLine)||!Number.isSafeInteger(endLine)||startLine<1||endLine<startLine) {
      say("selectionDialog","Enter an inclusive range starting at line 1 or later.");return;
    }
    post("addLines",{startLine,endLine,token:sourceToken});
  });
  click("closeLines",()=>by("selectionDialog").close());
  click("editorContext",()=>{by("editorContextDialog").showModal();updateFields();query();});
  by("contextKind").onchange=updateFields;
  for (const id of ["contextPath","contextQuery","contextLine","contextColumn"]) by(id).oninput=clearResults;
  by("contextResults").onchange=showResult;
  click("queryContext",query);
  for (const action of ["openContext","attachContext"]) click(action,()=>{
    if (chosen()) post(action,{index:Number(by("contextResults").value),token:resultToken});
  });
  click("closeContext",()=>by("editorContextDialog").close());
  return m=>{
    if (m.type==="ready") by("editorContext").hidden=!m.editorContext;
    else if (m.type==="clear") {
      items=[];
      if (chips) chips.update(items);
      else by("reviewAttachments").hidden=true;
      for (const id of ["editorContextDialog","selectionDialog","attachmentsDialog"]) if (by(id).open) by(id).close();
      clearResults();
    } else if (m.type==="chooseLines") {
      sourceToken=m.token;by("selectionSource").textContent=m.name;
      by("selectionStart").value=by("selectionEnd").value="1";
      say("selectionDialog","");by("selectionDialog").showModal();
    } else if (m.type==="linesAdded" && by("selectionDialog").open) by("selectionDialog").close();
    else if (m.type==="attached") {
      items=m.items||[];
      if (chips) chips.update(items,m.undoRemoval,m.draftKey);
      else {
        by("attachment").textContent=m.name || "";
        by("reviewAttachments").hidden=!items.length;
      }
      if (by("attachmentsDialog").open) list();
    } else if (m.type==="attachmentThumbnail") {
      chips?.thumbnail(m);
    } else if (m.type==="attachmentPreview" && by("attachmentsDialog").open && m.id===by("pendingAttachments").value) {
      if (m.image) {
        by("attachmentImage").src=m.image;by("attachmentImage").alt=m.name;
        by("attachmentImage").hidden=false;by("attachmentInfo").textContent=m.width+" × "+m.height;
      } else by("attachmentText").textContent=m.text;
    } else if (m.type==="contextResults" && m.request===queryNumber && by("editorContextDialog").open) {
      resultToken=m.token;matches=m.items;
      const options=matches.map((item,i)=>new Option(item.label+" · "+item.path+":"+item.line+":"+item.column,String(i)));
      by("contextResults").replaceChildren(...options);
      if (options.length) by("contextResults").value="0";
      say("editorContextDialog",options.length?(m.truncated?"Showing the first "+options.length+" results.":""):"No results.");
      showResult();
    } else if (m.type==="contextAttached" && by("editorContextDialog").open) by("editorContextDialog").close();
  };
}
