function clipboardMenuItems(params) {
  const actions = params.isEditable ? ["cut","copy","paste","selectAll"] : ["copy"];
  return actions.map(role => ({
    role, enabled:params.editFlags["can" + role[0].toUpperCase() + role.slice(1)],
  }));
}

function webAddress(value, typed = false) {
  if (typeof value !== "string" || value.length > 8192 || /[\x00-\x1f\x7f\\]/.test(value)) return;
  let address = value.trim();
  if (!/^https?:\/\//i.test(address)) {
    if (!typed || !/^(?:localhost|[\w-]+(?:\.[\w-]+)+|\[[0-9a-f:]+\])(?::\d+)?(?:[/?#]|$)/i.test(address)) return;
    address = "https://" + address;
  }
  try {
    const url = new URL(address);
    if (url.hostname && !url.username && !url.password) return url.href;
  } catch { /* The address bar reports a validation message. */ }
}

async function openConversationLink(win, request, dialog, shell) {
  const url = webAddress(request?.url);
  if (!url) throw Error("Choose an HTTP or HTTPS link without credentials.");
  if (request.external === true) {
    await shell.openExternal(url);
    return;
  }
  if (request.choose !== true) return url;
  const {response} = await dialog.showMessageBox(win, {
    type:"question", message:"Where would you like to open this link?", detail:url,
    buttons:["Built-in browser", "Default browser", "Cancel"], defaultId:0, cancelId:2,
  });
  if (win.isDestroyed()) return;
  if (response === 0) return url;
  if (response === 1) await shell.openExternal(url);
}

function viewportBounds(rect, win, contents = win.webContents) {
  if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return;
  const [width, height] = win.getContentSize();
  const zoom = contents.getZoomFactor();
  const x = Math.max(0, Math.round(rect.x * zoom));
  const y = Math.max(0, Math.round(rect.y * zoom));
  const right = Math.min(width, Math.round((rect.x + rect.width) * zoom));
  const bottom = Math.min(height, Math.round((rect.y + rect.height) * zoom));
  if (right > x && bottom > y) return { x, y, width: right - x, height: bottom - y };
}

function pageSelection(params) {
  if (params.isEditable || (params.formControlType && params.formControlType !== "none")) return;
  const text = params.selectionText;
  if (typeof text !== "string" || !text.trim()) return;
  if (Buffer.byteLength(text) > 64 * 1024) return {error:"Choose up to 64 KiB of page text."};
  if (!text.isWellFormed() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(text)) return {error:"Choose readable page text."};
  return {text};
}

function localPreview(address) {
  const url = webAddress(address);
  if (!url) return false;
  const host = new URL(url).hostname;
  return host === "localhost" || host === "[::1]" || /^127\.(?:\d+\.){2}\d+$/.test(host);
}

function httpRetry(value) {
  const target=webAddress(value,true);
  if (!target || !localPreview(target) || /^https?:/i.test(value.trim())) return;
  // Build from the original address so an explicit :443 is not normalized away.
  return webAddress("http://"+value.trim());
}

function annotationRegion(rect, size) {
  if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger) ||
      rect.x < 0 || rect.y < 0 || rect.width < 1 || rect.height < 1 ||
      rect.x + rect.width > size.width || rect.y + rect.height > size.height)
    throw Error("Select an area within the preview.");
  return {x:rect.x, y:rect.y, width:rect.width, height:rect.height};
}

// Chromium's native Find supports case sensitivity but has no end-of-word
// boundary. Run only the whole-word search in the sandboxed page's isolated
// world. Return ordinals, never page text or references to the page.
function findWholeWord(text,matchCase,ordinal,measureOnly=false,word=true) {
  const prior=globalThis.cfWordRange;
  const selection=window.getSelection();
  if (!measureOnly) {
    if (prior && selection.rangeCount && selection.getRangeAt(0)===prior) selection.removeAllRanges();
    globalThis.cfWordRange=undefined;
  }
  if (!text || !document.body) return [0,0];
  const pattern=new RegExp(word ? "(?<![\\p{L}\\p{M}\\p{N}_])"+RegExp.escape(text)+"(?![\\p{L}\\p{M}\\p{N}_])" : RegExp.escape(text),matchCase?"gu":"giu");
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  const ignoreCase=matchCase && new RegExp(pattern.source,"giu");
  let group, content="", nodes=[], count=0, first, last, target, alternate=0;
  function flush() {
    // Match through inline formatting without joining separate paragraphs.
    let i=0;
    if (ignoreCase && !count) for (const _ of content.matchAll(ignoreCase)) alternate++;
    for (const match of content.matchAll(pattern)) {
      count++;
      while (nodes[i].end<=match.index) i++;
      const start=nodes[i], endIndex=match.index+match[0].length;
      while (nodes[i].end<endIndex) i++;
      last={start,from:match.index-start.start,end:nodes[i],to:endIndex-nodes[i].start};
      first??=last;
      if (count===ordinal) target=last;
    }
    nodes=[];
    content="";
  }
  while (walker.nextNode()) {
    const node=walker.currentNode, parent=node.parentElement;
    if (!node.length || !parent || !parent.checkVisibility({visibilityProperty:true,opacityProperty:true})) continue;
    let block=parent;
    while (block.parentElement && getComputedStyle(block).display==="inline") block=block.parentElement;
    if (block!==group) {flush();group=block;}
    nodes.push({node,start:content.length,end:content.length+node.length});
    content+=node.data;
  }
  flush();
  if (!count) return [0,0,alternate];
  if (!target) {
    ordinal=ordinal<=0 ? count : 1;
    target=ordinal===1 ? first : last;
  }
  const range=document.createRange();
  range.setStart(target.start.node,target.from);
  range.setEnd(target.end.node,target.to);
  if (measureOnly) return [ordinal,count,0,range.getBoundingClientRect().toJSON()];
  selection.removeAllRanges();
  selection.addRange(range);
  globalThis.cfWordRange=range;
  target.start.node.parentElement.scrollIntoView({block:"nearest",inline:"nearest"});
  const rect=range.getBoundingClientRect();
  if (rect.top<0 || rect.bottom>innerHeight) window.scrollBy(0,rect.top-innerHeight/2);
  return [ordinal,count,0,range.getBoundingClientRect().toJSON()];
}

function createBrowserPane(win, notify, captureSelectionTarget, openQuickFile, captureAnnotationTarget, chatContents = win.webContents) {
  const {Menu, WebContentsView, session, nativeImage} = require("electron");
  let active = true;
  let view, region, mounted = false, disposed = false;
  let url = "", title = "", error = "", notice = "", failedUrl;
  let selectionEpoch = 0, selectionMenu, snapshot, previousAnnotation;
  const savedCaptures=new Map();
  let rejected=false, popupRequest=0, gesture=0, lastPopupGesture=-1;
  let typed, popup, requestingUrl, requestingTitle, findId, findText="", findCount="", stopped=false;
  let matchCase=false, wholeWord=false, wordTicket=0, caseHits=0;
  // Match positions stay in this browser session and are never shared between history entries.
  const positions=new Map(), queries=new Map();
  const entryKey=contents=>JSON.stringify([contents.navigationHistory.getActiveIndex(),contents.getURL()]);
  const matchKey=contents=>JSON.stringify([contents.navigationHistory.getActiveIndex(),contents.getURL(),findText,matchCase,wholeWord]);
  let bookmarked, restoring, lastMatch, matchArea;
  async function wordSearch(contents,ordinal,clear=false) {
    const ticket=++wordTicket;
    const args=JSON.stringify([clear?"":findText,matchCase,ordinal]);
    try {
      const [at,total,alternate,area]=await contents.executeJavaScriptInIsolatedWorld(1002,[{code:"("+findWholeWord.toString()+")(..."+args+")"}]);
      if (ticket!==wordTicket || disposed || clear) return;
      matchArea=area;
      caseHits=Number.isSafeInteger(alternate) ? alternate : 0;
      findCount=total ? at+" of "+total : "No matches";
      lastMatch=total ? {text:findText,ordinal:at,total,matchCase,wholeWord} : undefined;
      const key=matchKey(contents);
      positions.delete(key);
      if (lastMatch) positions.set(key,lastMatch);
      if (positions.size>40) positions.delete(positions.keys().next().value);
    } catch {
      if (ticket!==wordTicket || disposed || clear) return;
      findCount="Find unavailable";
    }
    restoring=undefined;
    report();
  }
  function clearFind() {
    if (wholeWord && view) void wordSearch(view.webContents,0,true);
    restoring=lastMatch=matchArea=undefined;
    findId=undefined;
    findText=findCount="";
    caseHits=0;
    view?.webContents.stopFindInPage("clearSelection");
  }

  function invalidateSelection() {
    ++selectionEpoch;
    if (selectionMenu && !win.isDestroyed()) selectionMenu.closePopup(win);
    selectionMenu = undefined;
  }

  function report() {
    if (disposed || win.isDestroyed()) return;
    const contents = view?.webContents;
    const history = contents?.navigationHistory;
    notify({url, title, error, notice, popup, popupRequest, requestingTitle, requestingUrl, rejected, findCount,findText,caseHits,
      retry:failedUrl && webAddress(typed,true)===failedUrl ? httpRetry(typed) : undefined, loading: !!contents?.isLoadingMainFrame(),
      canAnnotate:localPreview(contents?.getURL()) && !failedUrl && !contents.isLoadingMainFrame(),
      canGoBack: !!history?.canGoBack(), canGoForward: !!history?.canGoForward()});
  }
  function fail(message) { error = message; notice = ""; report(); }

  function layout() {
    if (!view || win.isDestroyed()) return;
    const bounds = active && viewportBounds(region,win,chatContents);
    if (bounds) {
      view.setBounds(bounds);
      if (!mounted) win.contentView.addChildView(view);
      mounted = true;
    } else if (mounted) {
      invalidateSelection();
      win.contentView.removeChildView(view);
      mounted = false;
    }
  }

  function prepare() {
    if (view) return view.webContents;
    const isolated = session.fromPartition("codefactory-browser-" + chatContents.id, {cache:false});
    isolated.setPermissionCheckHandler(() => false);
    isolated.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
    isolated.setDevicePermissionHandler(() => false);
    isolated.setDisplayMediaRequestHandler((_request, respond) => respond({}));
    view = new WebContentsView({webPreferences: {
      session: isolated, sandbox:true, contextIsolation:true, nodeIntegration:false,
      webSecurity:true, webviewTag:false, navigateOnDragDrop:false, disableDialogs:true,
    }});
    const contents = view.webContents;
    contents.on("found-in-page", (_event,result)=>{
      if (result.requestId!==findId) return;
      if (result.selectionArea?.width) matchArea=result.selectionArea;
      // Chromium can send a final 0/0 for the same request just before returning
      // the reloaded document's matches. It must not consume the saved ordinal.
      if (restoring && !result.matches) {
        findCount="No matches";
        report();
        return;
      }
      if (restoring && result.matches) {
        if (!result.finalUpdate) return;
        const {activeMatchOrdinal:at,matches}=result;
        const distance=(restoring.ordinal-at+matches)%matches;
        if (restoring.total===matches && at>0 && distance && restoring.steps-- > 0) {
          findId=contents.findInPage(findText,{forward:distance<=matches/2,findNext:false,matchCase});
          return;
        }
      }
      if (result.finalUpdate) {
        if (restoring && restoring.total!==result.matches) notice="Match count changed. Find restarted.";
        restoring=undefined;
        lastMatch=result.matches ? {text:findText,ordinal:result.activeMatchOrdinal,total:result.matches,matchCase,wholeWord} : undefined;
        const key=matchKey(contents);
        positions.delete(key);
        if (lastMatch) positions.set(key,lastMatch);
        if (positions.size>40) positions.delete(positions.keys().next().value);
      }
      findCount=result.matches ? result.activeMatchOrdinal+" of "+result.matches : "No matches";
      report();
    });
    contents.on("before-mouse-event", (_event,input)=>{
      if (input.type==="mouseDown") gesture++;
    });
    contents.on("before-input-event", (event,input) => {
      if (input.type==="keyDown" && !input.isAutoRepeat) gesture++;
      if (mounted && input.type==="keyDown" && input.key.toLowerCase()==="f" &&
          input.control && !input.alt && !input.shift && !input.meta) {
        event.preventDefault();
        chatContents.focus();
        notify({openPageFind:true});
        return;
      }
      if (mounted && openQuickFile && input.type === "keyDown" && input.key.toLowerCase() === "p" &&
          input.control && !input.alt && !input.shift && !input.meta) {
        event.preventDefault();
        chatContents.focus();
        openQuickFile();
      }
    });
    contents.on("context-menu", (event, params) => {
      invalidateSelection();
      const selected = pageSelection(params);
      if (!mounted || (!selected && !params.isEditable && !params.selectionText)) return;
      const frame = params.frame, epoch = selectionEpoch;
      if (!frame || frame.isDestroyed() || frame.detached) return;
      const attach = selected && captureSelectionTarget?.();
      const items = clipboardMenuItems(params);
      if (selected && captureSelectionTarget) items.push({type:"separator"}, {
        id:"add-browser-selection", label:"Add selection to conversation", enabled:!!attach,
        click:async () => {
          if (epoch !== selectionEpoch || !mounted || disposed || win.isDestroyed() || frame.isDestroyed() || frame.detached || !attach) return;
          ++selectionEpoch;
          if (selected.error) return fail(selected.error);
          try {
            await attach(selected.text);
            if (!disposed && !win.isDestroyed()) {
              error = ""; notice = "Selection added to this conversation."; report();
            }
          }
          catch (cause) { fail(cause.message || "Could not attach the selected text."); }
        },
      });
      const menu = Menu.buildFromTemplate(items);
      event.preventDefault();
      selectionMenu = menu;
      menu.popup({window:win,callback:() => {if (selectionMenu === menu) selectionMenu = undefined;}});
    });
    isolated.on("will-download", blockDownload);
    contents.once("destroyed", () => {
      isolated.removeListener("will-download", blockDownload);
      void isolated.clearStorageData().catch(() => {});
    });
    contents.on("select-client-certificate", (event, _url, _certificates, respond) => {
      event.preventDefault();
      respond();
    });
    contents.setWindowOpenHandler(({url}) => {
      // Only a new interaction may revive a dismissed request. State
      // notifications and repeated scripted opens retain the same number.
      if (lastPopupGesture!==gesture || !popup) popupRequest++;
      lastPopupGesture=gesture;
      popup=webAddress(url);
      requestingUrl=webAddress(contents.getURL());
      requestingTitle=contents.getTitle().slice(0,256);
      fail(popup ? "This link requested a new window." : "This pane only opens HTTP and HTTPS links without credentials.");
      return {action:"deny"};
    });
    const checkNavigation = event => {
      if (!webAddress(event.url)) {
        event.preventDefault();
        if (event.isMainFrame) fail("This pane opens HTTP and HTTPS web pages.");
      }
    };
    contents.on("will-frame-navigate", checkNavigation);
    contents.on("will-redirect", checkNavigation);
    contents.on("did-start-navigation", event => {
      invalidateSelection();
      const target = event.isMainFrame && webAddress(event.url);
      if (target) {
        // Preserve the open query, invalidate responses from the previous page.
        wordTicket++;
        bookmarked=restoring=lastMatch=undefined;
        findId=undefined;
        findCount="";
        stopped=false;
        popup=undefined;
        rejected=false;
        url = target; error = notice = ""; failedUrl = undefined; report();
      }
    });
    const refreshFind=()=>{
      if (stopped || failedUrl || disposed) return;
      const previous=queries.get(entryKey(contents));
      if (previous!==undefined) {
        if (findText) findText=previous.text;
        ({wholeWord,matchCase}=previous);
        notify({restorePageQuery:previous.text,wholeWord,matchCase});
      }
      if (!findText) return;
      findCount="";
      const saved=positions.get(matchKey(contents));
      if (saved) restoring={...saved,steps:Math.ceil(saved.total/2)};
      if (wholeWord) return void wordSearch(contents,saved?.ordinal || 1);
      findId=contents.findInPage(findText,{forward:true,findNext:true,matchCase});
    };
    contents.on("did-finish-load",refreshFind);
    contents.on("did-navigate", (_event, target) => {
      if (webAddress(target)) {url = target; title = contents.getTitle(); report();}
    });
    contents.on("did-navigate-in-page", (_event, target, main) => {
      invalidateSelection();
      if (main && webAddress(target)) {url = target; refreshFind(); report();}
    });
    contents.on("page-title-updated", (_event, value) => {title = value.slice(0, 256); report();});
    contents.on("did-start-loading", report);
    contents.on("did-stop-loading", report);
    contents.on("did-fail-load", (_event, code, _description, target, main) => {
      if (main && !stopped && code !== -3 && webAddress(target)) loadFailed(target);
    });
    contents.on("render-process-gone", () => {invalidateSelection(); loadFailed(url);});
    layout();
    return contents;
  }
  function blockDownload(event) {
    event.preventDefault();
    fail("Downloads are disabled in this pane.");
  }
  function loadFailed(target) {
    url = failedUrl = target;
    title = "";
    fail("Page could not be loaded. Check the address and connection, then reload.");
  }
  function navigate(value) {
    const target = webAddress(value, true);
    typed=value;
    popup=undefined;
    stopped=false;
    rejected=!target;
    if (!target) {fail("Enter an HTTP or HTTPS web address without a username or password."); return;}
    const contents = prepare();
    url = target; title = ""; error = notice = ""; failedUrl = undefined;
    report();
    contents.loadURL(target).catch(reason => {
      if (!disposed && !stopped && url === target && reason.code !== "ERR_ABORTED" && reason.errno !== -3) loadFailed(target);
    });
  }
  function handle(message) {
    if (disposed || win.isDestroyed()) return;
    const contents = view?.webContents;
    switch (message?.action) {
      case "state": report(); break;
      case "layout": region = message.bounds; layout(); break;
      case "hide": region = undefined; layout(); break;
      case "navigate": navigate(message.url); break;
      case "restoreAddress":
        if (rejected) {rejected=false;error="";report();}
        break;
      case "stop":
        if (contents?.isLoadingMainFrame()) {
          stopped=true;
          contents.stop();
          notice="Loading stopped.";
          report();
        }
        break;
      case "find": {
        if (!mounted || typeof message.text!=="string" || message.text.length>512) break;
        const reset=message.text!==findText || !!message.matchCase!==matchCase || !!message.wholeWord!==wholeWord;
        if (reset) clearFind();
        matchCase=message.matchCase===true;
        wholeWord=message.wholeWord===true;
        restoring=bookmarked?.text===message.text && bookmarked.matchCase===matchCase && bookmarked.wholeWord===wholeWord ?
          {...bookmarked,steps:Math.ceil(bookmarked.total/2)} : undefined;
        bookmarked=undefined;
        const key=entryKey(contents);
        queries.delete(key);
        queries.set(key,{text:message.text,matchCase,wholeWord});
        if (queries.size>40) queries.delete(queries.keys().next().value);
        if (!message.text) {clearFind(); report(); break;}
        matchArea=undefined;
        findText=message.text;
        if (wholeWord) {
          const ordinal=restoring?.ordinal ?? (lastMatch ? lastMatch.ordinal+(message.forward===false ? -1 : 1) : 1);
          void wordSearch(contents,ordinal);
        } else findId=contents.findInPage(findText,{forward:message.forward!==false,findNext:reset,matchCase});
        break;
      }
      case "closeFind":
        bookmarked=lastMatch;
        clearFind();
        if (mounted) contents.focus();
        report();
        break;
      case "back": if (contents?.navigationHistory.canGoBack()) contents.navigationHistory.goBack(); break;
      case "forward": if (contents?.navigationHistory.canGoForward()) contents.navigationHistory.goForward(); break;
      case "reload": if (failedUrl) navigate(failedUrl); else contents?.reload(); break;
    }
  }
  async function annotate(request) {
    if (disposed || win.isDestroyed()) throw Error("The browser is closed.");
    if (request?.action==="forget") {
      previousAnnotation=snapshot=undefined;
      savedCaptures.clear();
      return;
    }
    if (request?.action==="activate") {
      const entry=savedCaptures.get(request.id);
      if (!entry || entry.token!==request.token || entry.saving || snapshot?.saving) throw Error("Select the preview area again.");
      snapshot=entry;
      previousAnnotation=undefined;
      return;
    }
    if (request?.action === "begin") {
      const contents = view?.webContents;
      if (!mounted || !localPreview(contents?.getURL()) || failedUrl || contents.isLoadingMainFrame())
        throw Error("Open a local preview before selecting an area.");
      const attach = captureAnnotationTarget?.();
      if (!attach) throw Error("Choose an idle workspace conversation to add a comment.");
      // Find and the loading indicator both resize the native page view.
      // Let layout settle, retry once if its size changed, never cross navigation.
      const epoch=selectionEpoch, page=contents.getURL();
      const ensurePage=()=>{
        if (disposed || !mounted || epoch!==selectionEpoch || contents.isDestroyed() ||
            contents.getURL()!==page || contents.isLoadingMainFrame() || failedUrl)
          throw Error("The preview changed. Check the current page.");
      };
      let bounds, zoom, capture;
      for (let attempt=0;attempt<2;attempt++) {
        await new Promise(resolve=>setTimeout(resolve,140));
        ensurePage();
        bounds=view.getBounds();
        zoom=contents.getZoomFactor();
        capture=await contents.capturePage();
        ensurePage();
        const now=view.getBounds();
        if (bounds.width===now.width && bounds.height===now.height && zoom===contents.getZoomFactor()) break;
        if (attempt) throw Error("The preview is still resizing.");
      }
      if (capture.isEmpty()) throw Error("The preview is empty.");
      // Use one pixel representation for both the selector and the final crop at any display scale.
      const png = capture.toPNG();
      const image = nativeImage.createFromBuffer(png);
      const size = image.getSize(), token = require("node:crypto").randomUUID();
      const viewport = {width:Math.round(bounds.width / zoom), height:Math.round(bounds.height / zoom)};
      if (snapshot?.id) previousAnnotation=snapshot;
      snapshot = {image,size,token,attach,viewport,zoom};
      // Chromium does not consistently return a viewport rectangle for a
      // native Find. Measure the same ordinal without changing the selection.
      let area;
      if (lastMatch && lastMatch.text===findText) {
        const {ordinal,total}=lastMatch;
        const args=JSON.stringify([findText,matchCase,ordinal,true,wholeWord]);
        const measured=await contents.executeJavaScriptInIsolatedWorld(1002,
          [{code:"("+findWholeWord.toString()+")(..."+args+")"}]).catch(()=>undefined);
        ensurePage();
        area=measured?.[1]===total ? measured[3] : matchArea;
      }
      let match;
      if (area && area.width>0 && area.height>0) {
        const sx=size.width/viewport.width, sy=size.height/viewport.height;
        const x=Math.max(0,Math.floor((area.x-250)*sx)), y=Math.max(0,Math.floor((area.y-15)*sy));
        const right=Math.min(size.width,Math.ceil((area.x+area.width+28)*sx));
        const bottom=Math.min(size.height,Math.ceil((area.y+area.height+15)*sy));
        if (right>x && bottom>y && area.y+area.height>0 && area.y<viewport.height)
          match={x,y,width:right-x,height:bottom-y};
      }
      return {token, match, image:"data:image/png;base64," + png.toString("base64"), ...size};
    }
    if (!snapshot || snapshot.token !== request?.token) throw Error("Select the preview area again.");
    if (request.action === "cancel") { snapshot=request.restore ? previousAnnotation : undefined; previousAnnotation=undefined; return; }
    if (request.action !== "stage" && request.action !== "text") throw Error("Unknown annotation action.");
    const {image,size,attach,viewport,zoom} = snapshot;
    const textOnly=request.action==="text";
    const rect = annotationRegion(textOnly && !request.rect ? {x:0,y:0,...size} : request.rect,size);
    const comment = typeof request.comment === "string" && request.comment.trim();
    if (!comment || comment.length > 1000) throw Error("Add a comment of up to 1000 characters.");
    const x = Math.floor(rect.x * viewport.width / size.width), y = Math.floor(rect.y * viewport.height / size.height);
    const right = Math.ceil((rect.x + rect.width) * viewport.width / size.width);
    const bottom = Math.ceil((rect.y + rect.height) * viewport.height / size.height);
    const caption = `Viewport ${viewport.width} × ${viewport.height} CSS pixels at ${Math.round(zoom * 100)}% zoom\nRegion (${x}, ${y}), ${right-x} × ${bottom-y} CSS pixels\n${comment}`;
    if (snapshot.saving) throw Error("The annotation is already being attached.");
    const current = snapshot;
    current.saving = true;
    try {
      const bytes=textOnly ? undefined : image.crop(rect).toPNG();
      const description=textOnly && !request.rect ? comment : caption;
      const name=typeof request.name==="string" ? request.name.split(/[?#]/)[0].replace(/[<>:"|/\\*\x00-\x1f]/g," ").trim().slice(0,60) : "";
      const id=await attach(bytes,description,current.id,name?name+".png":undefined);
      if (snapshot===current) {
        previousAnnotation=snapshot=undefined;
        // Keep editing capabilities in this view only, bounded by the draft size.
        if (typeof id==="string" && !textOnly) {
          const token=require("node:crypto").randomUUID();
          snapshot={...current,saving:false,id,token};
          if (current.id) savedCaptures.delete(current.id);
          savedCaptures.set(id,snapshot);
          if (savedCaptures.size>8) savedCaptures.delete(savedCaptures.keys().next().value);
          return {id,token};
        }
      }
    } finally { current.saving = false; }
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    savedCaptures.clear();
    previousAnnotation=snapshot=undefined;
    invalidateSelection();
    region = undefined;
    layout();
    if (view && !view.webContents.isDestroyed()) view.webContents.close({waitForBeforeUnload:false});
  }
  return {handle, annotate, dispose, setActive(value) { active = value; layout(); }};
}

module.exports = {httpRetry, clipboardMenuItems, createBrowserPane, openConversationLink, pageSelection, webAddress, viewportBounds, localPreview, annotationRegion};
