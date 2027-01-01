(() => {
  const by = id => document.getElementById(id);
  const api = window.codefactory, dialog = by("annotationDialog"), canvas = by("annotationCanvas");
  const ctx = canvas.getContext("2d"), comment = by("annotationComment"), submit = by("stageAnnotation");
  const edit=by("editAnnotation"), text=by("annotationText"), pixels=by("annotationPixels");
  const name=by("annotationName"), choice=by("annotationChoice"), editor=by("annotationEditor");
  const title=()=>{
    const label=by("sidePageTitle").textContent.split(/[?#]/)[0].replace(/[<>:"|/\\*]/g," ").trim().replace(/\s+/g," ") || "Preview region";
    return label.length<=59 ? label : label.slice(0,29).trimEnd()+" … "+label.slice(-26).trimStart();
  };
  const failed=by("annotationFailure"), retry=by("annotationRetry"), frame=by("annotationFrame");
  let nudged, pausedView, match;
  let token, image, region, start, staged, paused, page, address, prior, saving = false;
  const saved=new Map(), history=[], undo=by("undoCrop"), discard=by("discardAnnotationEdit");
  function remember(rect) {
    nudged=undefined;
    history.push(rect && {...rect});
    if (history.length>24) history.shift();
  }
  function cancelCapture() {
    if (staged) {delete staged.draft;paused=false;syncSaved();return;}
    if (!prior) return forget();
    void api.annotatePreview({action:"cancel",token,restore:true}).catch(()=>{});
    ({token,image,staged,page,address,match}=prior);
    prior=undefined;
    paused=false;
    syncSaved();
    canvas.width=image.naturalWidth;
    canvas.height=image.naturalHeight;
  }
  const zoom=by("captureZoom");
  function viewCenter() {
    const viewport=canvas.parentElement;
    return {zoom:zoom.value,x:(viewport.scrollLeft+viewport.clientWidth/2)/canvas.clientWidth,
      y:(viewport.scrollTop+viewport.clientHeight/2)/canvas.clientHeight};
  }
  function resizeSource(savedView) {
    const viewport=canvas.parentElement;
    canvas.style.width=canvas.style.maxWidth=canvas.style.maxHeight="";
    const factor=Number(zoom.value);
    if (factor>1) {
      canvas.style.width=(canvas.getBoundingClientRect().width*factor)+"px";
      canvas.style.maxWidth=canvas.style.maxHeight="none";
      if (region || savedView) {
        const center=(axis,length,max)=>{
          const at=savedView?.[axis]*max;
          if (!region) return at/max;
          const start=region[axis], end=start+region[length];
          return (Number.isFinite(at)?Math.min(end,Math.max(start,at)):(start+end)/2)/max;
        };
        viewport.scrollLeft=center("x","width",canvas.width)*canvas.clientWidth-viewport.clientWidth/2;
        viewport.scrollTop=center("y","height",canvas.height)*canvas.clientHeight-viewport.clientHeight/2;
      }
    }
    draw();
  }
  zoom.onchange=()=>resizeSource();
  frame.onclick=()=>{
    if (!match) return;
    remember(region);
    region={...match};
    resizeSource();
    canvas.focus({preventScroll:true});
  };
  function show() {
    history.length=0;
    choice.hidden=true;
    editor.hidden=false;
    submit.textContent=staged?"Update annotation":"Add to message";
    text.hidden=!!staged;
    by("annotationError").textContent=paused || staged?"Using the saved capture. The live page may have changed.":"";
    if (staged?.draft) by("annotationError").textContent+=" Attached comment · "+staged.comment;
    const savedView=staged?.draft?.view || (paused && pausedView);
    paused=false;
    frame.hidden=!match;
    dialog.showModal();
    zoom.value=savedView?.zoom||"1";
    nudged=undefined;
    resizeSource(savedView || undefined);
    canvas.focus({preventScroll:true});
  }
  function forget() {
    if (token) void api.annotatePreview({action:"cancel",token}).catch(()=>{});
    token=image=region=start=staged=paused=prior=page=address=undefined;
    canvas.width=canvas.height=pixels.width=pixels.height=1;
    edit.hidden=true;
    comment.value="";
  }
  document.addEventListener("forget-annotation",()=>{
    failed.hidden=true;
    saved.clear();
    forget();
    syncSaved();
    void api.annotatePreview({action:"forget"}).catch(()=>{});
    dialog.close();
  });
  const attachments=by("attachment");
  const pausedCapture=by("pausedCapture");
  document.addEventListener("capture-draft",event=>{
    const draft=saved.get(event.detail.id)?.staged.draft;
    if (draft) event.detail.draft={name:draft.name,comment:draft.comment};
  });
  function syncSaved() {
    const chips=[...attachments.children];
    for (const chip of chips) chip.toggleAttribute("data-paused-capture",!!saved.get(chip.dataset.id)?.staged.draft);
    edit.hidden=!staged || !chips.some(node=>node.dataset.id===staged.id);
    const pending=chips.map(node=>saved.get(node.dataset.id)?.staged).filter(entry=>entry?.draft);
    pausedCapture.replaceChildren(...pending.map(item=>new Option(item.draft.name||item.name,item.id)));
    pausedCapture.hidden=!pending.length || !!(paused && !staged);
    if (staged?.draft) pausedCapture.value=staged.id;
    const target=pausedCapture.hidden ? staged : saved.get(pausedCapture.value)?.staged;
    const title=target?.draft?.name || target?.name || "capture";
    if (!pausedCapture.hidden) edit.hidden=false;
    edit.textContent=target?.draft?"Resume "+title:"Edit annotation";
    discard.hidden=edit.hidden || !target?.draft;
    discard.textContent="Discard edit · "+title;
    pausedCapture.onchange=()=>{
      const entry=saved.get(pausedCapture.value)?.staged;
      if (!entry) return;
      edit.textContent="Resume "+(entry.draft.name||entry.name);
      discard.textContent="Discard edit · "+(entry.draft.name||entry.name);
    };
  }
  new MutationObserver(syncSaved).observe(attachments,{childList:true});
  discard.onclick=()=>{
    const target=saved.get(pausedCapture.value)?.staged;
    if (target) delete target.draft;
    if (target===staged) paused=false;
    syncSaved();
  };
  document.addEventListener("show-annotation-edit",event=>{
    const entry=saved.get(event.detail.id), button=by("editAttachedCapture");
    button.hidden=!entry;
    button.disabled=paused && !staged;
    button.title=button.disabled?"Finish the pending capture before editing another image.":"";
    button.textContent=entry?.staged.draft?"Resume paused edit":"Edit this annotation";
    button.onclick=async()=>{
      try {
        await api.annotatePreview({action:"activate",token:entry.token,id:entry.staged.id});
        if (!saved.has(entry.staged.id)) return;
        by("attachmentsDialog").close();
        ({token,image,staged,page,address,match}=entry);
        canvas.width=image.naturalWidth;
        canvas.height=image.naturalHeight;
        syncSaved();
        editSaved();
      } catch (error) { by("sideBrowserStatus").textContent=error.message; }
    };
  });
  edit.onclick=async()=>{
    const entry=saved.get(pausedCapture.value);
    if (entry && entry.staged!==staged) {
      try {
        await api.annotatePreview({action:"activate",token:entry.token,id:entry.staged.id});
        if (!saved.has(entry.staged.id)) return;
        ({token,image,staged,page,address,match}=entry);
        canvas.width=image.naturalWidth;
        canvas.height=image.naturalHeight;
        syncSaved();
      } catch (error) { by("sideBrowserStatus").textContent=error.message;return; }
    }
    editSaved();
  };
  function editSaved() {
    if (!staged) return;
    const source=staged.draft||staged;
    name.value=source.name;
    comment.value=source.comment;
    region=source.region && {...source.region};
    show();
  };
  undo.onclick=()=>{
    if (!history.length || saving) return;
    nudged=undefined;
    region=history.pop();
    draw();
    canvas.focus();
  };
  by("annotationClear").onclick=()=>{remember(region);region=undefined;draw();canvas.focus();};
  function draw() {
    undo.hidden=!history.length;
    ctx.drawImage(image, 0, 0);
    if (region) {
      const {x,y,width,height} = region;
      ctx.lineWidth = Math.max(2, 2 * canvas.width / canvas.clientWidth);
      ctx.strokeStyle = "white";
      ctx.strokeRect(x,y,width,height);
      ctx.setLineDash([6,6]);
      ctx.strokeStyle = "black";
      ctx.strokeRect(x,y,width,height);
      ctx.setLineDash([]);
      const side=Math.min(8*canvas.width/canvas.clientWidth,width/3,height/3);
      ctx.fillStyle="white";
      for (const left of [x,x+width]) for (const top of [y,y+height]) {
        ctx.fillRect(left-side/2,top-side/2,side,side);
        ctx.strokeRect(left-side/2,top-side/2,side,side);
      }
    }
    by("annotationCrop").hidden=!region;
    if (region) {
      const {x,y,width,height}=region;
      pixels.width=width;
      pixels.height=height;
      pixels.getContext("2d").drawImage(image,x,y,width,height,0,0,width,height);
    }
    text.disabled=saving || !comment.value.trim();
    by("annotationRegion").textContent = region
      ? `Selected ${region.width} × ${region.height} pixels at (${region.x}, ${region.y}).` : "Choose a region.";
    submit.disabled = saving || !region || !comment.value.trim();
  }
  function point(event) {
    const bounds = canvas.getBoundingClientRect();
    return {
      x:Math.max(0, Math.min(canvas.width, Math.round((event.clientX - bounds.left) * canvas.width / bounds.width))),
      y:Math.max(0, Math.min(canvas.height, Math.round((event.clientY - bounds.top) * canvas.height / bounds.height))),
    };
  }
  function handle(point) {
    if (!region) return "";
    const {x,y,width,height}=region, pad=Math.min(6*canvas.width/canvas.clientWidth,width/3,height/3);
    const dx=point.x-x,dy=point.y-y;
    if (dx< -pad || dy< -pad || dx>width+pad || dy>height+pad) return "";
    return (dy<=pad?"n":dy>=height-pad?"s":"")+(dx<=pad?"w":dx>=width-pad?"e":"") || "move";
  }
  function drag(event) {
    const end=point(event);
    if (!start) {
      const mode=handle(end);
      canvas.style.cursor=mode==="move"?"move":mode?mode+"-resize":"crosshair";
      return;
    }
    if (event.pointerId!==start.id) return;
    const {rect,mode}=start, dx=end.x-start.x,dy=end.y-start.y;
    if (mode==="move") {
      region={...rect,x:Math.max(0,Math.min(canvas.width-rect.width,rect.x+dx)),
        y:Math.max(0,Math.min(canvas.height-rect.height,rect.y+dy))};
    } else if (mode) {
      const x=rect.x+(mode.includes("w")?dx:0),y=rect.y+(mode.includes("n")?dy:0);
      const width=rect.x+rect.width+(mode.includes("e")?dx:0)-x, height=rect.y+rect.height+(mode.includes("s")?dy:0)-y;
      region=width>0 && height>0 ? {x,y,width,height}:rect;
    } else region=dx && dy ? {x:Math.min(start.x,end.x),y:Math.min(start.y,end.y),width:Math.abs(dx),height:Math.abs(dy)}:rect;
    draw();
  }
  canvas.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return;
    canvas.setPointerCapture(event.pointerId);
    start = {...point(event), id:event.pointerId, rect:region, mode:handle(point(event))};
    drag(event);
  };
  canvas.onpointermove = drag;
  canvas.onpointerup = event => {
    if (start?.id!==event.pointerId) return;
    drag(event);
    if (region!==start.rect) remember(start.rect);
    start=undefined;
    draw();
  };
  canvas.onpointercancel = () => { region=start?.rect;start=undefined;draw(); };
  canvas.onkeydown = event => {
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase()==="z") {
      event.preventDefault();
      event.stopPropagation();
      return undo.click();
    }
    const directions = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
    const steps = directions[event.key];
    if (!steps) return;
    event.preventDefault();
    if (!nudged || nudged.resize!==event.shiftKey || event.timeStamp-nudged.at>480) remember(region);
    nudged={at:event.timeStamp,resize:event.shiftKey};
    region ??= {x:0,y:0,width:Math.min(32,canvas.width),height:Math.min(32,canvas.height)};
    const [dx,dy] = steps;
    if (event.shiftKey) {
      region.width = Math.max(1,Math.min(canvas.width-region.x,region.width+dx));
      region.height = Math.max(1,Math.min(canvas.height-region.y,region.height+dy));
    } else {
      region.x = Math.max(0,Math.min(canvas.width-region.width,region.x+dx));
      region.y = Math.max(0,Math.min(canvas.height-region.height,region.y+dy));
    }
    draw();
  };
  by("annotatePreview").onclick = () => {
    if (!paused) return begin();
    const current=title();
    if (page===current && address===by("sideAddress").value) return show();
    choice.hidden=false;
    editor.hidden=true;
    const path=value=>{try {return new URL(value).pathname.slice(-56);} catch {return "";}};
    const details=by("annotationChoiceDetails");
    details.textContent="Saved · "+page+" · "+path(address)+"\nCurrent · "+current+" · "+path(by("sideAddress").value);
    const thumbnail=document.createElement("canvas"), source=region?pixels:canvas;
    const scale=Math.min(160/source.width,96/source.height,1);
    thumbnail.width=Math.max(1,Math.round(source.width*scale));
    thumbnail.height=Math.max(1,Math.round(source.height*scale));
    thumbnail.getContext("2d").drawImage(source,0,0,thumbnail.width,thumbnail.height);
    details.prepend(thumbnail,document.createElement("br"));
    if (path(address)===path(by("sideAddress").value) && address!==by("sideAddress").value)
      details.append(" · Hidden page parameters differ.");
    by("annotationResume").textContent="Resume "+(name.value||page);
    by("annotationFresh").textContent="Capture current view";
    dialog.showModal();
  };
  by("annotationResume").onclick=show;
  by("annotationFresh").onclick=()=>{dialog.close();void begin();};
  retry.onclick=()=>by("annotatePreview").click();
  async function begin() {
    failed.hidden=true;
    by("annotatePreview").disabled = true;
    try {
      const snapshot = await api.annotatePreview({action:"begin"});
      if (staged) prior={token,image,staged,page,address,match};
      match=snapshot.match;
      staged=undefined;
      edit.hidden=true;
      page=title();
      name.value=page;
      address=by("sideAddress").value;
      token = snapshot.token;
      image = new Image();
      image.src = snapshot.image;
      await image.decode();
      canvas.width = snapshot.width;
      canvas.height = snapshot.height;
      region = start = undefined;
      comment.value = by("annotationError").textContent = "";
      show();
    } catch (error) {
      if (prior) cancelCapture();
      failed.querySelector("span").textContent=/idle workspace/.test(error.message) ?
        "Choose an idle workspace chat to attach a comment." :
        /local preview/.test(error.message) ? "Open a local page and wait for it to load." :
        "The preview changed or is still loading. Check the current page before retrying.";
      failed.hidden=false;
    } finally { by("annotatePreview").disabled = false; }
  };
  comment.oninput=()=>{
    submit.disabled=saving || !region || !comment.value.trim();
    text.disabled=saving || !comment.value.trim();
  };
  by("annotationForm").onsubmit=event=>{event.preventDefault();void save(false);};
  text.onclick=()=>save(true);
  async function save(textOnly) {
    if (saving || !comment.value.trim() || !textOnly && !region) return;
    saving=true;
    text.disabled=true;
    submit.disabled = true;
    by("cancelAnnotation").disabled = true;
    try {
      const result=await api.annotatePreview({action:textOnly?"text":"stage",token,rect:region,comment:comment.value,name:name.value});
      if (result?.id) {
        token=result.token;
        prior=undefined;
        if (staged) saved.delete(staged.id);
        staged={id:result.id,region:{...region},comment:comment.value,name:name.value};
        saved.set(staged.id,{token,image,staged,page,address,match});
        if (saved.size>8) saved.delete(saved.keys().next().value);
        syncSaved();
      } else forget();
      dialog.close();
    } catch (error) { by("annotationError").textContent = error.message; }
    finally {
      saving = false;
      by("cancelAnnotation").disabled = false;
      comment.oninput();
    }
  }
  by("cancelAnnotation").onclick=()=>{
    cancelCapture();
    dialog.close();
  };
  dialog.addEventListener("cancel",event=>{
    if (saving) event.preventDefault();
    else if (staged || region || comment.value) {
      pausedView=viewCenter();
      paused=true;
      if (staged) {
        staged.draft={view:pausedView,name:name.value,comment:comment.value,region:region && {...region}};
        syncSaved();
      }
    }
    else cancelCapture();
  });
  dialog.addEventListener("close",()=>{start=undefined;});
})();
