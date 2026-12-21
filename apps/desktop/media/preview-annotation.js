(() => {
  const by = id => document.getElementById(id);
  const api = window.codefactory, dialog = by("annotationDialog"), canvas = by("annotationCanvas");
  const ctx = canvas.getContext("2d"), comment = by("annotationComment"), submit = by("stageAnnotation");
  let token, image, region, start, saving = false;

  function draw() {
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
    }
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
  function drag(event) {
    if (!start || event.pointerId !== start.id) return;
    const end = point(event), width = Math.abs(start.x-end.x), height = Math.abs(start.y-end.y);
    region = width && height ? {x:Math.min(start.x,end.x),y:Math.min(start.y,end.y),width,height} : undefined;
    draw();
  }
  canvas.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return;
    canvas.setPointerCapture(event.pointerId);
    start = {...point(event), id:event.pointerId};
    drag(event);
  };
  canvas.onpointermove = drag;
  canvas.onpointerup = event => { drag(event); start = undefined; };
  canvas.onpointercancel = () => { start = undefined; region = undefined; draw(); };
  canvas.onkeydown = event => {
    const directions = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
    const steps = directions[event.key];
    if (!steps) return;
    event.preventDefault();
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
  by("annotatePreview").onclick = async () => {
    by("annotatePreview").disabled = true;
    try {
      const snapshot = await api.annotatePreview({action:"begin"});
      token = snapshot.token;
      image = new Image();
      image.src = snapshot.image;
      await image.decode();
      canvas.width = snapshot.width;
      canvas.height = snapshot.height;
      region = start = undefined;
      comment.value = by("annotationError").textContent = "";
      dialog.showModal();
      draw();
      canvas.focus();
    } catch (error) {
      if (token) await api.annotatePreview({action:"cancel",token}).catch(()=>{});
      token = image = undefined;
      by("sideBrowserStatus").textContent = error.message;
    } finally { by("annotatePreview").disabled = false; }
  };
  comment.oninput = () => { submit.disabled = saving || !region || !comment.value.trim(); };
  by("annotationForm").onsubmit = async event => {
    event.preventDefault();
    if (!region || saving) return;
    saving = true;
    submit.disabled = true;
    by("cancelAnnotation").disabled = true;
    try {
      await api.annotatePreview({action:"stage",token,rect:region,comment:comment.value});
      token = undefined;
      dialog.close();
    } catch (error) { by("annotationError").textContent = error.message; }
    finally {
      saving = false;
      by("cancelAnnotation").disabled = false;
      comment.oninput();
    }
  };
  by("cancelAnnotation").onclick = () => dialog.close();
  dialog.addEventListener("cancel", event => { if (saving) event.preventDefault(); });
  dialog.addEventListener("close", () => {
    if (token) void api.annotatePreview({action:"cancel",token}).catch(()=>{});
    token = image = region = start = undefined;
    canvas.width = canvas.height = 1;
    comment.value = "";
  });
})();
