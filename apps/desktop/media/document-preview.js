// Only project-relative Markdown paths are sent through the normal Files
// reader. Reject encoded separators and attempts to climb above its root.
function documentReference(path,target) {
  if (!target || target.startsWith("/") || /[\\:?]/.test(target)) return;
  const [ref,hash]=target.split("#"), parts=path.split("/");
  if (!ref) return {fragment:hash};
  parts.pop();
  try {
    for (const raw of ref.split("/")) {
      const part=decodeURIComponent(raw);
      if (/[\\/:?\x00-\x1f]/.test(part)) return;
      if (!part || part===".") continue;
      if (part==="..") {
        if (!parts.length) return;
        parts.pop();
      } else parts.push(part);
    }
    if (parts.length) return {path:parts.join("/"),fragment:hash};
  } catch { /* Invalid percent escape. */ }
}

// The same viewer is used by workspace tabs and confirmed external chat links.
function createDocumentPreview(container, sourceButton, onModeChange, actions={}) {
  let display, sourceText, name, first, visit, viewer;
  function rememberPosition() {
    if (!viewer?.reading || !container.getClientRects().length) return;
    visit.documentTop=container.scrollTop;
    visit.documentLeft=container.scrollLeft;
    visit.reading=viewer.reading();
  }
  const make=(tag,text,className)=>{
    const node=document.createElement(tag);
    if (className) node.className=className;
    if (text) node.textContent=text;
    return node;
  };
  const button=(label,action)=>{
    const node=make("button",label);
    node.type="button";
    node.onclick=action;
    return node;
  };
  function tools() {
    const bar=make("div","","document-tools");
    container.append(bar);
    return bar;
  }
  function showImage() {
    const bar=tools(), viewport=make("div","","image-viewport"), image=make("img"), size=make("span");
    viewport.tabIndex=0;
    viewport.setAttribute("aria-label","Inspect image. Plus and minus zoom. Arrows pan. Zero fits the image.");
    const fit=button("Fit",()=>zoom(0)), actual=button("Actual size",()=>zoom(1));
    let factor=0,center=[.5,.5];
    function zoom(value,point) {
      if (!image.naturalWidth) return;
      const rect=viewport.getBoundingClientRect(), pos=image.getBoundingClientRect();
      if (point) center=[(point.clientX-pos.left)/pos.width,(point.clientY-pos.top)/pos.height];
      else if (factor && value!==0 && pos.width && pos.height)
        center=[(rect.x+viewport.clientWidth/2-pos.x)/pos.width,(rect.y+viewport.clientHeight/2-pos.y)/pos.height];
      factor=value;
      const ratio=value || Math.min(1,viewport.clientWidth/image.naturalWidth,viewport.clientHeight/image.naturalHeight);
      image.style.width=Math.max(1,image.naturalWidth*ratio)+"px";
      image.style.height=Math.max(1,image.naturalHeight*ratio)+"px";
      viewport.scrollLeft=image.width*center[0]-viewport.clientWidth/2;
      viewport.scrollTop=image.height*center[1]-viewport.clientHeight/2;
      size.textContent=image.naturalWidth+" × "+image.naturalHeight+" · "+Math.round(ratio*100)+"%";
      fit.setAttribute("aria-pressed",String(!value));
      actual.setAttribute("aria-pressed",String(value===1));
    }
    const observer=new ResizeObserver(()=>{if (!factor && viewport.isConnected) zoom(0);});
    image.alt=name;
    image.onload=()=>{if (image.isConnected) {zoom(0);observer.observe(viewport);}};
    image.onerror=()=>{
      if (!image.isConnected) return;
      const failure=make("div","Unable to decode "+name+". The image may be incomplete or unsupported. ","image-error");
      failure.append(button("Retry",()=>{
        if (actions.retry) return actions.retry();
        showSource(false);
      }));
      container.replaceChildren(failure);
    };
    image.onclick=event=>zoom(factor?0:1,event);
    const pan={ArrowRight:[72,0],ArrowLeft:[-72,0],ArrowDown:[0,72],ArrowUp:[0,-72]};
    const keys=event=>{
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      const key=event.key;
      if (key==="0" || key==="1") zoom(Number(key));
      else if (["=","+","-"].includes(key)) zoom(Math.min(8,Math.max(.05,(factor || image.width/image.naturalWidth)*(key==="-"?.8:1.25))));
      else if (Object.hasOwn(pan,key)) viewport.scrollBy(...pan[key]);
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    container.onkeydown=keys;
    viewport.append(image);
    bar.append(fit,actual,size);
    container.append(viewport);
    image.src=display.url;
    return {dispose:()=>observer.disconnect()};
  }
  function showReport() {
    const bar=tools(), frame=make("iframe");
    const back=button("Return to report link",()=>{
      back.hidden=true;
      history.back();
    });
    back.hidden=true;
    bar.append("Static HTML · Scripts are disabled. Live readings may be incomplete.",back);
    frame.setAttribute("sandbox","");
    frame.title=name;
    frame.src=display.url;
    container.append(frame);
    return {jump:available=>back.hidden=!available};
  }
  function showMarkdown() {
    const bar=tools(), article=make("article","","reply-markdown");
    const headings=[], blocks=[], labels=new Map();
    const status=make("span");
    status.setAttribute("role","status");
    let marked, passage, linkReturn;
    const reveal=node=>{
      node.scrollIntoView({block:"start",inline:"nearest"});
      container.scrollTop-=bar.offsetHeight+6;
    };
    const back=button("Back to link",()=>{
      back.hidden=true;
      container.scrollTop=linkReturn.scroll;
      linkReturn.link.focus({preventScroll:true});
    });
    back.hidden=true;
    function openFragment(fragment,link) {
      let decoded;
      try {decoded=decodeURIComponent(fragment).toLowerCase();} catch {decoded="";}
      const heading=labels.get(decoded);
      if (!heading) {status.textContent="Heading unavailable in this preview.";return;}
      linkReturn={link,scroll:container.scrollTop};
      back.hidden=false;
      reveal(heading);
      heading.focus({preventScroll:true});
    }
    function webLink(target) {
      const ref=documentReference(name,target);
      if (!ref || ref.path && !actions.open) return;
      const link=button("",()=>{
        if (ref.path) return actions.open(ref.path);
        openFragment(ref.fragment,link);
      });
      link.className="document-link";
      link.title=ref.path || "Jump to "+ref.fragment;
      if (ref.path) {
        link.onfocus=link.onmouseenter=()=>status.textContent=ref.path;
        link.onblur=link.onmouseleave=()=>{if (status.textContent===ref.path) status.textContent="";};
      }
      return link;
    }
    markdownReply(article,{webLink,citation:()=>undefined,
      fileReference:(label,target,implicit)=>implicit ? undefined : label,
      sourceBlock:(node,line,prior)=>{
        if (node.dataset.sourceStart===undefined) {
          node.dataset.sourceStart=prior?.dataset.sourceStart || first+line-1;
          blocks.push(node);
        }
        node.dataset.sourceEnd=first+line-1;
      },
      imageReference:(alt,target)=>{
        let url;
        try {url=new URL(target,display.url);} catch {return alt;}
        if (url.protocol!=="cf-preview:" || url.host!==new URL(display.url).host) return alt;
        const image=make("img"), field=make("span");
        image.loading="lazy";
        image.alt=alt;
        image.onerror=()=>{
          const label=target.split(/[?#]/)[0];
          const failure=make("span","Image unavailable · "+label+" ","image-error");
          failure.append(button("Retry",()=>{
            field.replaceChildren(image);
            image.src=url.href;
          }));
          if (onModeChange) failure.append(button("Inspect source",()=>{
            const node=field.closest("[data-source-start]");
            toSource(node && {...span(node),select:true});
          }));
          field.replaceChildren(failure);
        };
        field.append(image);
        image.src=url.href;
        return field;
      }}).append(sourceText,true);
    const span=node=>({start:Number(node.dataset.sourceStart),end:Number(node.dataset.sourceEnd)});
    const visible=blocks.filter(node=>article.contains(node));
    for (const node of visible) {
      if (!/^H[1-6]$/.test(node.tagName)) continue;
      headings.push(node);
      node.tabIndex=-1;
      const slug=node.textContent.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu,"").replace(/\s+/g,"-");
      let key=slug, index=0;
      while (labels.has(key)) key=slug+"-"+(++index);
      labels.set(key,node);
    }
    const position=node=>node.getBoundingClientRect().top-bar.getBoundingClientRect().bottom;
    const current=(items,top)=>{
      let low=0,high=items.length;
      while (low<high) {
        const mid=(low+high)>>>1;
        if (position(items[mid])<=top) low=mid+1;
        else high=mid;
      }
      return items[Math.max(0,low-1)];
    };
    const outline=make("select"), filter=make("input");
    outline.setAttribute("aria-label","Document headings");
    filter.setAttribute("aria-label","Filter headings");
    filter.placeholder="Filter headings";
    filter.type="search";
    filter.size=14;
    filter.hidden=true;
    const searchOutline=button("Outline",()=>{
      filter.hidden=!filter.hidden;
      if (!filter.hidden) filter.focus();
      else {filter.value="";filter.oninput();}
    });
    const selectHeading=()=>{
      const heading=headings[Number(outline.value)];
      if (heading) reveal(heading);
    };
    filter.oninput=()=>{
      const term=filter.value.toLowerCase();
      outline.replaceChildren();
      headings.forEach((node,i)=>{
        if (node.textContent.toLowerCase().includes(term))
          outline.add(new Option(node.tagName+" · "+node.textContent,String(i)));
      });
      outline.disabled=!outline.length;
      if (term && !outline.length) status.textContent="No matching headings";
      else status.textContent="";
    };
    filter.onkeydown=event=>{
      if (event.key!=="Enter" || outline.disabled) return;
      event.preventDefault();
      const selected=outline.value;
      filter.value="";
      filter.oninput();
      filter.hidden=true;
      outline.value=selected;
      selectHeading();
      outline.focus({preventScroll:true});
    };
    outline.onchange=selectHeading;
    if (headings.length) {
      filter.oninput();
      bar.append(searchOutline,filter,outline);
      container.onscroll=()=>{
        if (filter.hidden && document.activeElement!==outline)
          outline.value=String(headings.indexOf(current(headings,9)));
      };
    }
    const find=make("div","","document-find"), field=make("input"), count=make("span");
    let results=[], match=0;
    field.setAttribute("aria-label","Find displayed text");
    field.placeholder="Find displayed text";
    field.type="search";
    const showMatch=step=>{
      marked?.removeAttribute("data-reading-match");
      match=results.length ? (match+step+results.length)%results.length : 0;
      marked=results[match];
      if (marked) {
        marked.dataset.readingMatch="";
        count.textContent=(match+1)+" of "+results.length+" · Source line "+span(marked).start;
        reveal(marked);
      } else count.textContent=field.value?"No displayed matches":"";
      open.disabled=!marked;
    };
    const open=button("Show source",()=>{if (marked) toSource({...span(marked),select:true});});
    const closeFind=()=>{
      find.hidden=true;
      marked?.removeAttribute("data-reading-match");
      marked=undefined;
      container.focus({preventScroll:true});
    };
    field.oninput=()=>{
      const term=field.value.toLowerCase();
      results=term ? visible.filter(node=>node.textContent.toLowerCase().includes(term)) : [];
      match=0;
      showMatch(0);
    };
    field.onkeydown=event=>{
      if (event.key==="Enter") {event.preventDefault();showMatch(event.shiftKey?-1:1);}
      if (event.key==="Escape") {event.stopPropagation();event.preventDefault();closeFind();}
    };
    find.hidden=true;
    find.append(field,count,button("Previous",()=>showMatch(-1)),button("Next",()=>showMatch(1)));
    if (onModeChange) find.append(open);
    if (actions.searchSource) find.append(button("Search source",actions.searchSource));
    find.append(button("Close",closeFind));
    function findDisplayed() {
      find.hidden=false;
      field.focus();
      field.select();
      field.oninput();
      return true;
    }
    container.onkeydown=event=>{
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==="f") {
        event.preventDefault();
        event.stopPropagation();
        findDisplayed();
      }
    };
    const quote=button("Quote selection",()=>{
      const chosen=passage;
      if (!chosen) return;
      toSource({...chosen,select:true});
      actions.quote(chosen.start,chosen.end);
    });
    quote.hidden=true;
    const excerpt=make("pre","","document-quote");
    excerpt.hidden=true;
    function selectionChanged() {
      const selection=getSelection();
      if (selection.isCollapsed || !selection.rangeCount || !article.contains(selection.anchorNode) || !article.contains(selection.focusNode)) {
        if (!bar.contains(document.activeElement) && document.activeElement!==sourceButton) {
          passage=undefined;
          quote.hidden=excerpt.hidden=true;
        }
        return;
      }
      const range=selection.getRangeAt(0);
      const block=node=>(node.nodeType===1?node:node.parentElement)?.closest("[data-source-start]");
      const firstBlock=block(range.startContainer), lastBlock=block(range.endContainer);
      if (!firstBlock || !lastBlock) return;
      passage={start:span(firstBlock).start,end:span(lastBlock).end,select:true};
      if (!actions.quote) return;
      quote.hidden=excerpt.hidden=false;
      quote.textContent="Quote selection · "+(passage.start===passage.end ? "line "+passage.start : "lines "+passage.start+"–"+passage.end);
      excerpt.textContent=sourceText.split(/\r\n?|\n/).slice(passage.start-first,passage.end-first+1).join("\n");
    }
    document.addEventListener("selectionchange",selectionChanged);
    bar.append(button("Find text",findDisplayed),back,status,quote,find,excerpt);
    container.append(article);
    // Keep exact scroll offsets for the same layout and persisted tabs.
    // On reflow, anchor the restored view relative to its nearest heading.
    container.scrollLeft=visit.documentLeft ?? 0;
    container.scrollTop=visit.documentTop ?? 0;
    const savedReading=visit.reading;
    if (savedReading) {
      const block=visible.find(node=>span(node).start===savedReading.line);
      // A filter can change the toolbar height even at exactly the same width.
      if (block) {
        const shift=position(block)-savedReading.offset;
        if(Math.abs(shift)>=1) container.scrollTop+=shift;
      }
    }
    return {
      reading() {
        const block=current(headings.length?headings:visible,9);
        if (block) return {line:span(block).start,offset:position(block)};
      },
      target() {
        const node=marked || current(visible,9);
        return passage || (node && {...span(node),select:!!marked});
      },
      find:findDisplayed,
      dispose:()=>document.removeEventListener("selectionchange",selectionChanged),
    };
  }
  function showSource(source) {
    viewer?.dispose?.();
    viewer=undefined;
    container.onkeydown=container.onscroll=null;
    const rendered=!!display && !source;
    container.hidden=!rendered;
    sourceButton.hidden=!display || typeof sourceText!=="string";
    sourceButton.setAttribute("aria-pressed",String(source));
    container.replaceChildren();
    if (!rendered) return;
    container.scrollTop=0;
    viewer=display.kind==="markdown" ? showMarkdown() : display.kind==="html" ? showReport() : showImage();
  }
  function toSource(span) {
    rememberPosition();
    showSource(true);
    onModeChange?.(true,span);
  }
  sourceButton.onclick=()=>{
    if (!container.hidden) return toSource(viewer?.target?.());
    showSource(false);
    onModeChange?.(false);
  };
  return {
    set(result,path,source=false,location={}) {
      visit=location;
      display=result?.display;
      name=path;
      sourceText=result?.text;
      first=result?.firstLine || 1;
      showSource(typeof sourceText==="string" && source);
    },
    rememberPosition,
    find:()=>viewer?.find?.(),
    jump({url,canReturn}) {if (display?.url===url) viewer?.jump?.(canReturn);},
    get visible() { return !container.hidden; },
  };
}

if (typeof module!=="undefined") module.exports={documentReference};
