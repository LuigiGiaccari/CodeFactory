const test = require("node:test");
const assert = require("node:assert/strict");
const {pageSelection, webAddress, viewportBounds, localPreview, annotationRegion, openConversationLink} = require("../browser.cjs");

test("conversation links default to the built-in browser and can offer a browser choice", async () => {
  const win = {isDestroyed:()=>false};
  const requests = [], opened = [];
  let choice;
  const dialog = {showMessageBox:async (owner,options) => {
    assert.equal(owner,win);
    requests.push(options.detail);
    return {response:options.buttons.indexOf(choice)};
  }};
  const shell = {openExternal:async url => opened.push(url)};
  const choose = url => openConversationLink(win,{url,choose:true},dialog,shell);
  for (const unsafe of ["file:///tmp", "https://name@example.test", "example.test", "javascript:void(0)"])
    await assert.rejects(choose(unsafe));
  assert.deepEqual(requests,[]);
  const url = "https://example.test/guide";
  assert.equal(await openConversationLink(win,{url},dialog,shell),url);
  assert.deepEqual(opened,[]);
  await openConversationLink(win,{url,external:true},dialog,shell);
  assert.deepEqual(opened.splice(0),[url]);
  assert.deepEqual(requests,[]);
  choice = "Cancel";
  assert.equal(await choose(url),undefined);
  choice = "Built-in browser";
  assert.equal(await choose(url),url);
  assert.deepEqual(opened,[]);
  choice = "Default browser";
  assert.equal(await choose(url),undefined);
  assert.deepEqual(opened,[url]);
  assert.deepEqual(requests,[url,url,url]);
});

test("annotations capture only loopback pages and integer rectangles inside the frozen preview", () => {
  for (const host of ["localhost","127.0.0.1","127.2.3.4","[::1]"])
    assert.equal(localPreview("http://"+host+":4321/demo"),true);
  for (const url of ["https://example.test","http://localhost.example","file:///tmp/site","http://user@localhost",undefined])
    assert.equal(localPreview(url),false);
  const size={width:10,height:20}, rect={x:3,y:9,width:7,height:11};
  assert.deepEqual(annotationRegion(rect,size),rect);
  for (const patch of [{x:-1},{width:0},{x:NaN},{y:0.5},{width:8},{height:12}])
    assert.throws(()=>annotationRegion({...rect,...patch},size),/area/);
});

test("a reviewed crop and caption survive draft reload and travel in one image section", async t => {
  const fs=require("node:fs/promises"), os=require("node:os"), path=require("node:path");
  const {reviewImage,turnAttachments}=await import("../../../packages/engine/attachments.js");
  const {draftAttachmentStore}=await import("../../../packages/engine/draft-attachments.js");
  const {png}=require("../../../tests/attachment-fixture.cjs");
  const home=await fs.mkdtemp(path.join(os.tmpdir(),"cf-region-"));
  t.after(()=>fs.rm(home,{recursive:true,force:true}));
  const store=draftAttachmentStore(home), caption="Viewport 400 × 900 CSS pixels at 125% zoom\nRegion (10, 4), 2 × 1 CSS pixels\nTooltip hides the label.";
  const capture={...reviewImage("Preview region.png",png,caption),captureLabel:"East pier.png"};
  await store.save("region",undefined,new Map([[require("node:crypto").randomUUID(),capture]]),new Map());
  const items=Array.from((await store.load("region")).values());
  assert.equal(items.length,1);
  assert.equal(items[0].captureLabel,"East pier.png");
  const {attachmentNames}=await import("../../editor/context-panel.mjs");
  assert.deepEqual(attachmentNames(items,true),["East pier.png"]);
  assert.deepEqual(attachmentNames(items),["Preview region.png"]);
  const turn=turnAttachments(items);
  assert.deepEqual(turn.sections,["Image: Preview region.png (2×1)\n"+caption]);
  assert.deepEqual(turnAttachments(items,{estimateOnly:true}).sections,turn.sections);
  assert.equal(turn.images[0].base64,png.toString("base64"));
});

test("the browser stages literal selected page text without editable values or page metadata", () => {
  const text = "  selected\n\t🪴 excerpt  ";
  const params = {selectionText:text, isEditable:false, formControlType:"none",
    pageURL:"https://example.org/private", linkText:"outside the selection", titleText:"private title"};
  assert.deepEqual(pageSelection(params),{text});
  for (const patch of [{isEditable:true},{formControlType:"input-password"},{formControlType:"text-area"},
      {formControlType:"select-one"},{selectionText:" \n\t"},{selectionText:null}])
    assert.equal(pageSelection({...params,...patch}),undefined);
  const limit = "🪴".repeat(16384);
  for (const invalid of ["line\u0000text","a\ud800b"])
    assert.match(pageSelection({...params,selectionText:invalid}).error,/readable/);
  assert.deepEqual(pageSelection({...params,selectionText:limit}),{text:limit});
  assert.match(pageSelection({...params,selectionText:limit+"a"}).error,/64 KiB/);
});

test("the address bar defaults to HTTPS and accepts explicit HTTP and HTTPS sites", () => {
  for (const [typed, expected] of [
    [" example.org/articles#a ", "https://example.org/articles#a"],
    ["localhost:3000/docs", "https://localhost:3000/docs"],
    ["[::1]:4500", "https://[::1]:4500/"],
    ["http://localhost:3000", "http://localhost:3000/"],
    ["HTTPS://Example.org/search?q=two+words", "https://example.org/search?q=two+words"],
  ]) assert.equal(webAddress(typed, true), expected);
  assert.equal(webAddress("example.org"), undefined);
  assert.equal(webAddress("https://example.org/somewhere"), "https://example.org/somewhere");
});

test("only web page addresses without credentials can enter browser navigation", () => {
  for (const input of ["file:///tmp/sample", "about:blank", "data:text/plain,sample", "C:\\sample",
    "https://user:pass@example.org", "user@example.org", "//example.org", "https://",
    "http://example.org\n/file", "https://example.org/" + "a".repeat(8192), {}, null]) {
    assert.equal(webAddress(input, true), undefined);
    assert.equal(webAddress(input), undefined);
  }
});

test("browser bounds account for chrome zoom and clip to the window", () => {
  const window = {getContentSize: () => [800, 600], webContents: {getZoomFactor: () => 1.25}};
  assert.deepEqual(viewportBounds({x:20, y:80, width:200, height:300}, window),
    {x:25, y:100, width:250, height:375});
  assert.deepEqual(viewportBounds({x:-10, y:400, width:210, height:150}, window),
    {x:0, y:500, width:250, height:100});
  for (const rect of [null, {x:0, y:0, width:NaN, height:20},
    {x:800, y:0, width:50, height:20}, {x:0, y:0, width:50, height:0}]) {
    assert.equal(viewportBounds(rect, window), undefined);
  }
});

test("HTTP recovery is offered only for implicit loopback HTTPS targets",()=>{
  const {httpRetry}=require("../browser.cjs");
  assert.equal(httpRetry("localhost:443/path?q=1#h"),"http://localhost:443/path?q=1#h");
  assert.equal(httpRetry("[::1]:5173"),"http://[::1]:5173/");
  for(const input of ["https://localhost:5173","http://127.0.0.1","localhost.example.org","invalid","file:///tmp"])
    assert.equal(httpRetry(input),undefined);
});
