const assert = require("node:assert/strict");
const {once} = require("node:events");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");

const code = 'const pick = "salmon";\r\n\treturn pick;';
const phrase = "orchid and violet";
const removed = "REMOVE_THIS_FRAGMENT";
const fileMarker = "UNSELECTED_SOURCE_SENTINEL", pageMarker = "UNSELECTED_PAGE_SENTINEL";
const prompt = "Discuss these two selections.";

async function attachCode(page, excerpt, action = "#sideAddSelection", changed = false) {
  const preview=page.locator("#sideFilePreview");
  if (!await preview.isVisible()) await page.locator('#sideFileTabs [data-path="src/selections.js"]').click();
  await page.locator("#sideSearchCurrentFile").waitFor();
  await preview.focus();
  await preview.evaluate((element,text)=>{
    const start=element.value.indexOf(text);
    if (start<0) throw Error("The requested excerpt is missing from the preview.");
    element.setSelectionRange(start,start+text.length,"backward");
  },excerpt.replaceAll("\r\n","\n"));
  await page.locator(action).click();
  if (changed) {
    const warning=page.locator("#sideSelectionStatus");
    await warning.getByRole("button",{name:"Reload and reselect"}).waitFor();
    assert.equal(await page.locator("#attachment .attachment-open").count(),0);
    await warning.getByRole("button",{name:"Attach saved snapshot"}).click();
  }
  await page.locator("#attachment .attachment-open").waitFor();
}

async function selectWebPhrase(app,url,elementId) {
  // Use Chromium's own right-click selectionText. Only the OS menu picker is
  // replaced so the portable test can choose the command without a global click.
  return app.evaluate(async ({BrowserWindow,Menu,webContents},{url,elementId})=>{
    const guest=webContents.getAllWebContents().find(contents=>contents.getURL()===url);
    if (!guest) throw Error("The embedded browser has not loaded the fixture.");
    guest.focus();
    const point=await guest.executeJavaScript(`(() => {
      const frame=document.querySelector("iframe");
      const doc=frame.contentDocument, span=doc.getElementById(${JSON.stringify(elementId)});
      span.scrollIntoView({block:"start",inline:"start"});
      const range=doc.createRange();
      range.selectNodeContents(span);
      const selection=doc.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      const first=range.cloneRange();
      first.setEnd(span.firstChild,1);
      const r=first.getBoundingClientRect(), f=frame.getBoundingClientRect();
      return {x:Math.round(f.left+frame.clientLeft+r.left+r.width/2),
              y:Math.round(f.top+frame.clientTop+r.top+r.height/2)};
    })()`);
    const show=Menu.prototype.popup;
    let timer,observed;
    const inspect=(_event,params)=>{observed=params.selectionText;};
    guest.prependOnceListener("context-menu",inspect);
    try {
      return await new Promise((resolve,reject)=>{
        timer=setTimeout(()=>reject(Error("The Add selection native action was unavailable. Chromium selection length: "+observed?.length)),8000);
        Menu.prototype.popup=function(options) {
          const item=this.getMenuItemById("add-browser-selection");
          if (!item || !item.enabled || item.label!=="Add selection to conversation")
            return reject(Error("The selection command is missing from the native browser menu."));
          Promise.resolve(item.click(item,options?.window || BrowserWindow.getFocusedWindow(),{}))
            .then(()=>resolve(observed),reject);
        };
        for (const type of ["mouseDown","mouseUp"]) guest.sendInputEvent({type,...point,button:"right",clickCount:1});
      });
    } finally {
      clearTimeout(timer);
      guest.removeListener("context-menu",inspect);
      Menu.prototype.popup=show;
    }
  },{url,elementId});
}

async function checkStalePreview(page) {
  // Replay a delayed click after a different file has replaced the nonce. The
  // workspace and conversation still match, so only the preview is stale.
  const stale=await page.evaluate(async ()=>{
    const api=window.codefactory;
    const scope=await new Promise(resolve=>{
      let workspaceKey;
      api.onMessage(message=>{
        if (message.type==="location") workspaceKey=message.workspaceKey;
        if (message.type==="ready") resolve({workspaceKey,conversationKey:message.conversationKey});
      });
      api.postMessage({type:"ready"});
    });
    const {previewId}=await api.files({action:"preview",path:"src/selections.js",workspaceKey:scope.workspaceKey});
    return {...scope,previewId,start:0,end:2};
  });
  await page.locator('#sideTree [data-path="src/example.js"]').click();
  await page.waitForFunction(()=>document.querySelector("#sideFilePreview").value.includes("sidebarFixture"));
  await assert.rejects(page.evaluate(request=>window.codefactory.addFileSelection(request),stale),/preview/i);
  assert.equal(await page.locator("#attachmentChips").isVisible(),false);
}

module.exports = async function verifySelections(app,page,workspace,requests) {
  await require("./attachment-palette.cjs")(app,page,workspace);
  const before=requests.length, id=await page.locator("#sessions").inputValue();
  assert.ok(id);
  const file=path.join(workspace,"src","selections.js");
  const rule = "Keep the original return value in explanations.";
  await fs.writeFile(path.join(workspace,"src","AGENTS.md"),rule);
  const source=removed+"\r\n"+fileMarker+" "+code+" "+fileMarker+"\r\n"+("another line\r\n").repeat(50);
  await fs.writeFile(file,source);
  await page.locator('#filesPlacement input[value="both"]').evaluate(radio => radio.click());
  await page.locator("#sideFiles").click();
  await page.locator("#sideFilesRefresh").click();
  const src = page.locator('#sideTree [data-path="src"]');
  if (await src.getAttribute("aria-expanded") !== "true") await src.click();
  await page.locator('#sideTree [data-path="src/selections.js"]').waitFor();
  await checkStalePreview(page);
  await page.locator('#sideTree [data-path="src/selections.js"]').click();
  await page.waitForFunction(()=>document.querySelector("#sideFilePreview").value.includes("UNSELECTED_SOURCE_SENTINEL"));
  assert.equal(await page.locator("#sideLineNumbers").textContent(),Array.from({length:54},(_,i)=>i+1).join("\n"));
  await page.locator("#sideFilePreview").evaluate(preview=>{preview.scrollTop=preview.scrollHeight;});
  await page.waitForFunction(()=>{
    const offset=document.querySelector("#sideFilePreview").scrollTop;
    return offset>0 && Math.abs(offset-document.querySelector("#sideLineNumbers").scrollTop)<1;
  });
  await fs.writeFile(file,"NEW_DISK_CONTENT");
  await attachCode(page,removed,"#sideAddSelection",true);
  assert.equal(await page.locator("#prompt").inputValue(),"");
  await page.locator("#attachment .attachment-open").click();
  await page.waitForFunction(text=>document.querySelector("#attachmentText").textContent===text,removed);
  await fs.writeFile(file,source);
  await page.locator("#removeAttachment").click();
  await page.locator("#attachmentsDialog[open]").waitFor({state:"hidden"});
  await attachCode(page,removed,"#sideAskSelection");
  await page.waitForFunction(()=>document.activeElement===document.querySelector("#prompt") &&
    document.activeElement.value==="What do these selected lines do?");
  assert.equal(requests.length,before);
  await page.locator("#prompt").fill(prompt);
  await page.locator("#attachment .attachment-open").click();
  await page.waitForFunction(text=>document.querySelector("#attachmentText").textContent===text,removed);
  await page.locator("#removeAttachment").click();
  await page.locator("#attachmentsDialog[open]").waitFor({state:"hidden"});
  await attachCode(page,code,"#sideAskSelection");
  await page.waitForFunction(()=>document.activeElement===document.querySelector("#prompt"));
  assert.equal(await page.locator("#prompt").inputValue(),prompt);
  assert.match(await page.locator("#attachment").textContent(),/src\/selections\.js · lines 2–3/);
  await page.getByRole("button",{name:"Preview src/selections.js · lines 2–3"}).click();
  await page.waitForFunction(text=>document.querySelector("#attachmentText").textContent===text,code);
  await page.locator("#closeAttachments").click();

  const server=http.createServer((req,res)=>{
    res.writeHead(200,{"content-type":"text/html; charset=utf-8"});
    if (req.url==="/article") res.end("<p>"+pageMarker+"</p><p>Read <span id='phrase'>"+phrase+"</span> here.</p><p>"+pageMarker+"</p><span id='long'>"+"a".repeat(68000)+"</span>");
    else res.end("<title>PRIVATE_PAGE_TITLE</title><p>"+pageMarker+"</p><iframe title='Article' src='/article'></iframe>");
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const url="http://127.0.0.1:"+server.address().port+"/read?private=PRIVATE_QUERY";
  try {
    await page.locator('#browserPlacement input[value="both"]').evaluate(radio => radio.click());
  await page.locator("#sideBrowser").click();
    await page.locator("#sideAddress").fill(url);
    await page.locator("#sideGo").click();
    await page.waitForFunction(()=>document.querySelector("#sidePageTitle").textContent==="PRIVATE_PAGE_TITLE" &&
      !document.querySelector("#sideBrowserStatus").textContent);
    // Review and remove a single annotated crop before sending the two text excerpts.
    await page.locator("#annotatePreview").click();
    const canvas=page.locator("#annotationCanvas");
    await canvas.waitFor();
    const bounds=await canvas.boundingBox();
    await page.mouse.move(bounds.x+18,bounds.y+16);
    await page.mouse.down();
    await page.mouse.move(bounds.x+2,bounds.y+2);
    await page.mouse.up();
    const selection=await page.locator("#annotationRegion").textContent();
    const dimensions=/Selected (\d+) × (\d+)/.exec(selection);
    assert.ok(dimensions,selection);
    await page.locator("#annotationComment").fill("The tooltip covers this label.");
    await page.locator("#stageAnnotation").click();
    await page.getByRole("button",{name:"Preview PRIVATE_PAGE_TITLE.png",exact:true}).click();
    await page.waitForFunction(([width,height])=>{
      const crop=document.querySelector("#attachmentImage");
      return crop.complete && crop.naturalWidth===width && crop.naturalHeight===height;
    },dimensions.slice(1).map(Number));
    const caption=await page.locator("#attachmentText").textContent();
    assert.match(caption,/Viewport \d+ × \d+ CSS pixels at \d+% zoom\nRegion \(\d+, \d+\), \d+ × \d+ CSS pixels\nThe tooltip covers this label\./);
    assert.ok(!caption.includes(url));
    await page.locator("#removeAttachment").click();
    if (await page.locator("#attachmentsDialog").isVisible()) await page.locator("#closeAttachments").click();
    assert.equal(requests.length,before);
    const oversized=await selectWebPhrase(app,url,"long");
    assert.equal(oversized?.length,68000,"Chromium truncated a selected browser excerpt");
    await page.waitForFunction(()=>document.querySelector("#sideBrowserStatus").textContent.includes("64 KiB"));
    assert.equal(await selectWebPhrase(app,url,"phrase"),phrase);
    await page.getByRole("button",{name:"Preview Web selection",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector("#pendingAttachments").options.length===2);
    await page.waitForFunction(text=>document.querySelector("#attachmentText").textContent===text,phrase);
    await page.locator("#closeAttachments").click();
    assert.equal(requests.length,before);
    assert.equal(await page.locator("#sessions").inputValue(),id);
    await page.locator("#send").click();
    await page.waitForFunction(()=>!document.querySelector("#send").disabled &&
      document.querySelector("#attachment").textContent==="" && document.querySelector("#chat > article:last-child .turn-body").textContent==="sample answer");
    assert.equal(requests.length,before+1);
    const messages=requests.at(-1).messages;
    assert.ok(messages[0].content.includes(rule));
    assert.ok(messages.some(message=>message.role==="user" && message.content==="hello"));
    assert.equal(messages.at(-1).content,[prompt,"Selected code: src/selections.js:2-3\n"+code,"Attachment: Web selection\n"+phrase].join("\n\n"));
    for (const marker of [removed,fileMarker,"NEW_DISK_CONTENT",pageMarker,"PRIVATE_PAGE_TITLE","PRIVATE_QUERY",url])
      assert.ok(!JSON.stringify(requests.at(-1)).includes(marker));
    assert.equal(await page.locator("#sessions").inputValue(),id);
    await page.locator("#sideConversations").click();
    console.log("Desktop staged, reviewed and removed excerpts; only the selected source characters and browser-frame text reached the current conversation on Send.");
  } finally {
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
};
