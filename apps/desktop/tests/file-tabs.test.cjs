const assert = require("node:assert/strict");
const {test} = require("node:test");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(require.resolve("../media/file-tabs.js"),"utf8");

test("Compound file endings survive tree and tab truncation",()=>{
  const extension=vm.runInNewContext(source+"\nfileExtension");
  for (const suffix of [".test.ts",".spec.mjs",".d.ts",".tar.gz",".json"]) {
    assert.equal(extension("reconcile-invoices"+suffix)[0],suffix);
  }
  for (const name of [".gitignore","README","README."]) assert.equal(extension(name),undefined);
});

function openWindow(storage,comparison) {
  const document = {createElement:()=>({
    dataset:{}, children:[], setAttribute(name,value) { this[name]=value; },
    append(child) { child.parentElement=this; this.children.push(child); this.textContent=(this.textContent || "")+(child.textContent || ""); },
    click() { this.onclick(); },
    replaceChildren(...children) { this.children=children; },
    moveBefore(child) { child.remove(); this.append(child); },
    remove() {
      const siblings=this.parentElement?.children;
      if (siblings) siblings.splice(siblings.indexOf(this),1);
      this.parentElement=null;
    },
    contains(node) { return this===node || this.children.some(child=>child.contains?.(node)); },
    focus() { document.activeElement=this; }
  })};
  const strip=document.createElement(), pin=document.createElement(), opened=[];
  Object.defineProperty(strip,"tabs",{get:()=>strip.children.map(group=>group.children[0])});
  const readerFilename=document.createElement(), readerFolder=document.createElement();
  const readerIdentity=document.createElement(), readerFullPath=document.createElement();
  readerFolder.parentElement={clientWidth:100,get scrollWidth() { return readerFolder.textContent.length; }};
  const glyph={content:{cloneNode:()=>({})}};
  const switcher=document.createElement();
  strip.querySelector=selector=>selector==='[aria-selected="true"]' && strip.tabs.find(tab=>tab["aria-selected"]==="true");
  const controls={sideFileTabs:strip,sideFileSwitcher:switcher,sidePinFile:pin,sideTabPin:glyph,
    sidePreviewActions:document.createElement(),sideCloseFile:document.createElement(),
    sideFileWorkspace:{dataset:{primaryLabel:"ledger"},textContent:"secondary tree"},readerFilename,readerFolder,
    readerIdentity,readerFullPath,sidePreviewHeader:document.createElement()};
  class ResizeObserver {
    constructor(resize) { this.resize=resize; }
    observe(node) { node.resize=this.resize; }
  }
  const sidebarGlyph=symbol=>({symbol,dataset:{}});
  function Option(label,value) { this.label=label; this.value=value; }
  const createFileTabs=vm.runInNewContext(source+"\ncreateFileTabs",{document,clearTimeout,setTimeout,ResizeObserver,sidebarGlyph,Option});
  const tabs=createFileTabs(id=>controls[id],{
    getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)
  },location=>opened.push(location),comparison);
  return {tabs,strip,pin,opened,readerFilename,readerFolder,readerIdentity,readerFullPath,switcher};
}

test("file icons use the filename, preserve test suffixes and fall back to a plain page",()=>{
  const {tabs,strip}=openWindow(new Map());
  tabs.scope("workspace");
  for (const [path,kind] of [
    ["src/model.ts","code"],["src\\model.TEST.ts","test"],["src/model.spec.cjs","test"],
    ["test_service.py","test"],["checks_test.go","test"],["contest.go","code"],["src/app.test.js/foo.js","code"],
    ["package.json","config"],[".env.local","config"],["build.config.ts","config"],["README.md","docs"],
    ["CONTRIBUTING","docs"],["docs/notes.xyz","file"],[".gitignore","file"]
  ]) {
    tabs.show({path});
    const icon=strip.tabs[0].children[0];
    assert.equal(icon.dataset.fileIcon,kind,path);
    assert.equal(icon.symbol,kind==="file" ? "icon-file" : "icon-file-"+kind);
  }
});

test("reader drops whole folders as space shrinks and restores them on resize",()=>{
  const {tabs,readerFolder,readerIdentity,readerFullPath,readerFilename}=openWindow(new Map());
  tabs.scope("workspace");
  tabs.show({path:"payments/src/reconcile.ts",repositoryLabel:"ledger-service"});
  const clip=readerFolder.parentElement;
  for (const [width,visible] of [[15,"… / src"],[3,"…"],[100,"ledger-service / payments / src"]]) {
    clip.clientWidth=width;
    readerIdentity.resize();
    assert.equal(readerFolder.textContent,visible);
    assert.equal(readerFilename.textContent,"reconcile.ts");
    assert.equal(readerFullPath.textContent,"ledger-service / payments/src/reconcile.ts");
  }
});

test("pins reopen in their own workspace with selection and page metadata, reading content on activation",()=>{
  const storage=new Map(), first=openWindow(storage);
  first.tabs.scope("main");
  const location={path:"src/keep.js",revision:"1",atLine:140,page:{startLine:129,endLine:256,revision:"1"},
    start:12,end:27,direction:"backward",top:115,left:20,pagePositions:new Map([[1,{top:75}]]),
    text:"this file content must never enter pin storage"};
  first.tabs.show(location);
  assert.equal(first.readerFilename.textContent,"keep.js");
  assert.equal(first.readerFolder.textContent,"ledger / src");
  first.tabs.setVisible(false);
  assert.equal(first.strip.tabs[0]["aria-selected"],"false");
  assert.equal(first.strip.hidden,false);
  first.tabs.setVisible(true);
  assert.equal(first.strip.tabs[0]["aria-selected"],"true");
  first.pin.onclick();
  first.tabs.show({path:"scratch.txt",revision:"2"});
  first.tabs.show({path:"another.txt",revision:"3"});
  assert.deepEqual(first.strip.tabs.map(tab=>tab.dataset.path),["src/keep.js","another.txt"]);
  first.tabs.scope("other");
  assert.equal(first.strip.hidden,true);
  assert.ok(![...storage.values()].join("").includes(location.text));
  const restored=openWindow(storage);
  restored.tabs.scope("main");
  assert.equal(restored.opened.length,0);
  assert.deepEqual(restored.strip.tabs.map(tab=>tab.dataset.path),["src/keep.js"]);
  restored.strip.tabs[0].onclick();
  const saved=restored.opened[0];
  assert.equal(saved.page.startLine,129);
  assert.equal(saved.pagePositions.get(1).top,75);
  assert.deepEqual([saved.start,saved.end,saved.direction,saved.top,saved.left],[12,27,"backward",115,20]);
});

test("a side preview keeps the central file tab until the reader moves it to the center",()=>{
  const {tabs,strip,readerFilename}=openWindow(new Map());
  tabs.scope("workspace");
  tabs.show({path:"draft.txt"});
  tabs.setVisible(false);
  tabs.show({path:"guide.md"},false);
  tabs.show({path:"guide.md",revision:"2"},false);
  assert.equal(readerFilename.textContent,"guide.md");
  assert.deepEqual(strip.tabs.map(tab=>tab.dataset.path),["draft.txt"]);
  tabs.openCurrentTab();
  tabs.setVisible(true);
  assert.deepEqual(strip.tabs.map(tab=>tab.dataset.path),["guide.md"]);
  assert.equal(strip.tabs[0]["aria-selected"],"true");
});

test("pins with the same relative path respect each chat's repository selection",()=>{
  const {tabs,strip,pin,opened,readerFilename,readerFolder}=openWindow(new Map());
  tabs.scope("workspace");
  tabs.roots(["other"]);
  const primary={path:"README.md",repository:"",repositoryLabel:"app",revision:"a"};
  const secondary={path:primary.path,repository:"other",repositoryLabel:"library",revision:"b"};
  for (const file of [primary,secondary]) {
    tabs.show(file);
    assert.equal(readerFilename.textContent,"README.md");
    assert.equal(readerFolder.textContent,file.repositoryLabel);
    pin.onclick();
  }
  assert.deepEqual(strip.tabs.map(tab=>tab.textContent),["app / README.md","library / README.md"]);
  tabs.show(undefined);
  tabs.roots([]);
  assert.equal(strip.tabs.length,1);
  strip.tabs[0].onclick();
  assert.equal(opened.at(-1),primary);
  tabs.roots(["other"]);
  strip.tabs[1].onclick();
  assert.equal(opened.at(-1),secondary);
  tabs.show(primary);
  pin.onclick();
  tabs.show(secondary);
  assert.equal(tabs.close(),primary);
  tabs.show(primary);
  assert.equal(tabs.close(),undefined);
  assert.equal(strip.hidden,true);
});

test("comparison offers only other pinned files within the current chat's read scope",()=>{
  let active,pins;
  const {tabs,pin}=openWindow(new Map(),{update(file,available) { active=file; pins=[...available]; }});
  tabs.scope("workspace");
  tabs.roots(["other"]);
  const primary={path:"config.json",revision:"a"};
  const secondary={path:primary.path,repository:"other",revision:"b"};
  tabs.show(primary);
  pin.onclick();
  assert.deepEqual(pins,[]);
  tabs.show(secondary);
  assert.equal(active,secondary);
  assert.deepEqual(pins,[primary]);
  pin.onclick();
  tabs.show(primary);
  assert.deepEqual(pins,[secondary]);
  tabs.roots([]);
  assert.deepEqual(pins,[]);
  tabs.show({path:"loading.txt"});
  assert.equal(active,undefined);
  tabs.scope("another");
  assert.deepEqual(pins,[]);
});

test("file tabs keep compound extensions separate from the shrinking stem",()=>{
  const {tabs,strip}=openWindow(new Map());
  tabs.scope("workspace");
  for (const ending of [".ts",".test.ts",".spec.js",".d.ts",".tar.gz"]) {
    const path="src/reconcile-invoices"+ending;
    tabs.show({path});
    const tab=strip.tabs[0];
    assert.deepEqual(tab.children.at(-1).children.map(node=>node.textContent),["reconcile-invoices",ending]);
    assert.equal(tab["aria-label"],"Preview · "+path);
    assert.equal(tab.title,path+" (preview)");
  }
  tabs.show({path:".env"});
  assert.equal(strip.tabs[0].textContent,".env");
});

test("similar file tabs keep the distinguishing part of their stem with the extension",()=>{
  const {tabs,strip,pin}=openWindow(new Map());
  tabs.scope("workspace");
  for (const suffix of ["east","west"]) {
    tabs.show({path:"src/reconciliation-"+suffix+".ts",revision:"1"});
    pin.onclick();
  }
  assert.deepEqual(strip.tabs.map(tab=>tab.children.at(-1).children.at(-1).textContent),["ast.ts","est.ts"]);
});

test("duplicate file tabs start with their shortest distinguishing parent suffix",()=>{
  const {tabs,strip,pin}=openWindow(new Map());
  tabs.scope("workspace");
  const base="packages/ledger/src/integrations/";
  for (const folder of ["stripe/common","adyen/common","checkout"]) {
    tabs.show({path:base+folder+"/reconciliation.ts",revision:"1"});
    pin.onclick();
  }
  assert.deepEqual(strip.tabs.map(tab=>tab.textContent),[
    "stripe / common / reconciliation.ts","adyen / common / reconciliation.ts","checkout / reconciliation.ts",
  ]);
  for (const tab of strip.tabs) assert.equal(tab["aria-label"],"Pinned · "+tab.dataset.path);
});

test("a narrow tab bar keeps the file actions and offers all full paths in a switcher",()=>{
  const {tabs,strip,pin,opened,switcher}=openWindow(new Map());
  strip.clientWidth=strip.scrollWidth=285;
  switcher.offsetWidth=70;
  tabs.scope("workspace");
  tabs.setVisible(true);
  for (const path of ["harbor/config.js","hill/config.js","summary.txt"]) {
    tabs.show({path,revision:"1"});
    pin.onclick();
  }
  assert.equal(switcher.hidden,false);
  assert.deepEqual(strip.children.map(group=>group.hidden),[true,true,false]);
  assert.ok(strip.children.at(-1).contains(pin));
  assert.match(switcher.children[1].label,/harbor\/config.js/);
  assert.match(switcher.children[2].label,/hill\/config.js/);
  switcher.value="1";
  switcher.onchange();
  assert.equal(opened[0].path,"hill/config.js");
});

test("Middle words remain visible when file stems have the same suffix",()=>{
  const label=vm.runInNewContext(source+"\ndistinctiveFilename");
  const names=["monday","tuesday","wednesday"].map(day=>"long-shared-prefix-"+day+"-team.md");
  assert.deepEqual(names.map(name=>label(name,names)),["monday.md","tuesday.md","wednesday.md"]);
});
