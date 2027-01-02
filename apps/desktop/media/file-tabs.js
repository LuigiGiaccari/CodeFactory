// The tree, preview tabs and pickers share a shape as well as a theme color.
// Classify by name only, without reading files or guessing from their folder.
function fileIconKind(path) {
  const name=path.split(/[\\/]/).at(-1).toLowerCase();
  if (/^(readme|license|changelog|contributing)(\.txt)?$|\.(md|mdx|markdown|rst|adoc)$/.test(name)) return "docs";
  if (/^(\.env(\..+)?|\.editorconfig|\.npmrc|dockerfile)$|\.(json[cl]?|ya?ml|toml|ini|cfg|conf|config|xml|properties)$|\.config\.[cm]?[jt]s$/.test(name)) return "config";
  if (!/\.(?:[cm]?[jt]sx?|py[wi]?|rs|go|java|kt[s]?|cs|cpp|cxx|cc|c|h|hpp|hxx|cu|cuh|swift|rb|php|lua|dart|scala|sh|bash|ps1|bat|cmd|sql|html?|s?css|vue|svelte)$/.test(name)) return "file";
  return /^(test_|spec_)|(?:^|[._-])(?:tests?|spec)\.[^.]+$/.test(name) ? "test" : "code";
}

function fileExtension(name) {
  const found=/(?:\.(?:tests?|spec|d|tar))?\.[\p{L}\p{N}]{1,10}$/iu.exec(name);
  return found?.index ? found : undefined;
}

// Reserve the differing word when both ends of a long filename repeat.
function distinctiveFilename(name,neighbors) {
  const extension=fileExtension(name);
  if (!extension || extension.index<16) return;
  const stem=name.slice(0,extension.index);
  const related=neighbors.filter(other=>other!==name && other.endsWith(extension[0]) &&
    other.startsWith(stem.slice(0,8)));
  if (!related.length) return;
  for (const word of stem.split(/[-_\s.]+/)) {
    if (word && !stem.endsWith(word) && !related.some(other=>other.includes(word)))
      return word+extension[0];
  }
}

function fileGlyph(path) {
  const kind=fileIconKind(path);
  const icon=sidebarGlyph(kind==="file" ? "icon-file" : "icon-file-"+kind);
  icon.dataset.fileIcon=kind;
  return icon;
}

function createFileTabs(by,storage,open,comparison) {
  const strip=by("sideFileTabs"), pin=by("sidePinFile");
  const pinGlyph=by("sideTabPin");
  const keyOf=location=>JSON.stringify([location.repository || "",location.path]);
  const basename=path=>path.split(/[\\/]/).at(-1);
  const folder=by("readerFolder");
  let folderPath="";
  function fitFolder() {
    const clip=folder.parentElement;
    if (!clip.clientWidth) return;
    folder.textContent=folderPath;
    if (clip.scrollWidth<=clip.clientWidth) return;
    const parts=folderPath.split(" / ");
    folder.textContent=parts.length>1 ? "… / "+parts.at(-1) : "…";
    if (clip.scrollWidth>clip.clientWidth) folder.textContent="…";
  }
  const pathObserver=new ResizeObserver(fitFolder);
  pathObserver.observe(by("readerIdentity"));
  pathObserver.observe(by("sidePreviewHeader"));
  function tabLabel(location,list) {
    const name=basename(location.path);
    const peers=list.filter(other=>other!==location && basename(other.path)===name);
    if (!peers.length) return name;
    const folders=item=>{
      const root=item.repositoryLabel || item.repository || by("sideFileWorkspace").dataset.primaryLabel || ".";
      return [...String(root).split(/[\\/]/).filter(Boolean),...item.path.split(/[\\/]/).slice(0,-1)];
    };
    const parts=folders(location), others=peers.map(folders);
    let suffix="/";
    for (let depth=1;depth<=parts.length;depth++) {
      suffix=parts.slice(-depth).join(" / ");
      if (!others.some(other=>other.slice(-depth).join(" / ")===suffix)) break;
    }
    return suffix+" / "+name;
  }
  let visible = true;
  let workspace, pins=new Map(), transient, current, roots=new Set(), timer;
  const allowed=location=>!location.repository || roots.has(location.repository);
  const entries=()=>[...pins.values(),...(transient ? [transient] : [])].filter(allowed);
  const storageKey=()=> "codefactory.pinnedFiles."+workspace;
  function flush() {
    clearTimeout(timer);
    if (!workspace) return;
    try {
      if (!pins.size) storage.removeItem(storageKey());
      else storage.setItem(storageKey(),JSON.stringify([...pins.values()].map(item=>({
        path:item.path,repository:item.repository,repositoryLabel:item.repositoryLabel,
        atLine:item.atLine,page:item.page,revision:item.revision,status:item.status,sourceMode:item.sourceMode,image:item.image,
        start:item.start,end:item.end,direction:item.direction,top:item.top,left:item.left,
        documentTop:item.documentTop,documentLeft:item.documentLeft,
        pagePositions:[...(item.pagePositions || [])]
      }))));
    } catch { /* The current window retains its pins if storage is unavailable. */ }
  }
  function savePosition() {
    if (!current || !pins.has(keyOf(current))) return;
    clearTimeout(timer);
    timer=setTimeout(flush,200);
  }
  function revealTab(tab) {
    if (!tab || !strip.clientWidth || strip.scrollWidth <= strip.clientWidth) return;
    const bounds=tab.parentElement.getBoundingClientRect(), viewport=strip.getBoundingClientRect();
    if (bounds.right > viewport.right) strip.scrollLeft+=bounds.right-viewport.right;
    else if (bounds.left < viewport.left) strip.scrollLeft+=bounds.left-viewport.left;
  }
  const switcher=by("sideFileSwitcher");
  function fit() {
    const groups=[...strip.children], active=strip.querySelector('[aria-selected="true"]');
    const collapsed=!!active && groups.length>1 && strip.clientWidth+(switcher.hidden?0:switcher.offsetWidth+4)<215+126*(groups.length-1);
    switcher.hidden=!collapsed;
    for (const group of groups) group.hidden=collapsed && !group.contains(active);
  }
  new ResizeObserver(()=>{
    fit();
    const focused=strip.contains(document.activeElement) && document.activeElement;
    revealTab(focused || strip.querySelector('[aria-selected="true"]'));
  }).observe(strip);
  function render() {
    const list=entries(), active=current && keyOf(current);
    if (current) {
      const folders=current.path.split(/[\\/]/);
      const filename=folders.pop();
      const root=current.repositoryLabel || by("sideFileWorkspace").dataset.primaryLabel;
      by("readerFilename").textContent=filename;
      folderPath=folder.textContent=[root,...folders].filter(Boolean).join(" / ");
      by("readerFullPath").textContent=[root,current.path].filter(Boolean).join(" / ");
      fitFolder();
    }
    const focused=strip.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
    const focusKey=list.some(item=>keyOf(item)===focused) ? focused :
      active && list.some(item=>keyOf(item)===active) ? active : list.length ? keyOf(list[0]) : undefined;
    const nodes=list.map(location=>{
      const key=keyOf(location), isPin=pins.has(key), node=document.createElement("button");
      const label=document.createElement("span");
      // Ellipsize only the stem. Keep suffixes that distinguish a test or declaration from its source.
      const text=tabLabel(location,list), name=basename(location.path);
      const extension=fileExtension(name);
      const distinct=name===text && distinctiveFilename(name,list.map(item=>basename(item.path)));
      if (distinct) { label.textContent="…"+distinct; node.dataset.distinct=label.textContent; }
      else if (extension?.index) {
        const stem=document.createElement("span"), suffix=document.createElement("span");
        // Keep the shortest unique ending if similar stems compete for space.
        const base=text.slice(0,-extension[0].length);
        const peers=list.filter(other=>other!==location && basename(other.path)!==name &&
          other.path.endsWith(extension[0])).map(other=>basename(other.path).slice(0,-extension[0].length));
        let tail=0;
        if (peers.length) {
          while (tail<Math.min(8,base.length-1) && peers.some(peer=>!tail || peer.endsWith(base.slice(-tail)))) tail++;
        }
        stem.textContent=base.slice(0,base.length-tail);
        suffix.textContent=base.slice(base.length-tail)+extension[0];
        label.append(stem);
        label.append(suffix);
      } else label.textContent=text;
      node.append(fileGlyph(location.path));
      if (isPin) node.append(pinGlyph.content.cloneNode(true));
      node.append(label);
      node.type="button"; node.setAttribute("role","tab"); node.setAttribute("aria-controls","sidePreviewPane");
      const qualified=location.repositoryLabel ? location.repositoryLabel+" / "+location.path : location.path;
      node.setAttribute("aria-label",(isPin ? "Pinned" : "Preview")+" · "+qualified);
      node.title=qualified+(isPin ? " (pinned)" : " (preview)");
      if (key===active) node.id="sideFileTitle";
      node.setAttribute("aria-selected",String(visible && key===active));
      node.dataset.path=location.path; node.dataset.key=key; node.dataset.pinned=String(isPin);
      node.tabIndex=key===focusKey ? 0 : -1;
      node.onclick=()=>open(location);
      return node;
    });
    // Connect the new groups before moving controls, so keyboard focus
    // survives pinning and the measured tab includes both action buttons.
    const previous=[...strip.children];
    let tools=by("sidePreviewActions");
    for (const node of nodes) {
      const group=document.createElement("span");
      group.setAttribute("role","presentation");
      group.append(node);
      strip.append(group);
      if (visible && node.dataset.key===active) tools=group;
    }
    if (pin.parentElement!==tools) {
      tools.moveBefore(pin,null);
      tools.moveBefore(by("sideCloseFile"),null);
    }
    for (const group of previous) group.remove();
    strip.hidden=!nodes.length;
    switcher.replaceChildren(new Option("Files · "+nodes.length,""),...nodes.map((node,index)=>
      new Option(node.dataset.distinct ? node.dataset.distinct+" · "+node.title : node.title,String(index))));
    switcher.onchange=()=>{
      if (switcher.value!=="") nodes[Number(switcher.value)].click();
      switcher.value="";
    };
    fit();
    const visibleTab=nodes.find(node=>node.dataset.key===focusKey);
    if (focused) visibleTab?.focus({preventScroll:true});
    revealTab(visibleTab);
    const pinned=!!current && pins.has(active);
    pin.title=pinned ? "Unpin this file preview" : "Pin this file preview";
    pin.setAttribute("aria-pressed",String(pinned));
    pin.disabled=!current || (!pinned && !current.revision);
    comparison?.update(current?.revision && !current.image && allowed(current) ? current : undefined,
      list.filter(item=>keyOf(item)!==active && !item.image && pins.has(keyOf(item))));
  }
  function unpin(key) {
    if (!pins.delete(key)) return;
    if (current && keyOf(current)===key) transient=current;
    flush(); render();
  }
  pin.onclick=()=>{
    if (!current || pin.disabled) return;
    const key=keyOf(current);
    if (pins.has(key)) return unpin(key);
    pins.set(key,current);
    if (transient && keyOf(transient)===key) transient=undefined;
    flush(); render();
  };
  strip.onkeydown=event=>{
    const nodes=[...strip.querySelectorAll('[role="tab"]')], index=nodes.indexOf(event.target);
    if (index<0 || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key==="Delete" && pins.has(event.target.dataset.key)) {
      event.preventDefault(); unpin(event.target.dataset.key); return;
    }
    const positions={ArrowLeft:(index-1+nodes.length)%nodes.length,ArrowRight:(index+1)%nodes.length,
      Home:0,End:nodes.length-1};
    if (!Object.hasOwn(positions,event.key)) return;
    event.preventDefault();
    nodes.forEach(node=>{node.tabIndex=-1;});
    const target=nodes[positions[event.key]];
    target.tabIndex=0; target.focus();
  };
  function scope(key) {
    if (key===workspace) return;
    flush();
    workspace=key; pins=new Map(); current=transient=undefined; roots=new Set();
    try {
      const list=key && JSON.parse(storage.getItem(storageKey()) || "[]");
      if (Array.isArray(list)) for (const item of list) {
        if (typeof item?.path!=="string" || !item.path || (item.repository && typeof item.repository!=="string")) continue;
        item.pagePositions=new Map(item.pagePositions || []);
        pins.set(keyOf(item),item);
      }
    } catch { /* A damaged saved entry cannot prevent browsing files. */ }
    render();
  }
  function show(location, openTab = true) {
    current=location;
    if (location) {
      const key=keyOf(location);
      if (pins.has(key)) { pins.set(key,location); savePosition(); }
      else if (openTab || (transient && keyOf(transient)===key)) transient=location;
    }
    render();
  }
  function close() {
    if (!current) return;
    const key=keyOf(current), list=entries(), index=list.findIndex(item=>keyOf(item)===key);
    if (pins.delete(key)) flush();
    else if (transient && keyOf(transient)===key) transient=undefined;
    current=undefined; render();
    const remaining=entries();
    return remaining[Math.min(index,remaining.length-1)];
  }
  function relocate(change) {
    const updated=new Map();
    let changed=false;
    for (const item of pins.values()) {
      const moved=relocateFileLocation(item,change);
      if (moved || !updated.has(keyOf(item))) updated.set(keyOf(item),item);
      if (moved) changed=true;
    }
    if (changed) { pins=updated; flush(); }
    const movedPreview=relocateFileLocation(transient,change);
    const movedCurrent=relocateFileLocation(current,change);
    if (transient && pins.has(keyOf(transient))) transient=undefined;
    if (changed || movedPreview || movedCurrent) render();
  }
  return {scope,show,close,savePosition,flush,relocate,
    openCurrentTab() { if (current) show(current); },
    setVisible(value) { if (visible !== value) { visible=value; render(); } },
    roots(values) { roots=new Set(values); if (transient && !allowed(transient)) transient=undefined; render(); },
    pinned(path,repository) { return pins.get(keyOf({path,repository})); }};
}
