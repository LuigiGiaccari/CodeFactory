import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { randomUUID } from "node:crypto";
import { summarizeCosts } from "../../../packages/engine/accounting.js";
import { callsCsv, usageMarkdown } from "../usage-summary.mjs";

test("filtered call reports retain ranking and scope, and exclude request data",()=>{
  const filter={model:'=1+2,"test"',failures:true,order:"tokens"};
  const snapshot={cost:{calls:1,tokens:{totalTokens:7},unknownCalls:1},inferences:[
    {index:109,model:filter.model,status:"failed",kind:"completion",durationMs:345,usage:{inputTokens:5,outputTokens:2},
      failureSummary:"HTTP 429",request:"private text",response:"private text"}
  ]};
  const csv=callsCsv(snapshot,filter), markdown=usageMarkdown(snapshot,{},filter);
  const selected={callIndex:109};
  for (const text of [callsCsv(snapshot,selected),usageMarkdown(snapshot,{},selected)]) {
    assert.match(text,/Selected call #109/);
    assert.match(text,/Failure details/);
    assert.match(text,/HTTP 429/);
    assert.doesNotMatch(text,/private text/);
  }
  assert.ok(csv.includes('109,"\'=1+2,""test""","completion","failed",345,5,,,2,7,'));
  assert.ok(csv.includes('"Matching calls",1'));
  assert.match(markdown,/\| 109 \|.*\| 345 \| 7 \|/);
  for (const text of [csv,markdown]) {
    assert.match(text,/Failed only · Most tokens/);
    assert.doesNotMatch(text,/private text/);
  }
});

test("compared calls retain outcomes and label missing data and incompatible currencies",()=>{
  const snapshot={cost:{calls:2,tokens:{},unknownCalls:0},inferences:[
    {index:180,status:"failed",durationMs:7000,cost:{amount:4,currency:"EUR"},request:"private prompt"},
    {index:32,status:"completed",durationMs:1080,cost:{amount:1,currency:"USD"},response:"private reply"}
  ]};
  const filter={comparedCalls:[180,32]};
  for (const text of [callsCsv(snapshot,filter),usageMarkdown(snapshot,{},filter)]) {
    assert.match(text,/Compared calls #180 to #32/);
    assert.match(text,/Duration change.*-5920/);
    assert.match(text,/Token change.*Unknown/);
    assert.match(text,/Cost change.*Different currencies/);
    assert.match(text,/failed[\s\S]*completed/);
    assert.doesNotMatch(text,/private/);
  }
});

const script = (await Promise.all(["context.js","actions.js","model-picker.js","act-permissions.js","mcp-settings.js","router-settings.js","insights.js","subagents.js","chat.js"].map(name=>fs.readFile(new URL("../media/"+name,import.meta.url),"utf8")))).join("\n");
const desktopPaste = await fs.readFile(new URL("../../desktop/media/compact-paste.js",import.meta.url),"utf8");
const queueScript = await fs.readFile(new URL("../../desktop/media/followup-queue.js",import.meta.url),"utf8");

// Drive the packaged chat script through the two real message interfaces.
// Hosting only the DOM operations used here lets a test deliver replies in an
// exact order, including after a user has closed one modal and opened another.
function view(client,{saved=new Map(),transcriptSource,withQueue=false,secondary=false,queueFiles}={}) {
  const elements = new Map(), sent = [];
  let active, receive;
  const get = id => {
    if (client==="editor" && (id==="pastedText" || id==="suggestionText")) return null;
    if (!elements.has(id)) elements.set(id,{
      id,replaceWith(node) { elements.set(id,node); },
      value:"",open:false,disabled:false,children:[],style:{},dataset:{},getBoundingClientRect:()=>({top:0,bottom:0}),
      before(...nodes){for (const node of nodes) if (node.id) elements.set(node.id,node);},
      after(...nodes){this.before(...nodes);},
      get firstElementChild(){return this.children[0];},
      focus(){}, reset(){}, setAttribute(name,value) { this[name]=value; }, removeAttribute(name) { delete this[name]; },
      addEventListener(name,fn){ this["on"+name]=fn; },
      showModal() { this.open=true; active=id; },
      close() { this.open=false; if (active===id) active=undefined; },
      replaceChildren(...children) { this.children=children; },
      prepend(...children) { this.children.unshift(...children); },
      append(...children) { this.children.push(...children); }, add(option) { this.children.push(option); },
      get childElementCount() {return this.children.length;},
      closest:selector=>selector==="label" ? get(id+selector) : null,
      querySelector:selector=>get(id+selector),
      querySelectorAll(selector){
        const descendants=node=>(node.children||[]).flatMap(child=>[child,...descendants(child)]);
        return descendants(this).filter(n=>selector==="[data-draft]" ? n.dataset?.draft : n.tag===selector);
      },
    });
    return elements.get(id);
  };
  if (client==="desktop") {
    for (const id of ["permissionRead","permissionEdit","permissionCommands","permissionMcp","permissionWeb","permissionConversations"])
      Object.assign(get(id),{id,type:"radio"});
  }
  get("jobFolder").setCustomValidity=function(message){this.validationMessage=message;this.validity={valid:!message};};
  get("prompt").form=get("form");
  get("prompt").maxLength=200000;
  const storage = data=>({get length(){return data.size;},key:i=>[...data.keys()][i],
    getItem:key=>data.get(key),setItem:(key,value)=>data.set(key,value),removeItem:key=>data.delete(key)});
  const transport = {secondary,queueFiles,postMessage:message=>sent.push(message),onMessage:fn=>{receive=fn;},
    getState:()=>saved.get("state"),setState:state=>saved.set("state",state)};
  const window = {codefactory:transport,addEventListener:(_event,fn)=>{receive=data=>fn({data});}};
  class ClassList extends Set {
    toggle(name,force=!this.has(name)) {
      if (force) this.add(name); else this.delete(name);
      return force;
    }
  }
  if (client==="desktop") get("routerEditor").classList=new ClassList();
  if (client==="desktop") get("resourceRows").classList=new ClassList();
  get("editConversationBudget").classList={add(){},remove(){}};
  const document = {getElementById:get,querySelector:get,dispatchEvent(){},createElement:tag=>({
    tag,
    insertRow(){const row=document.createElement("tr");this.append(row);return row;},
    insertCell(){const cell=document.createElement("td");this.append(cell);return cell;},
    toggleAttribute(name,on){if (on) this[name]=true;else delete this[name];},
    dataset:{},children:[],style:{},classList:new ClassList(), closest(){return null;}, focus(){document.activeElement=this;}, hidePopover(){},
    getBoundingClientRect:()=>({top:0,bottom:0}), setAttribute(name,value){this[name]=value;},
    setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;},
    replaceChildren(...children){this.children=children;},
    append(...children){this.children.push(...children);},prepend(...children){this.children.unshift(...children);},add(option){this.children.push(option);},
    get firstElementChild(){return this.children[0];},
    get lastElementChild(){return this.children.at(-1);},
    get options(){return this.children;},
    before(node){this.previousSibling=node;node.removed=false;},
    cloneNode(){return {...this};},remove(){this.removed=true;},
    addEventListener(name,fn){this["on"+name]=fn;},
    querySelectorAll(selector){
      return this.children.filter(node=>selector==="[data-location]" && node?.dataset?.location);
    },
    get childElementCount(){return this.children.length;},
    querySelector(selector){return this.children.find(node=>node.tag===selector || "."+node.className===selector);},
  })};
  if (transcriptSource) window.createDesktopTranscript=vm.runInNewContext(transcriptSource+"\ncreateDesktopTranscript",{
    document,sidebarGlyph:()=>document.createElement("svg"),createTranscriptFind:()=>({close(){}})
  });
  class Option { constructor(text,value) { this.text=text; this.value=value; } }
  if (withQueue) window.createDesktopFollowupQueue=vm.runInNewContext(queueScript+"\ncreateDesktopFollowupQueue",
    {document,Option,setTimeout,clearTimeout,queueMicrotask});
  vm.runInNewContext(client==="desktop" ? desktopPaste+"\n"+script : script,{window,document,Option,performance,setTimeout,clearTimeout,
    setInterval:(fn,delay)=>setInterval(fn,delay).unref(),clearInterval,localStorage:storage(saved),sessionStorage:storage(new Map()),CustomEvent,crypto:{randomUUID},
    requestAnimationFrame:callback=>setImmediate(()=>callback(performance.now())),
    markdownReply:()=>({append(){}}),showConversationPrompt:(node,text)=>{node.textContent=text;},
    ...(client==="editor" && {acquireVsCodeApi:()=>transport})});
  if (client==="desktop") receive({type:"desktopSetup",workspace:"example",profileName:"test.json"});
  const suggestion=()=>client==="desktop" ? get("suggestionText").textContent : get("prompt").placeholder;
  return {get,sent,receive,suggestion,active:()=>active,click:id=>get(id).onclick()};
}

for (const client of ["editor","desktop"]) test(client+" renders slow job refreshes without losing selection changes",t=>{
  const ui=view(client), list=ui.get("jobList");
  ui.get("jobScope").options=[{}];
  ui.click("jobs");
  t.after(()=>ui.get("jobsDialog").onclose());
  function reply({ticket},id,state,output) {
    const items=["first","second"].map(key=>({id:key,command:"node",args:[key],state:key===id ? state : "succeeded"}));
    ui.receive({type:"jobs",ticket,workspace:"project",id,items,output:{...items.find(item=>item.id===id),output}});
  }
  reply(ui.sent.at(-1),"first","running","");
  ui.click("jobRefresh");
  const refresh=ui.sent.at(-1);
  for (let i=0;i<100;i++) ui.click("jobRefresh");
  reply(refresh,"first","failed","Background check failed");
  assert.equal(ui.get("jobState").textContent,"failed");
  assert.equal(ui.get("jobOutput").textContent,"Background check failed");
  assert.equal(ui.sent.filter(m=>m.type==="jobList").length,2);

  ui.click("jobRefresh");
  const stale=ui.sent.at(-1);
  list.value="second";
  list.onchange();
  const next=ui.sent.at(-1);
  assert.equal(next.id,"second");
  reply(stale,"first","failed","Old output");
  assert.equal(list.value,"second");
  assert.equal(ui.get("jobOutput").textContent,"");
  ui.receive({type:"error",ticket:next.ticket,message:"Job unavailable"});
  ui.click("jobRefresh");
  const retry=ui.sent.at(-1);
  assert.notEqual(retry.ticket,next.ticket);
  reply(retry,"second","succeeded","Build succeeded");
  assert.equal(ui.get("jobOutput").textContent,"Build succeeded");
});

for (const client of ["editor","desktop"]) test(client+" keeps reopened Git reviews independent of the previous dialog",()=>{
  const ui=view(client), dialog=ui.get("gitReviewDialog"), run=ui.get("runGitReview"), status=ui.get("gitReviewStatus");
  function showPreview() {
    const request=ui.sent.at(-1);
    assert.equal(request.type,"gitReviewPreview");
    assert.equal(run.disabled,true);
    ui.receive({type:"gitReviewPreviewResult",ticket:request.ticket,selected:1,tokens:450,
      files:[{id:"change",scope:"unstaged",path:"test.txt",selected:true,hunks:1}],
      coverage:{reviewed:1,changes:1,hunks:1,partial:0,skipped:0}});
    assert.equal(run.disabled,false);
    if (client==="desktop") {
      assert.equal(ui.get("gitReviewSummary").textContent,"1 ready");
      assert.equal(ui.get("gitReviewAllowance").hidden,true);
      assert.equal(ui.get("gitReviewIncluded").textContent,"1 hunk · ~450 input tokens");
      assert.equal(ui.get("gitReviewDeferred").hidden,true);
    } else assert.match(ui.get("gitReviewSummary").textContent,/1 selected.*450 input tokens/);
  }
  ui.get("gitReviewScope").value="uncommitted";
  ui.click("gitReview");
  showPreview();
  ui.click("runGitReview");
  const old=ui.sent.at(-1).ticket;
  ui.click("closeGitReview");
  ui.click("gitReview");
  showPreview();
  ui.receive({type:"gitReviewResult",ticket:old,error:"Previous review failed"});
  assert.equal(status.textContent,"");
  ui.click("runGitReview");
  const current=ui.sent.at(-1).ticket;
  // A dialog's queued close event can fire after the user starts the next review.
  dialog.onclose?.();
  assert.equal(status.textContent,"Reviewing Git changes…");
  assert.equal(run.disabled,true);
  ui.receive({type:"gitReviewResult",ticket:current,model:"fixture",findings:[],
    coverage:{reviewed:1,changes:1,hunks:1,partial:0,details:[]}});
  assert.match(status.textContent,/1 of 1 file changes reviewed/);
  assert.equal(run.disabled,false);
});

test("Desktop distinguishes omitted Git hunks from deferred selected hunks",async()=>{
  const ui=view("desktop"), files=ui.get("gitReviewFiles");
  ui.get("gitReviewScope").value="uncommitted";
  ui.click("gitReview");
  const parts=Array.from({length:5},(_,index)=>({index,text:"change "+index}));
  function show(hunks) {
    ui.receive({type:"gitReviewPreviewResult",ticket:ui.sent.at(-1).ticket,selected:1,tokens:450,
      files:[{id:"file",scope:"unstaged",path:"file.js",selected:true,hunks,available:5,parts,
        stamp:"current",aloneHunks:5,aloneTokens:350,includedParts:[0,1,2,3,4].slice(0,hunks)}],
      coverage:{reviewed:1,changes:1,hunks,partial:0,skipped:0}});
  }
  show(5);
  const label=files.children[0];
  let viewParts;
  label.after=parts=>{viewParts=parts;parts.contains=()=>false;};
  label.children[4].onclick();
  show(5);
  const last=viewParts.children.at(-1).children[0];
  last.checked=false;
  last.onchange();
  await new Promise(resolve=>setTimeout(resolve,200));
  show(4);
  assert.match(viewParts.children[0].children[0].textContent,/file\.js · unstaged · 4 of 5 selected/);
  const breakdown=()=>viewParts.children[0].children[1].textContent;
  assert.match(breakdown(),/4 of 5 selected · all 4 fit · 1 omitted/);
  show(3);
  assert.match(breakdown(),/4 of 5 selected · 3 fit · 1 deferred · 1 omitted/);
  ui.click("closeGitReview");
});

test("Desktop shows one directory heading for each visible group of Git changes",()=>{
  const ui=view("desktop"), path=ui.get("gitReviewPath");
  ui.get("gitReviewScope").value="uncommitted";
  ui.click("gitReview");
  const files=["one.js","two.js","three.js","four.js"].map(id=>({
    id,path:"src/"+id,scope:"staged",selected:true,hunks:1,available:1,additions:3,deletions:1
  }));
  ui.receive({type:"gitReviewPreviewResult",ticket:ui.sent.at(-1).ticket,selected:4,tokens:450,files,
    coverage:{reviewed:4,changes:4,hunks:4,partial:0,skipped:0}});
  const visible=()=>ui.get("gitReviewFiles").children.filter(row=>!row.hidden).map(row=>row.dataset.directory);
  assert.deepEqual(visible(),["src/",undefined,undefined,undefined]);
  const first=ui.get("gitReviewFiles").children[0];
  assert.equal(first.dataset.groupLabel,"src/ · Staged · 4 of 4 selected");
  assert.ok(first.children[1].hidden);
  assert.deepEqual(first.previousSibling.children.map(node=>node.textContent),["src/ · Staged","4 of 4 selected"]);
  assert.match(first.children[4]["aria-label"],/1 hunk .*Included lines \+3 −1/);
  assert.equal(first.children[4].textContent,"");
  ui.click("gitReviewFiltersToggle");
  assert.equal(ui.get("gitReviewFiltersToggle")["aria-expanded"],"true");
  ui.get("gitReviewFilter").value="included";
  ui.get("gitReviewFilter").onchange();
  assert.equal(ui.get("gitReviewFiltersToggle").textContent,"Filters (1)");
  path.value="src/t";
  path.oninput();
  assert.deepEqual(visible(),["src/",undefined]);
  assert.equal(ui.get("gitReviewFiles").children[1].dataset.groupLabel,"src/ · Staged · 2 shown · 2 selected outside filter · 4 of 4 selected in folder");
  path.value="src/th";
  path.oninput();
  assert.deepEqual(visible(),["src/ · 1 shown · 3 selected outside filter · 4 of 4 selected in folder"]);
  assert.equal(ui.get("gitReviewFiles").children[2].children[1].hidden,false);
  ui.click("closeGitReview");
});

test("Desktop directory scope includes partial and deferred files hidden by a filter",()=>{
  const ui=view("desktop"), path=ui.get("gitReviewPath");
  ui.get("gitReviewScope").value="uncommitted";
  ui.click("gitReview");
  const files=["one.js","two.js","three.js"].map((id,i)=>({
    id,path:"src/"+id,scope:"staged",selected:true,hunks:i===2?0:1,available:i===1?2:1,reason:i?"input token limit":undefined
  }));
  ui.receive({type:"gitReviewPreviewResult",ticket:ui.sent.at(-1).ticket,selected:3,tokens:450,files,
    coverage:{reviewed:2,changes:3,hunks:2,partial:1,skipped:1}});
  const rows=ui.get("gitReviewFiles").children;
  assert.match(rows[0].dataset.groupLabel,/1 ready · 1 partial · 1 deferred/);
  assert.equal(rows[2].children.at(-1).hidden,false);
  path.value="one.js";
  path.oninput();
  assert.match(rows[0].dataset.directory,/1 shown · 2 selected outside filter · 3 of 3 selected in folder · 1 ready · 1 partial · 1 deferred/);
  assert.equal(rows[0].previousSibling.children[1].children.at(-1).className,"git-deferred");
  assert.equal(ui.get("runGitReview").textContent,"Review 2 ready patches · 1 hidden");
  assert.ok(rows.every(row=>row.children[0].checked));
  ui.click("closeGitReview");
});

test("Desktop estimates filtered Git patches without replacing the checklist or its runnable plan",()=>{
  const ui=view("desktop"), path=ui.get("gitReviewPath"),run=ui.get("runGitReview");
  ui.get("gitReviewScope").value="uncommitted";
  ui.click("gitReview");
  const show=ids=>{
    const files=["one","two","three"].map((id,i)=>({
      id,scope:i===0?"staged":"unstaged",path:i<2?"src/file.js":"notes.md",selected:ids.includes(id),hunks:ids.includes(id)?1:0
    }));
    ui.receive({type:"gitReviewPreviewResult",ticket:ui.sent.at(-1).ticket,selected:ids.length,tokens:450,files,
      coverage:{reviewed:ids.length,changes:3,hunks:ids.length,partial:0,skipped:3-ids.length}});
  };
  show(["one","two","three"]);
  assert.equal(run.textContent,"Review 3 ready patches");
  assert.match(ui.get("gitReviewOther").textContent,/3 patches in 2 files selected/);
  show(["one","two"]);
  ui.get("gitReviewFilter").value="unchecked";
  ui.get("gitReviewFilter").onchange();
  assert.equal(run.textContent,"Inspect 2 hidden");
  ui.get("gitReviewFilter").value="";
  show(["one","two","three"]);
  path.value="src/*";
  path.oninput();
  assert.match(ui.get("gitReviewMatchCount").textContent,/literal text/);
  assert.equal(run.textContent,"Inspect 3 hidden");
  path.value="src/";
  path.oninput();
  ui.click("gitReviewVisible");
  assert.equal(ui.sent.at(-1).estimateOnly,true);
  assert.deepEqual([...ui.sent.at(-1).selection],["one","two"]);
  show(["one","two"]);
  assert.match(ui.get("gitReviewSubsetText").textContent,/2 patches in 1 file/);
  assert.equal(path.value,"src/");
  assert.ok(ui.get("gitReviewFiles").children.every(row=>row.children[0].checked));
  ui.click("gitReviewUseVisible");
  assert.deepEqual([...ui.sent.at(-1).selection],["one","two"]);
  show(["one","two"]);
  assert.equal(run.textContent,"Review 2 ready patches");
  assert.match(ui.get("gitReviewOther").textContent,/2 patches in 1 file included/);
  ui.click("gitReviewRestore");
  assert.deepEqual([...ui.sent.at(-1).selection],["one","two","three"]);
  assert.equal(path.value,"src/");
});

test("Desktop can confirm only the visible Windows paths without changing the saved checklist",()=>{
  const ui=view("desktop"), get=ui.get;
  get("gitReviewScope").value="uncommitted";
  ui.click("gitReview");
  const show=ids=>{
    const files=["one","two"].map((id,i)=>({
      id,scope:"unstaged",path:i?"notes.md":"src/file.js",selected:ids.includes(id),hunks:ids.includes(id)?1:0
    }));
    ui.receive({type:"gitReviewPreviewResult",ticket:ui.sent.at(-1).ticket,selected:ids.length,tokens:ids.length*250,files,
      coverage:{reviewed:ids.length,changes:2,hunks:ids.length,partial:0,skipped:2-ids.length}});
  };
  show(["one","two"]);
  get("gitReviewPath").value="src\\file";
  get("gitReviewPath").oninput();
  assert.match(get("gitReviewMatchCount").textContent,/1 of 2 visible/);
  const original=ui.sent.at(-1).ticket;
  ui.click("runGitReview");
  const subset=ui.sent.at(-1);
  assert.equal(subset.confirmFor,original);
  assert.deepEqual([...subset.selection],["one"]);
  assert.ok(get("gitReviewConfirmVisible").disabled);
  show(["one"]);
  assert.match(get("gitReviewConfirmVisible").textContent,/1 visible patch.*250 tokens/);
  assert.match(get("gitReviewConfirm").textContent,/2 patches.*500 tokens/);
  ui.click("gitReviewConfirmVisible");
  assert.equal(ui.sent.at(-1).type,"gitReview");
  assert.equal(ui.sent.at(-1).previewTicket,subset.ticket);
  assert.ok(get("gitReviewFiles").children.every(row=>row.children[0].checked));
});

test("Desktop shows the repository and distinguishes equal worktree folder names without changing the full path",()=>{
  const ui=view("desktop"), root="D:/projects/ledger";
  const items=["east","west"].map(id=>({id,branch:"feature/"+id,workspace:"D:/tasks/"+id+"/src"}));
  ui.click("trees");
  ui.receive({type:"worktrees",workspace:root+"/src",checkoutRoot:root,items});
  assert.equal(ui.get("projectActionWorkspaceName").textContent,"ledger/src");
  assert.equal(ui.get("projectActionWorkspaceShort").textContent,"D:/…/ledger/src");
  assert.equal(ui.get("projectActionWorkspace").textContent,root+"/src");
  for (const item of items) {
    ui.get("treeList").value=item.id;
    ui.get("treeList").onchange();
    assert.equal(ui.get("treeSelectedPathName").textContent,"ledger · "+item.id+"/src");
    assert.equal(ui.get("treeSelectedPathShort").textContent,"D:/…/"+item.id+"/src");
    assert.equal(ui.get("treeSelectedPath").textContent,item.workspace);
  }
  ui.receive({type:"worktrees",workspace:"D:\\source\\products\\ledger\\app",checkoutRoot:"D:/source/products/ledger",items:[]});
  assert.equal(ui.get("projectActionWorkspaceName").textContent,"ledger · app");
  assert.equal(ui.get("projectActionWorkspaceShort").textContent,"D:\\…\\app");
  assert.equal(ui.get("treeSelectedPathLocation").hidden,true);
});

test("worktree previews retain unused suffixes only in the same workspace",()=>{
  const ui=view("desktop"), workspace="D:/projects/ledger";
  ui.click("trees");
  ui.get("treeCreateForm").open=true;
  const refresh=(root,items=[])=>{
    ui.receive({type:"worktrees",workspace:root,items});
    const request=ui.sent.at(-1);
    assert.equal(request.type,"treeBase");
    ui.receive({type:"treeBaseResult",ticket:request.ticket,base:"c0ffee",baseRef:"HEAD",subject:"Baseline",
      destination:{suffix:"123",branch:"feature-123",path:root+"-123"}});
    return request.suffix;
  };
  assert.equal(refresh(workspace),undefined);
  assert.equal(refresh(workspace),"123");
  assert.equal(refresh(workspace,[{id:"one",branch:"feature-123",workspace:workspace+"-123"}]),undefined);
  assert.equal(refresh("D:/projects/other"),undefined);
});

test("Desktop shows the effective Git input allowance and the limits blocking selected changes",()=>{
  for (const reason of ["Input token limit","32-hunk limit","40-change limit"]) {
    const ui=view("desktop");
    ui.get("gitReviewScope").value="uncommitted";
    ui.click("gitReview");
    ui.receive({type:"gitReviewPreviewResult",ticket:ui.sent.at(-1).ticket,selected:2,tokens:450,inputAllowance:740,
      files:[
        {id:"chosen",scope:"unstaged",path:"a.txt",selected:true,hunks:1},
        {id:"outside",scope:"staged",path:"c.txt",selected:true,hunks:0,limitReason:reason}
      ],coverage:{reviewed:1,changes:2,hunks:1,partial:0,skipped:1}});
    assert.equal(ui.get("gitReviewDeferred").textContent,"1 deferred · "+reason.toLowerCase());
    assert.match(ui.get("gitReviewOther").textContent,/450 of 740 input tokens/);
    const meter=ui.get("gitReviewAllowance");
    assert.deepEqual([meter.hidden,meter.value,meter.max],[false,450,740]);
    assert.equal(ui.get("gitReviewUsed").textContent,"61% input used");
    assert.match(ui.get("gitReviewIncluded").textContent,/290 tokens free/);
    assert.equal(meter.dataset.limited,"true");
    const skipped=ui.get("gitReviewFiles").children[1];
    let revealed=false;
    skipped.scrollIntoView=()=>{revealed=true;};
    const delay=skipped.children[3].children.at(-1);
    assert.equal(delay.hidden,false,"The reason is visible beside the badge even before filtering");
    ui.click("gitReviewDeferred");
    assert.equal(revealed,true);
    assert.equal(delay.hidden,false);
    assert.equal(delay.textContent,reason);
  }
});

test("a deferred Git patch gets its first stamp on confirmation, but an existing stamp must still match",()=>{
  for (const prior of [undefined,"earlier","current"]) {
    const ui=view("desktop"), get=ui.get;
    get("gitReviewScope").value="uncommitted";
    ui.click("gitReview");
    const visible={id:"west",scope:"unstaged",path:"west/gauge.js",selected:true};
    const other={id:"east",scope:"unstaged",path:"east/gauge.js",selected:true,hunks:1,stamp:"east"};
    const show=(files,selected)=>ui.receive({type:"gitReviewPreviewResult",ticket:ui.sent.at(-1).ticket,
      selected,tokens:140,files,coverage:{reviewed:1,changes:2,hunks:1,partial:0,skipped:1}});
    show([other,{...visible,hunks:0,stamp:prior,reason:"review limit"}],2);
    get("gitReviewPath").value="./west/gauge.js";
    get("gitReviewPath").oninput();
    assert.match(get("gitReviewMatchCount").textContent,/1 of 2 visible/);
    ui.click("runGitReview");
    assert.deepEqual([...ui.sent.at(-1).selection],["west"]);
    show([{...other,selected:false,hunks:0},{...visible,hunks:1,stamp:"current"}],1);
    assert.equal(get("gitReviewConfirmVisible").disabled,prior==="earlier");
    assert.ok(get("gitReviewFiles").children.every(row=>row.children[0].checked));
    ui.click("closeGitReview");
  }
});

test("Desktop distinguishes deferred, unavailable and partial Git changes in the preview",()=>{
  const ui=view("desktop");
  ui.get("gitReviewScope").value="uncommitted";
  ui.click("gitReview");
  ui.receive({type:"gitReviewPreviewResult",ticket:ui.sent.at(-1).ticket,selected:2,tokens:450,
    files:[
      {id:"partial",scope:"unstaged",path:"src/a.txt",selected:true,hunks:1,available:2,reason:"context or hunk limit"},
      {id:"unchecked",scope:"staged",path:"b.txt",selected:false,hunks:0},
      {id:"outside",scope:"staged",path:"c.txt",selected:true,hunks:0,reason:"review limit"},
      {id:"blocked",scope:"staged",path:"d.txt",selected:false,blocked:true,hunks:0,reason:"private or unsupported path"}
    ],coverage:{reviewed:1,changes:5,hunks:1,partial:1,skipped:4}});
  const summary=ui.get("gitReviewSummary"), rows=ui.get("gitReviewFiles").children;
  assert.equal(summary.textContent,"1 ready");
  assert.equal(ui.get("runGitReview").textContent,"Review 1 ready patch");
  assert.deepEqual(rows[0].children[2].children.map(part=>part.textContent || part),["a.txt","src/"]);
  assert.equal(rows[0].children[4].textContent,"1 of 2 hunks");
  assert.match(rows[0].children[4]["aria-label"],/Choose hunks for src\/a.txt/);
  assert.match(ui.get("gitReviewIncluded").textContent,/1 hunk.*450 input tokens/);
  assert.match(ui.get("gitReviewOther").textContent,/1 unchecked.*1 beyond preview limit/);
  assert.equal(ui.get("gitReviewDeferred").textContent,"1 deferred");
  ui.click("gitReviewDeferred");
  assert.deepEqual(rows.map(row=>row.hidden),[true,true,false,true]);
  assert.equal(ui.get("runGitReview").textContent,"Inspect 1 hidden");
  assert.equal(ui.get("gitReviewVisible").hidden,false);
  assert.equal(ui.get("gitReviewVisible").textContent,"Review visible 1");
  const groups=ui.get("gitBatchScope").children;
  assert.deepEqual(groups.map(detail=>detail.children[0].textContent),[
    "Visible · 1 selected · 0 included · 1 deferred","Hidden · 1 selected · 1 included · 0 deferred"
  ]);
  assert.match(groups[1].children[1].textContent,/src\/a.txt · partial/);
  const links=summary.children.filter(node=>node.onclick);
  assert.deepEqual(links.map(node=>node.textContent),["1 deferred","1 partial","1 unavailable"]);
  ui.get("gitReviewPath").value="a.txt";
  links[2].onclick();
  assert.equal(ui.get("gitReviewFilter").value,"excluded");
  assert.deepEqual(rows.map(row=>row.hidden),[true,true,true,false]);
  assert.equal(rows[2].children[3].textContent,"Deferred");
  assert.equal(rows[2].children[3].children.at(-1).textContent,"review limit");
  assert.equal(rows[2].children[3].className,"git-deferred");
  links[1].onclick();
  assert.deepEqual(rows.map(row=>row.hidden),[false,true,true,true]);
  assert.match(rows[0].children[3].textContent,/context or hunk limit/);
  assert.deepEqual(rows.map(row=>row.children[0].checked),[true,false,true,false]);
  assert.equal(ui.sent.at(-1).type,"gitReviewPreview");
});

for (const client of ["desktop","editor"]) test(client+" keeps Git review choices on refresh and calls out changed rows",()=>{
  const ui=view(client), scope=ui.get("gitReviewScope"), updates=ui.get("gitReviewUpdates");
  function show(files) {
    const request=ui.sent.at(-1),selected=files.filter(file=>file.selected).length;
    ui.receive({type:"gitReviewPreviewResult",ticket:request.ticket,selected,tokens:450,files,
      coverage:{reviewed:selected,changes:files.length,hunks:selected,partial:0,skipped:files.length-selected}});
  }
  const keep={id:"keep",scope:"unstaged",path:"a.txt",selected:true,hunks:1,stamp:"initial"};
  const other={id:"other",scope:"staged",path:"a.txt",selected:false,hunks:0};
  const gone={...keep,id:"gone",path:"b.txt"};
  scope.value="uncommitted";
  ui.click("gitReview");
  show([other,keep,gone]);
  ui.click("gitReviewRefresh");
  assert.deepEqual([...ui.sent.at(-1).selection],["keep","gone"]);
  show([other,{...keep,stamp:"changed"},{...other,id:"new",path:"c.txt"}]);
  assert.deepEqual([...ui.sent.at(-1).selection],[]);
  show([other,{...keep,stamp:"changed",selected:false},{...other,id:"new",path:"c.txt"}]);
  const rows=ui.get("gitReviewFiles").children;
  assert.deepEqual(rows.map(row=>row.children[0].checked),[false,false,false]);
  assert.match(updates.textContent,/1 new .*1 changed.*1 removed.*b\.txt/);
  ui.click("gitReviewRefresh");
  assert.deepEqual([...ui.sent.at(-1).selection],[]);
  show([]);
  ui.click("gitReviewRefresh");
  assert.deepEqual([...ui.sent.at(-1).selection],[]);
  show([{...keep,selected:false}]);
  assert.equal(ui.get("runGitReview").disabled,true);
  scope.value="commit";
  ui.get("gitReviewRef").value="HEAD";
  scope.onchange();
  assert.equal(ui.sent.at(-1).selection,undefined);
  show([keep]);
  assert.equal(updates.textContent,"");
});

for (const client of ["desktop","editor"]) test(client+" reopens a scoped Git checklist and only edits visible rows",()=>{
  const ui=view(client), scope=ui.get("gitReviewScope"), path=ui.get("gitReviewPath"), stage=ui.get("gitReviewStage");
  function show(selected) {
    const files=["one","two","three"].map((id,index)=>({
      id,scope:index===0?"staged":"unstaged",path:index<2?"src/file.js":"notes.md",
      selected:selected.includes(id),hunks:selected.includes(id)?1:0
    }));
    ui.receive({type:"gitReviewPreviewResult",ticket:ui.sent.at(-1).ticket,selected:selected.length,tokens:450,files,
      coverage:{reviewed:selected.length,changes:3,hunks:selected.length,partial:0,skipped:3-selected.length}});
  }
  scope.value="uncommitted";
  ui.click("gitReview");
  show(["one","two","three"]);
  path.value="src/";
  stage.value="unstaged";
  stage.onchange();
  assert.match(ui.get("gitReviewMatchCount").textContent,/1 of 3 visible · 2 selected hidden/);
  ui.click("gitReviewClear");
  assert.deepEqual([...ui.sent.at(-1).selection],["one","three"]);
  show(["one","three"]);
  ui.click("closeGitReview");
  ui.click("gitReview");
  assert.deepEqual([...ui.sent.at(-1).selection],["one","three"]);
  show(["one","three"]);
  assert.equal(path.value,"src/");
  assert.equal(stage.value,"unstaged");
  assert.equal(ui.get("gitReviewVisible").disabled,true);
  const before=ui.sent.length;
  ui.click("runGitReview");
  assert.equal(ui.sent.length,before);
  assert.match(ui.get("gitReviewConfirmText").textContent,/2 of 2 selected changes are hidden.*450 input tokens/);
  ui.click("gitReviewCancel");
  assert.equal(ui.sent.length,before);
  ui.click("runGitReview");
  ui.click("gitReviewConfirm");
  assert.equal(ui.sent.at(-1).type,"gitReview");
  const firstTicket=ui.sent.at(-1).ticket;
  ui.receive({type:"gitReviewResult",ticket:ui.sent.at(-1).ticket,model:"fixture",findings:[],
    coverage:{reviewed:2,changes:3,hunks:2,partial:0,details:[]}});
  ui.click("gitReviewNextBatch");
  assert.equal(ui.sent.at(-1).type,"gitReview");
  assert.equal(ui.get("gitReviewExpandPanel").hidden,false);
  ui.click("gitReviewExpand");
  const batch=ui.sent.at(-1);
  assert.equal(batch.type,"gitReviewPreview");
  assert.equal(batch.remaining,true);
  assert.deepEqual([...batch.selection],["two"]);
  show(["two"]);
  assert.equal(ui.get("gitReviewNextBatch").hidden,true);
  assert.equal(path.value,"");
  const history=ui.get("gitReviewHistory");
  history.value=String(firstTicket);
  history.onchange();
  assert.match(ui.get("gitReviewStatus").textContent,/Batch 1.*2 of 3 file changes reviewed/);
  assert.equal(ui.sent.at(-1),batch);
});

test("refresh checks prior review evidence and keeps outdated findings available locally",()=>{
  const ui=view("editor"), history=ui.get("gitReviewHistory");
  ui.get("gitReviewScope").value="uncommitted";
  ui.click("gitReview");
  const coverage={reviewed:1,changes:1,hunks:1,partial:0,skipped:0,details:[]};
  const preview=stamp=>ui.receive({type:"gitReviewPreviewResult",ticket:ui.sent.at(-1).ticket,
    selected:1,tokens:300,coverage,files:[{id:"file",scope:"unstaged",path:"sensor.js",selected:true,hunks:1,stamp}]});
  preview("original");
  ui.click("runGitReview");
  const ticket=ui.sent.at(-1).ticket;
  ui.receive({type:"gitReviewResult",ticket,model:"fixture",coverage,
    findings:[{message:"Verify this line",path:"sensor.js",line:2,diff:"+line",scope:"unstaged",side:"after"}]});
  ui.click("gitReviewRefresh");
  assert.equal(ui.sent.at(-1).checkBatch,ticket);
  preview("changed");
  history.value=String(ticket);
  history.onchange();
  assert.match(ui.get("gitReviewStatus").textContent,/Outdated snapshot/);
  const result=ui.get("gitReviewResults").children[0];
  assert.equal(result.querySelector(".git-review-actions-row").children[1].textContent,"Add to draft");
  result.querySelector(".git-review-meta").children[0].onclick({preventDefault(){}});
  assert.equal(ui.sent.at(-1).batch,ticket);
  assert.equal(ui.sent.filter(m=>m.type==="gitReview").length,1);
});

test("Git batches prioritize deferred files, retain explicit exclusions and restore the original selection",()=>{
  const ui=view("desktop");
  ui.get("gitReviewScope").value="uncommitted";
  ui.click("gitReview");
  ui.receive({type:"gitReviewPreviewResult",ticket:ui.sent.at(-1).ticket,selected:2,tokens:300,
    coverage:{changes:3,reviewed:1,hunks:1,skipped:2,partial:0},files:[
      {id:"a",scope:"unstaged",path:"a.js",selected:true,hunks:1,available:1,additions:3,deletions:0},
      {id:"b",scope:"unstaged",path:"b.js",selected:true,hunks:0,reason:"context or hunk limit"},
      {id:"c",scope:"unstaged",path:"c.js",selected:false,hunks:0}
    ]});
  const first=ui.get("gitReviewFiles").children[0];
  assert.match(first.dataset.groupLabel,/^Repository root · Unstaged · 2 of 3 selected/);
  assert.deepEqual(first.children[4].children[0].children.map(cell=>cell.textContent),["+3",""]);
  ui.click("gitReviewDeferred");
  assert.equal(ui.get("gitReviewDeferred").textContent,"1 deferred");
  assert.equal(ui.get("gitReviewNextBatch").textContent,"Preview deferred · b.js");
  assert.equal(ui.get("gitReviewNextBatch").dataset.path,"b.js");
  assert.match(ui.get("gitReviewFiles").children[1].dataset.groupLabel,/^Repository root · Unstaged · 1 shown · 1 selected outside filter · 2 of 3 selected in folder/);
  assert.deepEqual(ui.get("gitReviewFiles").children.map(item=>item.hidden),[true,false,true]);
  ui.click("gitReviewNextBatch");
  assert.deepEqual([...ui.sent.at(-1).selection],["b"]);
  ui.click("gitReviewRestore");
  assert.deepEqual([...ui.sent.at(-1).selection],["a","b"]);
  assert.equal(ui.get("gitReviewFilter").value,"deferred");
});

test("Git suggests a second batch for a single partial file only after review",()=>{
  const ui=view("desktop"), next=ui.get("gitReviewNextBatch");
  ui.get("gitReviewScope").value="uncommitted";
  ui.click("gitReview");
  const coverage={reviewed:1,changes:1,hunks:32,partial:1,skipped:0,details:[]};
  ui.receive({type:"gitReviewPreviewResult",ticket:ui.sent.at(-1).ticket,selected:1,tokens:300,coverage,
    files:[{id:"large",scope:"unstaged",path:"large.txt",selected:true,hunks:32,reason:"context or hunk limit"}]});
  assert.equal(next.hidden,true);
  ui.click("runGitReview");
  ui.receive({type:"gitReviewResult",ticket:ui.sent.at(-1).ticket,model:"fixture",coverage,findings:[]});
  assert.equal(next.hidden,false);
  assert.equal(next.textContent,"Preview 1 remaining patch");
  ui.click("gitReviewNextBatch");
  assert.equal(ui.sent.at(-1).remaining,true);
  assert.deepEqual([...ui.sent.at(-1).selection],["large"]);
});

test("desktop returns to a Git finding without a request and keeps only the checklist across chats",()=>{
  const ui=view("desktop"), results=ui.get("gitReviewResults");
  const locate=id=>ui.receive({type:"location",workspaceKey:"project",draftKey:"project."+id,conversationKey:id});
  const coverage={reviewed:1,changes:1,hunks:1,partial:0,skipped:0,details:[]};
  locate("first");
  ui.click("gitReview");
  ui.receive({type:"gitReviewPreviewResult",ticket:ui.sent.at(-1).ticket,selected:1,tokens:300,coverage,
    files:[{id:"change",scope:"unstaged",path:"test.txt",selected:true,hunks:1,stamp:"current"}]});
  ui.click("runGitReview");
  const ticket=ui.sent.at(-1).ticket;
  ui.receive({type:"gitReviewResult",ticket,model:"fixture",coverage,
    findings:[{message:"Verify this line",path:"test.txt",line:2,diff:"+line",scope:"unstaged",side:"after"}]});
  const link=results.children[0].querySelector(".git-review-meta").children[0];
  results.scrollTop=42;
  link.onclick({preventDefault(){}});
  assert.equal(ui.sent.at(-1).type,"openGitReviewLine");
  ui.receive({type:"gitReviewLocation",ticket,index:0});
  assert.equal(ui.get("gitReviewDialog").open,false);
  const count=ui.sent.length;
  results.scrollTop=0;
  ui.click("backToGitReview");
  assert.equal(ui.active(),"gitReviewDialog");
  assert.equal(ui.sent.length,count);
  assert.equal(results.scrollTop,42);
  locate("second");
  assert.equal(ui.get("backToGitReview").hidden,true);
  assert.equal(results.children.length,0);
  ui.click("gitReview");
  assert.equal(ui.sent.at(-1).selection,undefined);
  locate("first");
  ui.click("gitReview");
  assert.deepEqual([...ui.sent.at(-1).selection],["change"]);
  assert.equal(results.children.length,0);
});

test("editor shows only the current context query error and clears it on retry",()=>{
  const ui=view("editor"), status=ui.get("editorContextDialog[role=status]");
  ui.get("contextKind").value="diagnostics";
  ui.click("editorContext");
  const automatic=ui.sent.at(-1).request;
  ui.get("contextKind").value="symbols";
  ui.get("contextKind").onchange();
  ui.get("contextPath").value="typed/measure.ts";
  ui.click("queryContext");
  const explicit=ui.sent.at(-1).request;
  ui.receive({type:"contextResults",request:automatic,items:[],error:"Old query failed"});
  assert.equal(status.textContent,"Searching…");
  ui.receive({type:"contextResults",request:explicit,items:[],error:"Language provider timed out"});
  assert.equal(status.textContent,"Language provider timed out");
  assert.equal(ui.get("openContext").disabled,true);
  assert.equal(ui.get("attachContext").disabled,true);

  ui.click("queryContext");
  const retry=ui.sent.at(-1).request;
  const item={path:"typed/measure.ts",line:1,column:17,label:"measure"};
  ui.receive({type:"contextResults",request:retry,items:[item],token:"retry-results"});
  ui.receive({type:"contextResults",request:explicit,items:[],error:"Earlier query failed"});
  assert.equal(status.textContent,"");
  assert.match(ui.get("contextResults").children[0].text,/measure/);
  ui.click("openContext");
  assert.deepEqual({...ui.sent.at(-1)},{type:"openContext",index:0,token:"retry-results"});
});

test("editor ignores context results queued for a previous renderer",()=>{
  const previous=view("editor");
  previous.click("editorContext");
  const oldRequest=previous.sent.at(-1).request;
  const current=view("editor"), status=current.get("editorContextDialog[role=status]");
  current.click("editorContext");
  const item={path:"typed/measure.ts",line:1,column:17,label:"measure"};
  current.receive({type:"contextResults",request:oldRequest,items:[]});
  assert.equal(status.textContent,"Searching…");
  current.receive({type:"contextResults",request:current.sent.at(-1).request,items:[item],token:"current"});
  current.receive({type:"contextResults",request:oldRequest,items:[]});
  assert.match(current.get("contextResults").children[0].text,/measure/);
  assert.equal(current.get("openContext").disabled,false);
});

test("editor clears the pending search status when a context query changes",()=>{
  const ui=view("editor"), status=ui.get("editorContextDialog[role=status]");
  ui.get("contextKind").value="symbols";
  ui.click("editorContext");
  const request=ui.sent.at(-1).request;
  assert.equal(status.textContent,"Searching…");
  ui.get("contextPath").value="another-file.ts";
  ui.get("contextPath").oninput();
  ui.receive({type:"contextResults",request,items:[],error:"Old query failed"});
  assert.equal(status.textContent,"");
  assert.equal(ui.get("contextResults").children.length,0);
  assert.equal(ui.get("attachContext").disabled,true);
});

test("editor scopes context queries and pending results to the displayed conversation",()=>{
  const ui=view("editor");
  const locate=key=>ui.receive({type:"location",workspaceKey:"project",draftKey:key,conversationKey:key});
  locate("first");
  ui.click("editorContext");
  const first=ui.sent.at(-1);
  assert.equal(first.conversationKey,"first");
  locate("second");
  ui.receive({type:"contextResults",request:first.request,items:[],error:"First query failed"});
  assert.equal(ui.get("editorContextDialog[role=status]").textContent,"");
  ui.click("queryContext");
  assert.equal(ui.sent.at(-1).conversationKey,"second");
});

for (const client of ["desktop","editor"]) test(client+" manages workspace availability and chooses instructions for this chat",()=>{
  const ui=view(client), key="chat", rows=ui.get("resourceRows"), bulk=ui.get("toggleResourceGroup");
  const controls=name=>{
    const role="Use "+name+" in this chat";
    const cells=rows.children.find(row=>row.children.some(node=>node["aria-label"]===role)).children;
    return [cells[0],cells.find(node=>node["aria-label"]===role),cells.find(node=>node.role==="switch"),
      cells.find(node=>node.className?.includes("resource-tokens"))];
  };
  const change=(input,checked)=>{assert.ok(!input.disabled);input.checked=checked;input.onchange();};
  ui.receive({type:"location",workspaceKey:"project",draftKey:"project.chat",conversationKey:key});
  ui.receive({type:"ready",sessions:[],conversationKey:key,modelCatalog:[],presets:[],favoriteModels:[],canChooseCustomizations:true});
  ui.click("customizations");
  assert.equal(ui.sent.at(-1).type,"getCustomizations");
  const items=[
    {kind:"agent",id:"a",name:"Reviewer",description:"Review code",source:"review.md",scope:"workspace",tokens:125,effectiveTools:["read_file"]},
    {kind:"agent",id:"b",name:"Limited",disabled:true,problem:"Unsupported frontmatter field: modelId.",scope:"workspace",tokens:46},
    {kind:"skill",id:"s",name:"Audit",source:"audit/SKILL.md",scope:"personal",tokens:321},
    {kind:"skill",id:"l",name:"Lint",scope:"workspace",enabled:false,tokens:30},
  ];
  ui.receive({type:"customizations",conversationKey:key,items});
  assert.equal(bulk.indeterminate,true);
  assert.equal(ui.get("resourceCount").textContent,"1 of 2 enabled · ~321 tokens available");
  if (client==="desktop") assert.equal(controls("Audit")[3].textContent,"~321");
  else assert.equal(controls("Audit")[0].children[0].children[1].textContent,"~321 tokens");
  assert.equal(controls("Lint")[1].disabled,true);
  change(controls("Audit")[1],true);
  if (client==="desktop") assert.equal(ui.get("resourceChatTokens").textContent,"~321 tokens in chat");
  change(bulk,true);
  if (client==="desktop") {
    assert.ok(ui.get("resourceReview").open);
    assert.equal(ui.sent.at(-1).type,"getCustomizations");
    ui.click("resourceAccept");
    assert.deepEqual([...ui.sent.at(-1).ids],["l"]);
  }
  assert.equal(ui.get("resourceFields").disabled,true);
  const command=ui.sent.at(-1);
  assert.deepEqual([command.type,command.kind,command.enabled,command.id],["setCustomizationEnabled","skill",true,undefined]);
  items[3].enabled=true;
  ui.receive({type:"customizations",conversationKey:key,availabilityChanged:true,items});
  assert.equal(ui.get("resourceFields").disabled,false);
  assert.equal(bulk.checked,true);
  assert.equal(controls("Audit")[1].checked,true,"An availability change preserves staged chat selections");
  ui.click("refreshCustomizations");
  const scan=ui.sent.at(-1).scan;
  ui.receive({type:"customizations",conversationKey:key,scan:scan-1,items:[]});
  assert.equal(ui.get("resourceFields").disabled,true,"Ignore stale scans");
  const withoutAudit=items.filter(item=>item.id!=="s");
  ui.receive({type:"customizations",conversationKey:key,scan,items:withoutAudit});
  if (client==="desktop") {
    assert.equal(ui.get("resourceUndo").hidden,false);
    assert.equal(ui.get("resourceUndo").textContent,"Undo switches (1)");
  }
  assert.equal(controls("Audit")[1].checked,true,"A removed file stays visible until deselected");
  assert.match(ui.get("customizationsStatus").textContent,/0 added, 1 removed.*Unavailable selections: Audit/);
  assert.equal(ui.get("saveCustomizations").disabled,true);
  ui.click("refreshCustomizations");
  ui.receive({type:"customizations",conversationKey:key,scan:ui.sent.at(-1).scan,items});
  assert.match(ui.get("customizationsStatus").textContent,/1 added, 0 removed/);
  assert.equal(controls("Audit")[1].checked,true);
  assert.equal(ui.get("saveCustomizations").disabled,false);
  change(controls("Lint")[2],false);
  assert.equal(ui.sent.at(-1).id,"l");
  ui.receive({type:"customizationsError",conversationKey:key,error:"Unable to save."});
  assert.equal(controls("Lint")[2].checked,true,"On a failed save, show the persisted availability");
  assert.equal(ui.get("customizationsStatus").textContent,"Unable to save.");

  ui.click("showAgents");
  const [detail,pick,toggle]=controls("Reviewer");
  assert.match(detail.children[1].textContent,/Review code.*Available tools in this mode: read_file/);
  assert.equal(controls("Limited")[2].disabled,true);
  assert.match(controls("Limited")[0].children[1].textContent,/modelId/);
  change(pick,true);
  if (client==="desktop") assert.equal(ui.get("resourceChatTokens").textContent,"~446 tokens in chat");
  change(toggle,false);
  assert.deepEqual([ui.sent.at(-1).kind,ui.sent.at(-1).id,ui.sent.at(-1).enabled],["agent","a",false]);
  items[0].enabled=false;
  ui.receive({type:"customizations",conversationKey:key,items,availabilityChanged:true});
  assert.equal(controls("Reviewer")[1].checked,true,"Disabled selections remain selected for when re-enabled");
  assert.equal(controls("Reviewer")[2].checked,false);
  if (client==="desktop") assert.equal(ui.get("resourceChatTokens").textContent,"~321 tokens in chat");
  change(bulk,true);
  if (client==="desktop") ui.click("resourceAccept");
  assert.equal(ui.sent.at(-1).kind,"agent");
  items[0].enabled=true;
  ui.receive({type:"customizations",conversationKey:key,items,availabilityChanged:true});
  ui.click("saveCustomizations");
  assert.deepEqual(JSON.parse(JSON.stringify(ui.sent.at(-1))),{type:"setCustomizations",conversationKey:key,selection:{agent:"a",skills:["s"]}});
  ui.receive({type:"customizationsSaved",conversationKey:key,selection:{agent:"a",skills:["s"]}});
  assert.equal(ui.active(),undefined);
  assert.equal(ui.get("customizations").textContent,"Skills & agents (2)");
});

for (const client of ["desktop","editor"]) test(client+" targets toolbar actions at the displayed saved conversation",()=>{
  const ui=view(client), id="c07f20aa-4488-4ed1-b24d-63b542e3ab01", conversationKey="opened";
  const ready={type:"ready",sessions:[{sessionId:id,title:"Original title"}],modelCatalog:[],presets:[],favoriteModels:[]};
  const controls=["copyPrompt","renameChat","exportChat","deleteChat"];
  ui.receive({...ready,conversationKey:"draft"});
  assert.ok(controls.every(name=>ui.get(name).hidden));
  ui.receive({...ready,conversationKey,sessionId:id});
  assert.ok(controls.every(name=>!ui.get(name).hidden));
  assert.equal(ui.get("conversationRef").textContent,"#c07f20aa");
  ui.get("sessions").selectedOptions=ui.get("sessions").children.slice(1);
  ui.get("conversationTitle").textContent="Original title";
  for (const type of ["copyPrompt","exportChat","deleteChat"]) {
    ui.click(type);
    assert.deepEqual({...ui.sent.at(-1)},{type,conversationKey,...(type==="exportChat" && {title:"Original title"})});
  }
  const title=ui.get("renameChatTitle");
  title.setCustomValidity=()=>{}; title.select=()=>{};
  ui.click("renameChat");
  assert.equal(ui.active(),"renameChatDialog");
  assert.equal(title.value,"Original title");
  title.value="  New name  ";
  ui.get("renameChatForm").onsubmit({preventDefault(){}});
  assert.deepEqual({...ui.sent.at(-1)},{type:"renameChat",conversationKey,title:"New name"});
  ui.click("troubleshoot");
  assert.equal(ui.active(),"reportDialog");
  assert.deepEqual({...ui.sent.at(-1)},{type:"troubleshooting",conversationKey});
  ui.click("dismissReport");
  ui.receive({type:"running",conversationKey:"run"});
  assert.ok(controls.every(name=>ui.get(name).disabled));
  ui.receive({type:"clear"});
  assert.ok(controls.every(name=>ui.get(name).hidden));
});

for (const client of ["desktop","editor"]) test(client+" forgets a deleted conversation's parked drafts independently of its current chat",()=>{
  const saved=new Map(), ui=view(client,{saved});
  const select=id=>ui.receive({type:"location",workspaceKey:"project",draftKey:"project."+id,conversationKey:id});
  const type=text=>{ui.get("prompt").value=text;ui.get("prompt").oninput();};
  select("old");type("Parked in another window");
  select("current");type("Keep this draft");
  ui.receive({type:"deletedChatDraft",draftKey:"project.old"});
  assert.equal(ui.get("prompt").value,"Keep this draft");
  select("old");
  assert.equal(ui.get("prompt").value,"");
  select("current");
  assert.equal(ui.get("prompt").value,"Keep this draft");
});

for (const client of ["desktop","editor"]) test(client+" clears sent prompts and recovers only unsubmitted drafts",()=>{
  const saved=new Map(), ui=view(client,{saved}), prompt=ui.get("prompt");
  const location=(id,adoptFrom)=>({type:"location",workspaceKey:"project",draftKey:"project."+id,conversationKey:id,adoptFrom});
  const ready=id=>({type:"ready",sessions:[],conversationKey:id,modelCatalog:[],presets:[],favoriteModels:[]});
  const type=text=>{prompt.value=text;prompt.oninput();};
  const send=()=>prompt.form.onsubmit({preventDefault(){}});
  ui.receive(location("new")); ui.receive(ready("new"));
  // A restored draft can exceed the textarea's native typing limit.
  const oversized="x".repeat(200001);
  type(oversized);
  send();
  assert.equal(prompt.value,oversized);
  assert.match(ui.get("status").textContent,/200,000/);
  assert.equal(ui.sent.some(message=>message.type==="run"),false);
  type("Check the build");
  send();
  assert.equal(ui.sent.at(-1).prompt,"Check the build");
  assert.equal(prompt.value,"");
  ui.receive({type:"running",conversationKey:"first"});
  ui.receive(location("first","project.new")); ui.receive(ready("first"));
  ui.receive({type:"sendFailed",prompt:"Check the build",index:0,attachments:[]});
  ui.receive({type:"finished",outcome:"failed",conversationKey:"first"});
  assert.equal(prompt.value,"");
  const reloaded=view(client,{saved});
  reloaded.receive(location("first")); reloaded.receive(ready("first"));
  assert.equal(reloaded.get("prompt").value,"");
  reloaded.click("editRetry");
  assert.equal(reloaded.get("retryText").value,"Check the build");
  assert.equal(reloaded.get("prompt").value,"");
  assert.equal(reloaded.get("retryAttachmentSummary").textContent,"The failed message had no attachments.");
  assert.ok(reloaded.get("retryOmitField").hidden);

  // Keep the original editing text if setup rejects the send before recording it.
  type("  Try another build  ");
  send();
  assert.equal(ui.sent.at(-1).prompt,"Try another build");
  ui.receive({type:"sendFailed",prompt:"Try another build"});
  assert.equal(prompt.value,"  Try another build  ");
  ui.receive({type:"finished",outcome:"failed",conversationKey:"first"});
  send();
  type("Another draft in progress");
  ui.receive({type:"sendFailed",prompt:"Try another build"});
  assert.equal(prompt.value,"Another draft in progress");
});

test("desktop keeps two interrupted prompt edits independent from the parked draft",()=>{
  const ui=view("desktop"), prompt=ui.get("prompt");
  prompt.setSelectionRange=(start,end)=>{prompt.selectionStart=start;prompt.selectionEnd=end;};
  ui.receive({type:"location",workspaceKey:"project",draftKey:"project.current",conversationKey:"selected"});
  ui.receive({type:"ready",sessions:[],conversationKey:"selected",sessionId:"current",modelCatalog:[],presets:[],favoriteModels:[]});
  const edit=value=>{prompt.value=value;prompt.setSelectionRange(0,0);prompt.oninput();};
  const up=()=>prompt.form.onkeydown({target:prompt,key:"ArrowUp",preventDefault(){}});
  edit("original");
  up();
  ui.receive({...ui.sent.at(-1),prompts:["newest","older"],messageIndexes:[2,0],promptNumbers:[2,1],before:null});
  edit("first edit");
  up();
  edit("second edit");
  ui.click("restoreRecalledDraft");
  assert.equal(prompt.value,"original");
  assert.match(ui.get("savedRecallCount").textContent,/2 unsent/);
  ui.click("resumeRecall");
  const turns=ui.get("resumeTurnList").children;
  assert.equal(turns.length,2);
  turns.map(row=>row.firstElementChild).find(button=>button.textContent.includes("second edit")).onclick();
  assert.equal(prompt.value,"second edit");
  ui.click("revertRecalledPrompt");
  ui.click("restoreRecalledDraft");
  ui.click("resumeRecall");
  assert.equal(prompt.value,"first edit");
  ui.click("restoreRecalledDraft");
  assert.equal(prompt.value,"original");
});

for (const client of ["desktop","editor"]) test(client+" recalls a prompt after resume while the saved conversation controls are still loading",()=>{
  const ui=view(client), prompt=ui.get("prompt");
  prompt.setSelectionRange=(start,end)=>{prompt.selectionStart=start;prompt.selectionEnd=end;};
  const press=key=>prompt.form.onkeydown({target:prompt,key,preventDefault(){}});
  ui.receive({type:"clear"});
  ui.receive({type:"location",workspaceKey:"project",draftKey:"project.saved",conversationKey:"selected"});
  ui.receive({type:"resumed",sessionId:"other",history:[]});
  press("ArrowUp");
  assert.ok(!ui.sent.some(message=>message.type==="promptHistory"));
  ui.receive({type:"resumed",sessionId:"saved",history:[]});
  prompt.value="Unsent draft";
  prompt.setSelectionRange(prompt.value.length,prompt.value.length);
  prompt.oninput();
  press("ArrowUp");
  const request=ui.sent.at(-1);
  assert.equal(request.type,"promptHistory");
  assert.equal(request.conversationKey,"selected");
  ui.receive({type:"ready",sessions:[],conversationKey:"selected",sessionId:"saved",modelCatalog:[],presets:[],favoriteModels:[]});
  ui.receive({...request,prompts:["Previous prompt"],before:null});
  assert.equal(prompt.value,"Previous prompt");
  press("ArrowDown");
  assert.equal(prompt.value,"Unsent draft");
});

for (const client of ["desktop","editor"]) test(client+" recalls sent prompts in order and restores its unsent draft",()=>{
  const saved=new Map(), ui=view(client,{saved}), prompt=ui.get("prompt");
  prompt.setSelectionRange=(start,end)=>{prompt.selectionStart=start;prompt.selectionEnd=end;};
  const location=id=>({type:"location",workspaceKey:"project",draftKey:"project."+id,conversationKey:id});
  const ready={type:"ready",sessions:[],conversationKey:"selected",sessionId:"saved",modelCatalog:[],presets:[],favoriteModels:[]};
  ui.receive(location("selected"));
  ui.receive(ready);
  const type=text=>{prompt.value=text;prompt.setSelectionRange(text.length,text.length);prompt.oninput();};
  const press=(key,extra={})=>{
    let handled=false;
    prompt.form.onkeydown({target:prompt,key,...extra,preventDefault(){handled=true;}});
    return handled;
  };
  type("work in progress");
  ui.get("mentionPicker").hidden=false;
  assert.equal(press("ArrowUp"),false);
  ui.get("mentionPicker").hidden=true;
  ui.get("workflowPicker").hidden=false;
  assert.equal(press("ArrowUp"),false);
  ui.get("workflowPicker").hidden=true;
  assert.equal(press("ArrowUp",{shiftKey:true}),false);
  assert.equal(press("ArrowUp"),true);
  const request=ui.sent.at(-1);
  assert.equal(request.type,"promptHistory");
  ui.receive({...request,prompts:["newest","older\nmultiline"],before:10});
  assert.equal(prompt.value,"newest");
  press("ArrowUp");
  assert.equal(prompt.value,"older\nmultiline");
  press("ArrowDown");
  assert.equal(prompt.value,"newest");
  press("ArrowDown");
  assert.equal(prompt.value,"work in progress");
  // Browsing another page, then the parked draft, keeps each temporary edit
  // separate. Revert resets only the current entry.
  press("ArrowUp");
  ui.receive({...ui.sent.at(-1),prompts:["latest"],before:7});
  type("latest revised");
  assert.equal(ui.get("promptRecallEdited").hidden,false);
  assert.equal(ui.get("revertRecalledPrompt").hidden,false);
  prompt.setSelectionRange(0,0);
  press("ArrowUp");
  ui.receive({...ui.sent.at(-1),prompts:["previous"],before:null});
  assert.equal(prompt.value,"previous");
  assert.equal(ui.get("revertRecalledPrompt").hidden,true);
  type("");
  press("ArrowDown");
  assert.equal(prompt.value,"latest revised");
  assert.equal(prompt.selectionStart,0);
  prompt.setSelectionRange(prompt.value.length,prompt.value.length);
  press("ArrowDown");
  assert.equal(prompt.value,"work in progress");
  press("ArrowUp");
  assert.equal(prompt.value,"latest revised");
  ui.click("revertRecalledPrompt");
  assert.equal(prompt.value,"latest");
  assert.equal(ui.get("promptRecallEdited").hidden,true);
  assert.equal(ui.get("revertRecalledPrompt").hidden,true);
  press("ArrowUp");
  assert.equal(prompt.value,"");
  ui.click("revertRecalledPrompt");
  assert.equal(prompt.value,"previous");
  ui.click("restoreRecalledDraft");
  assert.equal(prompt.value,"work in progress");
  press("ArrowUp");
  const pending=ui.sent.at(-1);
  type("kept typing");
  ui.receive({...pending,prompts:["late result"],before:null});
  assert.equal(prompt.value,"kept typing");
  press("ArrowUp");
  const old=ui.sent.at(-1);
  ui.receive({...old,prompts:["earlier"],before:null});
  assert.equal(prompt.value,"earlier");
  const reopened=view(client,{saved});
  reopened.receive(location("selected"));reopened.receive(ready);
  assert.equal(reopened.get("prompt").value,"kept typing");
  ui.receive(location("another"));
  ui.receive({...ready,conversationKey:"another",sessionId:"other"});
  ui.receive({...old,prompts:["another chat's prompt"],before:null});
  assert.equal(prompt.value,"");
  ui.receive(location("selected"));
  ui.receive(ready);
  assert.equal(prompt.value,"kept typing");
  ui.receive({type:"attached",draftKey:"project.selected",items:[{id:"file-1",kind:"text",label:"south-budget.txt"}]});
  press("ArrowUp");
  ui.receive({...ui.sent.at(-1),prompts:["Review north"],before:5});
  assert.equal(ui.get("promptRecall").hidden,false);
  assert.match(ui.get("promptRecallDetail").textContent,/south-budget.txt/);
  press("ArrowUp");
  const pendingPage=ui.sent.at(-1);
  type("Review north again");
  ui.receive({...pendingPage,prompts:["A late older page"],before:null});
  prompt.form.onsubmit({preventDefault(){}});
  assert.equal(ui.sent.at(-1).prompt,"Review north again");
  assert.equal(ui.sent.at(-1).recalled,true);
  assert.equal(prompt.value,"kept typing");
  assert.equal(ui.get("promptRecall").hidden,true);
  ui.receive({type:"sendFailed",prompt:"Review north again",attachments:[]});
  assert.equal(prompt.value,"kept typing");
});

for (const client of ["desktop","editor"]) test(client+" reviews a workflow in its composer and retains newer typing",()=>{
  const ui=view(client), conversationKey="selected", prompt=ui.get("prompt");
  ui.receive({type:"ready",sessions:[],conversationKey,modelCatalog:[],presets:[],favoriteModels:[]});
  const enter=text=>{prompt.value=text;prompt.oninput();ui.get("send").disabled=false;prompt.form.onsubmit({preventDefault(){}});};
  enter("/release-check v2");
  const {ticket}=ui.sent.at(-1);
  assert.equal(ui.sent.at(-1).type,"expandWorkflow");
  const result={draft:"Verify v2.",source:".codefactory/workflows/release-check.md"};
  prompt.value="Newer typing";prompt.oninput();
  ui.receive({type:"workflowDraft",ticket,conversationKey,result});
  assert.equal(prompt.value,"Newer typing");
  enter("/release-check v2");
  ui.receive({type:"workflowDraft",ticket:ui.sent.at(-1).ticket,conversationKey,result});
  assert.equal(prompt.value,"Verify v2.");
  assert.ok(!ui.sent.some(message=>message.type==="run"));
});

for (const client of ["desktop","editor"]) test(client+" inspects, filters and pages individual inferences",()=>{
  const ui=view(client), conversationKey="chart";
  ui.receive({type:"ready",sessions:[],conversationKey,modelCatalog:[],presets:[],favoriteModels:[]});
  const summary={calls:4,tokens:{totalTokens:20},models:[{model:"small",calls:3},{model:"large",calls:1,failedCalls:1}]};
  ui.receive({type:"cost",cost:summary});
  ui.click("openInsights");
  const call=index=>({index,model:index===3?"large":"small",kind:"completion",status:index===3?"failed":"success",
    ...(index===3 && {failureSummary:"HTTP 503",failure:{type:"provider",httpStatus:503}}),
    tokenMix:{read:2,write:1,input:3,output:4,unclassified:0,inputReported:true},usage:{inputTokens:6,cachedInputTokens:2,cacheWriteTokens:1,outputTokens:4},
    cost:{currency:"USD",source:"estimated",amount:0.03}});
  const state={type:"requestInsights",conversationKey,requests:[],budget:{currency:"USD",amount:5},startedAt:"2026-01-02T03:04:00Z"};
  const page=(calls,before,extra)=>ui.receive({...state,ticket:ui.sent.at(-1).ticket,inferences:calls.map(call),before,...extra});
  page([3,4],2);
  assert.match(ui.get("insightStart").textContent,/2026/);
  assert.equal(ui.get("inferenceChart").childElementCount,2);
  const failedBar=ui.get("inferenceChart").children[0];
  assert.equal(Array.from(failedBar.children).filter(el=>el.className.startsWith("mix-")).length,4);
  if (client==="desktop") assert.equal(failedBar.children[0].className,"failure-leader");
  assert.equal(ui.get("inferenceChart").children[1].childElementCount,4);
  ui.get("inferenceChart").children[0].onclick();
  assert.equal(JSON.parse(ui.get("inferenceJson").textContent).index,3);
  assert.match(ui.get("inferenceDetails").textContent,/Cache read 2/);
  assert.equal(JSON.parse(ui.get("inferenceJson").textContent).failure.httpStatus,503);
  assert.equal(ui.get("inferenceFailure").hidden,false);
  if(client==="desktop") assert.match(ui.get("inferenceFailureReason").textContent,/^HTTP 503 · Routing decision unknown.*Retry eligibility unknown/);
  else assert.equal(ui.get("inferenceFailureReason").textContent,"HTTP 503");
  ui.get("inferenceChart").children[1].onclick();
  assert.equal(ui.get("inferenceFailure").hidden,true);
  assert.equal(ui.get("inferenceFailureReason").textContent,"");
  ui.get("budgetAmount").value="123.45";
  ui.get("budgetCurrency").value="EUR";
  ui.get("inferenceModel").value="model:large";
  ui.get("inferenceModel").onchange();
  assert.equal(ui.sent.at(-1).model,"large");
  assert.equal(ui.sent.at(-1).before,undefined);
  const previousTicket=ui.sent.at(-1).ticket;
  assert.match(ui.get("inferencePage").textContent,/Loading/);
  const changeStatus=value=>{
    if (client==="editor") return ui.click("failedInferences");
    const control=ui.get("failedInferences");
    control.value=value;
    control.onchange();
  };
  changeStatus("failed");
  assert.equal(ui.sent.at(-1).failures,true);
  assert.equal(ui.sent.at(-1).model,"large");
  ui.receive({...state,ticket:previousTicket,inferences:[call(1)],before:1});
  assert.equal(ui.get("inferenceChart").childElementCount,0);
  page([3],null);
  assert.equal(ui.get("inferenceChart").childElementCount,1);
  assert.equal(ui.get("budgetAmount").value,"123.45");
  assert.equal(ui.get("budgetCurrency").value,"EUR");
  assert.equal(ui.get("inferenceDebug").open,true);
  assert.equal(JSON.parse(ui.get("inferenceJson").textContent).index,3);
  assert.match(ui.get("inferencePage").textContent,/1 of 1 matching call/);
  assert.equal(ui.get("olderInferences").hidden,true);
  changeStatus("all");
  assert.equal(ui.sent.at(-1).model,"large");
  assert.equal(ui.sent.at(-1).failures,undefined);
  page([3],null);
  ui.get("inferenceModel").value="";
  ui.get("inferenceModel").onchange();
  assert.equal(ui.sent.at(-1).model,undefined);
  page([3,4],2);
  ui.click("olderInferences");
  assert.equal(ui.sent.at(-1).before,2);
  page([1,2],null,{requestedBefore:2});
  assert.equal(ui.get("inferenceChart").childElementCount,2);
  assert.equal(ui.get("olderInferences").hidden,true);
  ui.click("newerInferences");
  assert.equal(ui.sent.at(-1).before,undefined);
  page([3,4],2);
  assert.equal(ui.get("newerInferences").hidden,true);
  for (const [id,type] of [["copySummary","copyUsageSummary"],["saveSummary","saveUsageSummary"]]) {
    ui.click(id);
    assert.deepEqual({...ui.sent.at(-1)},{type,conversationKey});
  }
  ui.receive({type:"running",conversationKey});
  ui.receive({type:"usageChanged",conversationKey});
  const firstTicket=ui.sent.at(-1).ticket;
  page([3,4],2,{cost:summary});
  // A journal notification arrived while the snapshot was in flight.
  assert.ok(ui.sent.at(-1).ticket>firstTicket);
  page([3,4,5],2,{cost:{...summary,calls:5}});
  assert.equal(ui.get("insightCalls").textContent,"5 calls");
  assert.match(ui.get("inferencePage").textContent,client==="desktop" ? /^3 of 5 calls loaded$/ : /3–5/);
  ui.click("olderInferences");
  page([1,2],null,{requestedBefore:2});
  ui.receive({type:"usageChanged",conversationKey});
  page([4,5,6],3,{cost:{...summary,calls:6}});
  assert.match(ui.get("inferencePage").textContent,client==="desktop" ? /^2 of 6 calls loaded$/ : /1–2/);
  assert.equal(ui.get("insightCalls").textContent,"6 calls");
  ui.receive({type:"clear"});
  assert.equal(ui.get("inferenceChart").childElementCount,0);
  assert.equal(ui.get("copySummary").disabled,true);
});

test("Desktop summarizes a single call and compares short histories with incomplete telemetry",()=>{
  const ui=view("desktop"), conversationKey="single-call";
  ui.receive({type:"ready",sessions:[],conversationKey,modelCatalog:[],presets:[],favoriteModels:[]});
  ui.click("openInsights");
  const state={type:"requestInsights",conversationKey,requests:[],inferences:[],cost:{calls:1},before:null};
  const call={index:1,model:"small",kind:"completion",status:"success",usage:{inputTokens:110,outputTokens:102},
    durationMs:340,cost:{source:"estimated",amount:0.001036,currency:"USD"}};
  ui.receive({...state,inferences:[call]});
  assert.equal(ui.get("singleInference").hidden,false);
  assert.equal(ui.get("inferenceHistoryFull").hidden,true);
  assert.equal(ui.get("singleInferenceModel").textContent,"small");
  assert.equal(ui.get("singleInferenceStatus").textContent,"success");
  assert.equal(ui.get("singleInferenceDuration").textContent,"340 ms");
  assert.equal(ui.get("singleInferenceTokens").textContent,"212");
  assert.equal(ui.get("singleInferenceCost").textContent,"USD 0.001036 estimated");
  ui.click("toggleInferenceBreakdown");
  assert.equal(ui.get("inferenceHistoryFull").hidden,false);
  ui.receive({...state,inferences:[{...call,durationMs:undefined,status:"failed",usage:null}]});
  assert.equal(ui.get("singleInferenceDuration").textContent,"Not recorded");
  assert.equal(ui.get("singleInferenceStatus").textContent,"failed");
  assert.equal(ui.get("singleInferenceTokens").textContent,"unreported");
  assert.equal(ui.get("inferenceHistoryFull").hidden,false);
  ui.click("toggleInferenceBreakdown");
  ui.receive({...state,cost:{calls:2},inferences:[call,{...call,index:2}]});
  assert.equal(ui.get("singleInference").hidden,true);
  assert.equal(ui.get("inferenceHistoryFull").hidden,false);
  assert.equal(ui.get("inferenceChart").childElementCount,2);
  const chart=ui.get("inferenceChart"), firstRow=chart.children[0];
  assert.equal(chart.dataset.layout,"rows");
  assert.deepEqual(Array.from(firstRow.children,cell=>cell.textContent),["#1  small","success","340 ms","212","USD 0.001036 estimated"]);
  firstRow.onclick();
  assert.deepEqual(JSON.parse(ui.get("inferenceJson").textContent),call);
  assert.equal(ui.get("inferenceMissing").hidden,false);
  assert.doesNotMatch(ui.get("inferenceDetails").textContent,/unreported/i);
  assert.match(ui.get("inferenceMissingDetail").textContent,/Cache read/);
  ui.receive({...state,cost:{calls:7},inferences:Array.from({length:7},(_,i)=>({...call,index:i+1}))});
  assert.equal(chart.dataset.layout,"chart");
  assert.equal(ui.get("inferenceRowHead").hidden,true);
});

for (const client of ["desktop","editor"]) test(client+" shows the conversation cost and opens the limit editor from the composer",()=>{
  const ui=view(client), conversationKey="editing", button=ui.get("editConversationBudget");
  ui.receive({type:"ready",sessions:[],conversationKey,modelCatalog:[],presets:[],favoriteModels:[],canEditConversationBudget:true});
  const budget={currency:"USD",amount:5};
  ui.receive({type:"cost",cost:{calls:0,budget}});
  assert.equal(button.textContent,client==="desktop" ? "$0 / $5" : "Cost USD 0 / USD 5");
  assert.equal(button.disabled,false);
  const tiny=summarizeCosts([{cost:{source:"estimated",amount:0.000632,currency:"USD"}}]);
  ui.receive({type:"cost",cost:{...tiny,budget}});
  assert.equal(button.textContent,client==="desktop" ? "Est. < $0.001 / $5" : "Cost ~USD 0.000632 / USD 5");
  if (client==="desktop") assert.match(button["aria-description"],/USD 0\.000632 estimated/);
  ui.receive({type:"cost",cost:{...tiny,budget:{currency:"USD",amount:0.0008}}});
  assert.equal(button.textContent,client==="desktop" ? "~$0.000632 / $0.0008" : "Cost ~USD 0.000632 / USD 0.0008");
  if (client==="desktop") assert.match(button["aria-description"],/Spending limit USD 0\.0008/);
  const cost=summarizeCosts([
    {cost:{source:"estimated",amount:0.0123,currency:"USD"}},
    {cost:{source:"measured",amount:0.2,currency:"EUR"}},
    {cost:{source:"unknown"}},
  ]);
  ui.receive({type:"cost",cost:{...cost,budget}});
  assert.equal(button.textContent,"Cost ~USD 0.0123 / USD 5 · EUR 0.2 · partial cost");
  if(client==="desktop") assert.match(button["aria-description"],/EUR 0\.2 reported.*USD 0\.0123 estimated.*1 unpriced call/);
  else assert.equal(button["aria-description"],undefined);
  ui.click("editConversationBudget");
  assert.equal(ui.active(),"insightsDialog");
  assert.equal(ui.get("usageBudgetDetails").open,true);
  assert.equal(ui.get("budgetAmount").disabled,true);
  const state={type:"requestInsights",conversationKey,requests:[],inferences:[]};
  ui.receive({...state,budget,cost:{...cost,budget},ticket:ui.sent.at(-1).ticket});
  assert.equal(ui.get("budgetAmount").disabled,false);
  ui.get("budgetAmount").value="";
  ui.get("budgetForm").onsubmit({preventDefault(){}});
  assert.equal(ui.sent.at(-1).type,"setConversationBudget");
  assert.equal(ui.sent.at(-1).budget,null);
  ui.receive({...state,budget:null,cost,ticket:ui.sent.at(-1).ticket});
  ui.click("closeInsights");
  assert.equal(button.textContent,"Cost EUR 0.2 + ~USD 0.0123 / Unlimited · partial cost");
  ui.receive({type:"clear"});
  assert.equal(button.textContent,"Cost — / —");
  assert.equal(button.disabled,true);
});

for (const client of ["desktop","editor"]) test(client+" searches request snapshots and scopes threshold changes to the selected conversation",()=>{
  const ui=view(client), conversationKey="selected";
  ui.receive({type:"ready",sessions:[],conversationKey,modelCatalog:[],presets:[],favoriteModels:[]});
  ui.click("openInsights");
  assert.ok(ui.sent.some(message=>message.type==="getRequestInsights" && message.conversationKey===conversationKey));
  const state={type:"requestInsights",conversationKey,requests:[{kind:"completion",model:"model",at:"now",
    truncated:true,sections:[{label:"Workspace",text:"Workspace [x] or workspace [X] instructions",truncated:true},{label:"user",text:"workspace"}]}],budget:{currency:"USD",amount:2}};
  ui.receive(state);
  ui.receive({...state,conversationKey:"old",budget:null});
  assert.equal(ui.get("budgetAmount").value,"2");
  ui.get("requestSearch").value="workspace";
  ui.get("requestSearch").oninput();
  assert.equal(ui.get("requestPreviews").children[0].open,true);
  const search=ui.get("requestSearch"), count=ui.get("requestMatchCount");
  assert.equal(count.textContent,"1 of 4");
  const enter=shiftKey=>search.onkeydown({key:"Enter",shiftKey,preventDefault(){}});
  enter(true);
  assert.equal(count.textContent,"4 of 4");
  enter(false);
  assert.equal(count.textContent,"1 of 4");
  search.value="[x]";
  search.oninput();
  assert.equal(count.textContent,"1 of 2");
  const group=ui.get("requestPreviews").children[0], body=group.children[2];
  assert.deepEqual(Array.from(body.children.filter(node=>node.textContent),node=>node.textContent),["[x]","[X]"]);
  assert.equal(body.children.at(-1),"\n[Preview shortened]");
  assert.equal(group.children[0].children.at(-1)," · shortened preview");
  ui.click("nextRequestMatch");
  assert.equal(body.children[3].ariaCurrent,"true");
  ui.click("previousRequestMatch");
  assert.equal(body.children[1].ariaCurrent,"true");
  group.open=false; group.ontoggle();
  assert.equal(count.textContent,"0 matches");
  assert.equal(ui.get("nextRequestMatch").disabled,true);
  ui.get("requestSearch").value="unmatched";
  ui.get("requestSearch").oninput();
  assert.equal(ui.get("requestPreviews").textContent,"No matching sections.");
  ui.get("budgetAmount").value="3";
  ui.get("budgetForm").onsubmit({preventDefault(){}});
  const message=ui.sent.at(-1);
  assert.equal(message.type,"setConversationBudget");
  assert.equal(message.conversationKey,conversationKey);
  assert.deepEqual({...message.budget},{currency:"USD",amount:3});
  assert.equal(message.previousBudget.amount,2);
  ui.receive({type:"clear"});
  assert.equal(ui.get("budgetAmount").value,"");
  assert.equal(ui.get("requestPreviews").childElementCount,0);
});

for (const mode of ["desktop","desktop tab","editor"]) test(mode+" restores schedule drafts per conversation across reloads and clears only the committed revision",()=>{
  const saved=new Map();
  function open(id) {
    const ui=view(mode==="editor"?"editor":"desktop",{saved,secondary:mode==="desktop tab"});
    ui.receive({type:"location",workspaceKey:"project",draftKey:"project."+id,conversationKey:id});
    ui.receive({type:"ready",sessions:[{sessionId:id}],sessionId:id,conversationKey:id,modelCatalog:[],favoriteModels:[],presets:[]});
    ui.click("manageSchedule");
    return ui;
  }
  const first=open("one");
  const prompt=first.get("schedulePrompt");
  prompt.value="Check the published release.";
  prompt.oninput({target:prompt});
  assert.equal(open("two").get("schedulePrompt").value,"");
  const restored=open("one");
  assert.equal(restored.get("schedulePrompt").value,prompt.value);
  assert.equal(restored.get("scheduleDraftStatus").textContent,"Draft · not scheduled");
  const newer=restored.get("schedulePrompt");
  newer.value="Keep my newer draft.";
  newer.oninput({target:newer});
  first.get("scheduleForm").onsubmit({preventDefault(){}});
  const submitted=first.sent.at(-1);
  assert.ok(submitted.draftRevision);
  first.receive({type:"scheduleCommitted",conversationKey:"one",draftKey:"project.one",draftRevision:submitted.draftRevision});
  assert.equal(open("one").get("schedulePrompt").value,newer.value);
  restored.click("discardScheduleDraft");
  assert.equal(open("one").get("schedulePrompt").value,"");
  newer.value="Clear when this conversation is deleted.";
  newer.oninput({target:newer});
  restored.receive({type:"deletedChatDraft",draftKey:"project.one"});
  assert.equal(open("one").get("schedulePrompt").value,"");
});

for (const client of ["desktop","editor"]) test(client+" schedules follow-ups, shows remaining runs and cancels the displayed schedule",()=>{
  const ui = view(client), conversationKey = "selected";
  ui.receive({type:"ready",sessions:[{sessionId:"saved"}],sessionId:"saved",conversationKey,modelCatalog:[],favoriteModels:[],presets:[]});
  ui.get("prompt").value = "Inspect the build.";
  ui.receive({type:"attached",items:[{id:"file",kind:"text",name:"build.log"},{id:"source",kind:"selection",name:"main.js",label:"main.js · lines 2–5"}]});
  ui.click("manageSchedule");
  assert.equal(ui.active(),"scheduleDialog");
  assert.deepEqual({...ui.sent.at(-1)},{type:"getSchedule",conversationKey});
  assert.equal(ui.get("schedulePrompt").value,"Inspect the build.");
  assert.equal(ui.get("scheduleAttachmentNote").hidden,false);
  assert.equal(ui.get("scheduleAttachmentNote").textContent,"This follow-up sends only the message text. Your draft keeps 2 attachments.");
  assert.equal(ui.get("saveSchedule").ariaDescription,ui.get("scheduleAttachmentNote").textContent);
  assert.equal(ui.get("scheduleFrequency").value,"once");
  ui.get("scheduleInterval").value="";
  ui.get("scheduleForm").onsubmit({preventDefault(){}});
  assert.equal(ui.sent.at(-1).remaining,1);
  assert.equal("intervalMinutes" in ui.sent.at(-1),false);
  ui.get("scheduleFrequency").value="repeat";
  ui.get("scheduleFrequency").onchange();
  ui.get("scheduleCount").value = "3";
  ui.get("scheduleInterval").value = "20";
  ui.get("scheduleForm").onsubmit({preventDefault(){}});
  const request = ui.sent.at(-1);
  assert.equal(request.prompt,"Inspect the build.");
  assert.equal("attachments" in request,false);
  assert.equal(request.type,"createSchedule");
  assert.equal(request.conversationKey,conversationKey);
  assert.ok(request.nextAt>Date.now());
  assert.equal(request.remaining,3);
  assert.equal(request.intervalMinutes,20);
  ui.receive({type:"scheduleState",conversationKey,item:{...request,id:"original"}});
  ui.receive({type:"scheduleState",conversationKey:"previous",item:null});
  assert.match(ui.get("manageSchedule").textContent,/3 remaining/);
  ui.click("cancelSchedule");
  assert.deepEqual({...ui.sent.at(-1)},{type:"cancelSchedule",conversationKey,id:"original"});
  ui.receive({type:"scheduleState",conversationKey,item:null});
  assert.equal(ui.get("scheduleForm").hidden,false);
  assert.equal(ui.get("cancelSchedule").hidden,true);
  ui.receive({type:"clear"});
  assert.equal(ui.get("scheduleAttachmentNote").hidden,true);
  assert.equal(ui.get("scheduleAttachmentNote").textContent,"");
  assert.equal(ui.get("schedulePrompt")["aria-describedby"],"scheduleLength");
});

for (const client of ["desktop","editor"]) test(client+" refuses a nonexistent local time and preserves an existing DST overlap",t=>{
  const previousZone=process.env.TZ;
  process.env.TZ="America/New_York";
  t.after(()=>{if (previousZone===undefined) delete process.env.TZ; else process.env.TZ=previousZone;});
  const ui=view(client), conversationKey="dst";
  ui.receive({type:"ready",sessions:[{sessionId:"saved"}],sessionId:"saved",conversationKey,modelCatalog:[],favoriteModels:[],presets:[]});
  // The second 01:30 after the clocks fall back is one hour later than the default interpretation.
  const item={id:"saved",prompt:"Saved follow-up",nextAt:Date.parse("2030-11-03T01:30:00.250-05:00"),remaining:1,intervalMinutes:20};
  ui.receive({type:"scheduleState",conversationKey,item});
  ui.click("manageSchedule");
  ui.click("editSchedule");
  const at=ui.get("scheduleAt"), submit=()=>ui.get("scheduleForm").onsubmit({preventDefault(){}});
  at.value="2030-03-10T02:30";
  at.oninput();
  submit();
  assert.ok(!ui.sent.some(message=>message.type==="editSchedule"));
  assert.match(ui.get("scheduleStatus").textContent,/local time/i);
  at.value="2030-11-03T01:30";
  at.oninput();
  submit();
  assert.equal(ui.sent.at(-1).nextAt,item.nextAt);
});

for (const client of ["desktop","editor"]) test(client+" preserves open-ended calendar recurrence while editing its prompt",()=>{
  const ui=view(client), conversationKey="editingCron";
  ui.receive({type:"ready",sessions:[{sessionId:"saved"}],sessionId:"saved",conversationKey,modelCatalog:[],favoriteModels:[],presets:[]});
  const item={id:"saved",prompt:"Check build",nextAt:Date.now()+60000,remaining:null,cron:"0 9 * * 1-5"};
  ui.receive({type:"scheduleState",conversationKey,item});
  assert.match(ui.get("manageSchedule").textContent,/until cancelled/);
  ui.click("manageSchedule");
  ui.click("editSchedule");
  assert.equal(ui.get("scheduleFrequency").value,"open");
  assert.match(ui.get("schedulePreview").textContent,/0 9 \* \* 1-5/);
  ui.get("scheduleForm").onsubmit({preventDefault(){}});
  assert.equal(ui.sent.at(-1).remaining,null);
  assert.equal(ui.sent.at(-1).expected.id,item.id);
});

for (const client of ["desktop","editor"]) test(client+" keeps a stale edit visible and lets the user review a concurrently advanced schedule",()=>{
  const ui=view(client), conversationKey="editing";
  ui.receive({type:"ready",sessions:[{sessionId:"saved"}],sessionId:"saved",conversationKey,modelCatalog:[],favoriteModels:[],presets:[]});
  const item={id:"saved",prompt:"Saved follow-up",nextAt:Date.now()+60000,remaining:2,intervalMinutes:6};
  ui.receive({type:"scheduleState",conversationKey,item});
  ui.click("manageSchedule");
  ui.click("editSchedule");
  const prompt=ui.get("schedulePrompt");
  prompt.value="An in-progress edit";
  prompt.oninput({target:prompt});
  ui.receive({type:"scheduleState",conversationKey,item});
  assert.equal(prompt.value,"An in-progress edit");
  const latest={...item,nextAt:item.nextAt+360000,remaining:1};
  ui.receive({type:"scheduleState",conversationKey,item:latest});
  assert.equal(prompt.value,"An in-progress edit");
  assert.equal(ui.get("saveSchedule").disabled,true);
  assert.match(ui.get("scheduleStatus").textContent,/schedule changed/);
  ui.get("scheduleForm").onsubmit({preventDefault(){}});
  assert.ok(!ui.sent.some(message=>message.type==="editSchedule"));
  ui.click("cancelScheduleEdit");
  assert.match(ui.get("scheduledDetails").textContent,/1 remaining/);
  ui.click("editSchedule");
  assert.equal(prompt.value,"Saved follow-up");
  assert.equal(ui.get("scheduleFrequency").value,"once");
  assert.equal(ui.get("scheduleCount").disabled,true);
});

for (const client of ["desktop","editor"]) test(client+" reserves one composer for a scheduled or foreground turn in either arrival order",()=>{
  const ui = view(client), conversationKey = "selected";
  ui.receive({type:"ready",sessions:[{sessionId:"saved"}],sessionId:"saved",conversationKey,modelCatalog:[],favoriteModels:[],presets:[]});
  const offer = {type:"scheduleDue",conversationKey,id:"schedule"};
  const prompt = ui.get("prompt");
  prompt.value = "Keep this foreground draft";
  ui.receive(offer);
  assert.deepEqual({...ui.sent.at(-1)},{type:"takeScheduled",conversationKey,id:offer.id});
  ui.get("form").onsubmit({preventDefault(){}});
  assert.equal(prompt.value,"Keep this foreground draft");
  assert.equal(ui.sent.filter(m=>m.type==="run").length,0);
  ui.receive({...offer,type:"scheduleReleased"});
  ui.get("form").onsubmit({preventDefault(){}});
  assert.equal(ui.sent.at(-1).prompt,"Keep this foreground draft");
  // The host hasn't acknowledged the foreground run yet.
  ui.receive(offer);
  assert.equal(ui.sent.filter(m=>m.type==="takeScheduled").length,1);
});

for (const client of ["desktop","editor"]) test(client+" runs a saved schedule even when the foreground draft's routing profile is unavailable",()=>{
  const ui=view(client), conversationKey="selected";
  ui.receive({type:"ready",sessions:[{sessionId:"saved"}],sessionId:"saved",conversationKey,
    modelCatalog:[],favoriteModels:[],presets:["watch"],selectedPreset:"removed"});
  const prompt=ui.get("prompt");
  prompt.value="Keep my unfinished draft";
  const item={id:"scheduled",prompt:"Check build status",nextAt:Date.now(),remaining:1,intervalMinutes:5,profile:"watch"};
  ui.receive({type:"scheduleState",conversationKey,item});
  assert.equal(ui.get("send").disabled,true);
  const offer={type:"scheduleDue",conversationKey,id:item.id};
  ui.receive(offer);
  ui.receive(offer);
  assert.deepEqual(ui.sent.filter(m=>m.type==="takeScheduled").map(m=>m.id),[item.id]);
  ui.receive({...offer,type:"scheduleReleased"});
  assert.equal(ui.get("send").disabled,true);
  assert.equal(prompt.value,"Keep my unfinished draft");
});

for (const client of ["desktop","editor"]) test(client+" keeps an oversized scheduled draft intact and blocks submission until it fits",()=>{
  const ui=view(client), submit=()=>ui.get("scheduleForm").onsubmit({preventDefault(){}});
  const original="x".repeat(9000)+"!";
  ui.get("prompt").value=original;
  ui.click("manageSchedule");
  const message=ui.get("schedulePrompt");
  assert.equal(message.value,original);
  assert.match(ui.get("scheduleLength").textContent,/1,001 characters/);
  assert.equal(ui.get("saveSchedule").disabled,true);
  submit();
  assert.equal(ui.sent.some(entry=>entry.type==="createSchedule"),false);
  message.value=original.slice(-8000);
  message.oninput({target:message});
  assert.equal(ui.get("saveSchedule").disabled,false);
  submit();
  assert.equal(ui.sent.at(-1).prompt,message.value);
  assert.equal(ui.get("prompt").value,original);
});

test("Desktop enables inline restart after the resumed conversation becomes ready",async()=>{
  const transcript=(await Promise.all(["../media/transcript.js","../../desktop/media/transcript.js"].map(file=>
    fs.readFile(new URL(file,import.meta.url),"utf8")))).join("\n");
  const ui=view("desktop",{transcriptSource:transcript}),chat=ui.get("chat");
  const descendants=node=>[node,...(node.children ?? []).flatMap(descendants)];
  chat.querySelectorAll=selector=>descendants(chat).filter(node=>selector.split(",").includes("."+node.className));
  const sessionId="source", conversationKey="restored";
  ui.receive({type:"clear"});
  ui.receive({type:"resumed",sessionId,history:[
    {role:"user",text:"Try again",index:8},
    {role:"user",text:"What does that mean?",index:9,sideQuestion:true},
    {role:"user",text:"Keep the fixture.",index:11,steering:true},
  ]});
  const buttons=chat.querySelectorAll(".restart-from-here");
  assert.equal(buttons.length,1);
  assert.deepEqual(chat.children.map(row=>row.dataset.messageIndex),["8","9","11"]);
  const [restart]=buttons;
  const [more]=chat.querySelectorAll(".prompt-more");
  assert.equal(more.popoverTargetElement.children[0],restart);
  assert.equal(more.disabled,true);
  assert.equal(restart.disabled,true);
  ui.receive({type:"ready",sessions:[{sessionId}],sessionId,conversationKey,modelCatalog:[],favoriteModels:[],presets:[]});
  assert.equal(restart.disabled,false);
  assert.equal(more.disabled,false);
  restart.onclick();
  assert.equal(ui.sent.at(-1).type,"restartPoints");
  assert.equal(ui.sent.at(-1).conversationKey,conversationKey);
  ui.receive({type:"restartPoints",restartTicket:ui.sent.at(-1).restartTicket,
    points:[{turn:1,index:0,text:"Earlier task"},{turn:2,index:8,text:"Try again"}]});
  assert.equal(ui.sent.at(-1).type,"previewRestart");
  assert.equal(ui.sent.at(-1).turn,2);
});

test("Desktop waits for New draft navigation before accepting typing or a send",()=>{
  const ui=view("desktop"), prompt=ui.get("prompt");
  const location=(id)=>ui.receive({type:"location",workspaceKey:"project",draftKey:"project."+id,conversationKey:id});
  const ready=id=>ui.receive({type:"ready",sessions:[],modelCatalog:[],favoriteModels:[],presets:[],conversationKey:id});
  const type=text=>{assert.equal(!!prompt.readOnly,false);prompt.value=text;prompt.oninput();};
  location("saved"); ready("saved"); type("Unsent follow-up");
  ui.click("new");
  assert.deepEqual({...ui.sent.at(-1)},{type:"new",workspaceKey:"project"});
  assert.equal(prompt.readOnly,true);
  assert.equal(ui.get("send").disabled,true);
  ui.receive({type:"clear"});
  assert.equal(prompt.readOnly,true);
  location("new"); ready("new");
  ui.receive({type:"newDraftSettled"});
  assert.equal(prompt.value,"");
  type("New draft");
  location("saved"); ready("saved");
  assert.equal(prompt.value,"Unsent follow-up");

  // A failed settings write leaves the previous conversation editable.
  ui.click("new");
  ui.receive({type:"error",message:"Cannot save settings"});
  ui.receive({type:"newDraftSettled"});
  type("Recovered follow-up");
  // A missing provider at first setup still permits drafting after location.
  ui.click("new"); location("new");
  ui.receive({type:"desktopSetup",workspace:"example",profileName:""});
  ui.receive({type:"error",message:"Choose a provider profile"});
  ui.receive({type:"newDraftSettled"});
  assert.equal(prompt.value,"New draft");
  type("Continue drafting");
  assert.equal(ui.get("send").disabled,true);
});

test("Desktop preserves paused edits, queue order and the composer across conversations and restart",()=>{
  const saved = new Map(), makeView=()=>view("desktop",{saved,withQueue:true});
  let ui=makeView();
  function select(id,adoptFrom) {
    ui.receive({type:"location",workspace:"repo",workspaceKey:"repo",draftKey:"repo."+id,conversationKey:id,adoptFrom});
    ui.receive({type:"ready",sessions:[],modelCatalog:[],favoriteModels:[],presets:[],sessionId:id,conversationKey:id});
  }
  const enter=text=>{ui.get("prompt").value=text;ui.get("prompt").oninput();};
  const add=(text,action="queueTurn")=>{enter(text);ui.click(action);};
  const rows=()=>ui.get("pendingTurns").children;
  const summary=i=>rows()[i].children[0];
  const label=i=>summary(i).children[1].textContent;
  const action=(i,name)=>rows()[i].children.at(-1).children.find(button=>button["aria-label"]===name || button.textContent===name);
  function settle(outcome="complete") {
    ui.receive({type:"finished",outcome});
    ui.receive({type:"runSettled",outcome,conversationKey:"task"});
  }
  select("new");
  ui.receive({type:"running",conversationKey:"task"});
  add("Read only.","steerTurn"); add("First."); add("Second.");
  ui.click("pauseFollowups");
  assert.equal(ui.get("followupQueueState").textContent,"Paused");
  ui.click("pauseFollowups");
  assert.equal(ui.get("followupQueueState").textContent,"Automatic");
  assert.equal(ui.sent.filter(m=>m.type==="run").length,0);
  select("saved","repo.new");
  summary(0).onclick();
  assert.equal(action(0,"Edit"),undefined);
  summary(2).onclick();
  action(2,"Move up").onclick();
  assert.deepEqual(rows().map((_,i)=>label(i)),["Steering pending · Read only.","Second.","First."]);
  action(1,"Edit").onclick();
  const input=rows()[1].children[1];
  const revised="Compare all the rows.\n"+"Include the complete input. ".repeat(9).trim();
  input.value=revised;input.oninput();
  enter("Independent draft");
  assert.equal(ui.get("pauseFollowups").disabled,true);
  ui.receive({type:"steeringReceived",conversationKey:"task",items:[ui.sent.find(m=>m.type==="steer")]});
  settle();
  assert.equal(rows().length,2);
  assert.equal(ui.sent.filter(m=>m.type==="run").length,0);
  select("other");
  assert.equal(rows().length,0);
  ui=makeView();select("saved");
  assert.equal(rows()[0].children[1].value,revised);
  assert.equal(ui.get("followupQueueState").textContent,"Paused");
  assert.equal(ui.get("prompt").value,"Independent draft");
  action(0,"Save").onclick();
  assert.equal(label(0),revised);
  action(0,"Send next").onclick();
  assert.deepEqual(ui.sent.filter(m=>m.type==="run").map(m=>m.prompt),[revised]);
  ui.receive({type:"running",conversationKey:"task"});settle();
  assert.equal(rows().length,1);
  assert.equal(ui.get("followupQueueState").textContent,"Paused");
  ui.click("pauseFollowups");
  assert.deepEqual(ui.sent.filter(m=>m.type==="run").map(m=>m.prompt),[revised,"First."]);
  assert.equal(ui.get("prompt").value,"Independent draft");

  // An unacknowledged steering correction becomes a held follow-up on interruption.
  ui.receive({type:"running",conversationKey:"task"});
  add("Check settings.","steerTurn");add("Verify build.");
  settle("cancelled");
  summary(1).onclick();
  assert.equal(action(1,"Move up").disabled,false);
  action(1,"Move up").onclick();
  assert.deepEqual(rows().map((_,i)=>label(i)),["Verify build.","Check settings."]);
  assert.equal(ui.get("followupQueueState").textContent,"Held");
});

for (const client of ["desktop","editor"]) test(client+" restores the saved chat's model in a new panel",()=>{
  const ui=view(client,{secondary:true}), catalog=[{id:"sample",displayName:"Sample"}];
  const select=(key,model)=>{
    ui.receive({type:"location",workspaceKey:"repo",draftKey:"repo."+key,conversationKey:key});
    ui.receive({type:"ready",sessions:[],modelCatalog:catalog,presets:[],favoriteModels:[],
      sessionId:key,conversationKey:key,conversationModel:model});
  };
  select("one","sample");
  assert.equal(ui.get("models").value,"sample");
  ui.click("modelAutomatic");
  const change=ui.sent.findLast(m=>m.type==="setConversationModel");
  assert.deepEqual([change.conversationKey,change.model],["one",""]);
  select("two","retired");
  ui.receive({type:"conversationModel",conversationKey:"one",ticket:change.ticket,model:""});
  assert.equal(ui.get("models").value,"retired");
  assert.equal(ui.get("send").disabled,true);
  select("one","");
  assert.equal(ui.get("models").value,"");
  assert.equal(ui.get("draftModelNotice").hidden,true);
});

test("Desktop undo keeps follow-ups in order as earlier items dispatch and new items arrive",()=>{
  for (const [original,removed,expected] of [
    [["A","B","C"],"B",["B","C","D"]],
    [["A","B","C"],"C",["B","C","D"]],
    [["A","B"],"B",["B","D"]],
  ]) {
    const saved=new Map(), ui=view("desktop",{saved,withQueue:true});
    ui.receive({type:"location",workspaceKey:"repo",draftKey:"repo.saved",conversationKey:"saved"});
    ui.receive({type:"ready",sessions:[],modelCatalog:[],favoriteModels:[],presets:[],sessionId:"saved",conversationKey:"saved"});
    const rows=()=>ui.get("pendingTurns").children;
    const queue=text=>{ui.get("prompt").value=text;ui.click("queueTurn");};
    const settle=conversationKey=>{
      ui.receive({type:"finished",outcome:"complete",conversationKey});
      ui.receive({type:"runSettled",outcome:"complete",conversationKey});
    };
    ui.receive({type:"running",conversationKey:"initial"});
    original.forEach(queue);
    const index=original.indexOf(removed);
    rows()[index].children[0].onclick();
    rows()[index].children.at(-1).children.find(button=>button["aria-label"]==="Remove follow-up").onclick();
    settle("initial");
    ui.receive({type:"running",conversationKey:"first"});
    queue("D");
    ui.click("undoFollowupRemoval");
    settle("first");
    assert.equal(ui.get("followupQueueState").textContent,"Paused");
    assert.deepEqual(ui.sent.filter(m=>m.type==="run").map(m=>m.prompt),["A"]);
    assert.deepEqual(rows().map(row=>row.children[0].children[1].textContent),expected);
    assert.deepEqual(JSON.parse(saved.get("codefactory.draft.repo.saved.pending")).map(item=>item.text),expected);
  }
});

test("Desktop sends a resumed queue once after a scheduled reservation is released",()=>{
  const conversationKey="saved", draftKey="repo.saved";
  const key="codefactory.draft."+draftKey;
  const pending=[{id:"first",kind:"queue",text:"Check the totals."}];
  const saved=new Map([[key+".pending",JSON.stringify(pending)],[key+".model","removed-model"]]);
  const ui=view("desktop",{saved,withQueue:true});
  const ready={type:"ready",sessions:[],modelCatalog:[],favoriteModels:[],presets:[],sessionId:conversationKey,conversationKey};
  ui.receive({type:"location",workspaceKey:"repo",draftKey,conversationKey});
  ui.receive(ready);
  assert.equal(ui.get("draftModelNotice").hidden,false);
  assert.equal(ui.get("pauseFollowups").disabled,true);
  const offer={type:"scheduleDue",conversationKey,id:"scheduled"};
  ui.receive(offer);
  assert.equal(ui.sent.at(-1).type,"takeScheduled");
  ui.receive({...offer,type:"scheduleReleased"});
  assert.equal(ui.get("pauseFollowups").disabled,true);
  saved.delete(key+".model");
  ui.receive(ready);
  assert.equal(ui.get("pauseFollowups").disabled,false);
  ui.receive(offer);
  assert.equal(ui.sent.at(-1).type,"takeScheduled");
  ui.click("pauseFollowups");
  const runs=()=>ui.sent.filter(message=>message.type==="run");
  assert.equal(runs().length,0);
  ui.receive({...offer,type:"scheduleReleased"});
  ui.receive({...offer,type:"scheduleReleased"});
  assert.deepEqual(runs().map(message=>[message.prompt,message.queued]),[["Check the totals.",true]]);
});

function queuedImage() {
  const item={id:"first",kind:"queue",text:"Inspect this image",fileScope:"repo.saved",
    attachments:[{id:"file",kind:"image",label:"test.png"}]};
  const saved=new Map([["codefactory.draft.repo.saved.pending",JSON.stringify([item])]]);
  const checks=[];
  const ui=view("desktop",{saved,withQueue:true,queueFiles:request=>new Promise((resolve,reject)=>{
    checks.push({request,resolve,reject});
  })});
  const open=id=>{
    ui.receive({type:"location",workspaceKey:"repo",draftKey:"repo."+id,conversationKey:id});
    ui.receive({type:"ready",sessions:[],modelCatalog:[],favoriteModels:[],presets:["new"],sessionId:id,conversationKey:id});
  };
  open("saved");
  return {...ui,checks,open,runs:()=>ui.sent.filter(m=>m.type==="run")};
}

test("Desktop holds a queued image if another window takes the conversation during validation",async()=>{
  const ui=queuedImage();
  ui.click("pauseFollowups");
  assert.equal(ui.checks.length,1);
  ui.receive({type:"conversationTabs",peerRunning:true});
  ui.checks[0].resolve();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(ui.runs().length,0);
  assert.equal(ui.get("followupQueueState").textContent,"Held");
  assert.equal(ui.get("pauseFollowups").disabled,true);

  ui.receive({type:"conversationTabs",peerRunning:false});
  assert.equal(ui.get("pauseFollowups").textContent,"Resume queue");
  assert.equal(ui.get("pauseFollowups").disabled,false);
  assert.equal(ui.checks.length,1);
  ui.click("pauseFollowups");
  assert.equal(ui.checks.length,2);
  ui.checks[1].resolve();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(ui.runs().map(m=>[m.prompt,m.queueFiles.id]),[["Inspect this image","first"]]);
});

test("Desktop rechecks queued images on the latest route after a stale success or rejection",async()=>{
  for (const change of ["preset","model"]) {
    const ui=queuedImage();
    ui.click("pauseFollowups"); // Resume the restored queue.
    assert.equal(ui.checks.length,1);
    if (change==="preset") {
      ui.get("presets").value="new";
      ui.get("presets").onchange();
      ui.receive({type:"routingPreset",presets:["new"],preset:"new",conversationKey:"saved"});
      ui.checks[0].resolve();
    } else {
      ui.get("models").value="camera";
      ui.checks[0].reject(new Error("Old model cannot accept images"));
    }
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(ui.runs().length,0);
    assert.equal(ui.checks.length,2);
    const key=change==="preset" ? "profile" : "model", expected=change==="preset" ? "new" : "camera";
    assert.equal(ui.checks[1].request[key],expected);
    assert.doesNotMatch(ui.get("status").textContent || "",/Old model/);
    ui.checks[1].resolve();
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(ui.runs().map(m=>[m.prompt,m[key]]),[["Inspect this image",expected]]);
  }
});

test("Desktop waits for a preset save before retrying an automatic attachment check",async()=>{
  for (const action of ["save","pause","navigate","fail first","fail last"]) {
    const ui=queuedImage();
    ui.click("pauseFollowups");
    ui.get("presets").value="new";
    ui.get("presets").onchange();
    const fail=action.startsWith("fail");
    const finishSave=()=>ui.receive({type:"routingPreset",presets:["new"],conversationKey:"saved",
      preset:fail ? "" : "new",error:fail ? "Profile could not be saved" : undefined});
    if (action==="fail first") finishSave();
    ui.checks[0].resolve();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(ui.runs().length,0,action);
    assert.equal(ui.checks.length,1,action);
    if (action==="pause") ui.click("pauseFollowups");
    if (action==="navigate") ui.open("different");
    if (action!=="fail first") finishSave();
    if (action==="save") {
      assert.equal(ui.checks.length,2);
      assert.equal(ui.checks[1].request.profile,"new");
      ui.checks[1].resolve();
      await new Promise(resolve=>setImmediate(resolve));
      assert.deepEqual(ui.runs().map(m=>m.profile),["new"]);
    } else {
      assert.equal(ui.checks.length,1,action);
      assert.equal(ui.runs().length,0,action);
      if (fail) assert.equal(ui.get("followupQueueState").textContent,"Held");
    }
  }
});

test("Desktop never starts a stale attachment check's send after pause, stop, navigation or a manual request",async()=>{
  for (const action of ["pause","stop","navigate","manual"]) {
    const ui=queuedImage();
    const rows=()=>ui.get("pendingTurns").children;
    const sendNext=()=>rows()[0].children.at(-1).children.find(button=>button.textContent==="Send next").onclick();
    if (action==="manual") {
      rows()[0].children[0].onclick();
      sendNext();
    } else ui.click("pauseFollowups");
    ui.get("models").value="camera";
    if (action==="pause") ui.click("pauseFollowups");
    if (action==="stop") {
      ui.receive({type:"running",conversationKey:"other"});
      ui.receive({type:"finished",outcome:"cancelled",conversationKey:"other"});
      ui.receive({type:"runSettled",outcome:"cancelled",conversationKey:"other"});
    }
    if (action==="navigate") ui.open("different");
    ui.checks[0].resolve();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(ui.checks.length,1,action);
    assert.equal(ui.runs().length,0,action);
    if (action==="manual") {
      assert.equal(ui.get("followupQueueState").textContent,"Held");
      assert.match(ui.get("status").textContent,/Send next again/);
      sendNext();
      assert.equal(ui.checks[1].request.model,"camera");
      ui.checks[1].resolve();
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(ui.runs().length,1);
    }
  }
});

test("Desktop retries a failed queued follow-up without consuming an attachment-only composer draft",()=>{
  const ui=view("desktop",{withQueue:true});
  const ready={type:"ready",sessions:[],modelCatalog:[],favoriteModels:[],presets:[],sessionId:"saved",conversationKey:"saved"};
  ui.receive({type:"location",workspaceKey:"repo",draftKey:"repo.saved",conversationKey:"saved"});
  ui.receive(ready);
  ui.receive({type:"attached",items:[{kind:"image",name:"draft.png"}]});
  const settle=(key,outcome)=>{
    ui.receive({type:"finished",outcome,conversationKey:key});
    ui.receive({type:"runSettled",outcome,conversationKey:key});
  };
  ui.receive({type:"running",conversationKey:"initial"});
  for (const text of ["First follow-up","Second follow-up"]) {
    ui.get("prompt").value=text;ui.click("queueTurn");
  }
  settle("initial","complete");
  const runs=()=>ui.sent.filter(message=>message.type==="run");
  assert.equal(runs().length,1);
  ui.receive({type:"running",conversationKey:"queued"});
  ui.receive({type:"sendFailed",prompt:"First follow-up",index:3,problem:"Provider offline"});
  settle("queued","failed");
  assert.equal(ui.get("prompt").value,"");
  const rows=()=>ui.get("pendingTurns").children;
  assert.deepEqual(rows().map(row=>row.children[0].children[1].textContent),["First follow-up","Second follow-up"]);
  assert.equal(ui.get("followupQueueState").textContent,"Held");
  assert.equal(runs().length,1);
  rows()[0].children[0].onclick();
  rows()[0].children.at(-1).children.find(button=>button.textContent==="Send next").onclick();
  assert.deepEqual(runs().map(message=>[message.prompt,message.queued]),[["First follow-up",true],["First follow-up",true]]);
  assert.equal(ui.get("prompt").value,"");
});

test("desktop meters recorded spending only in the threshold currency and keeps unknown and extra charges visible",()=>{
  const ui=view("desktop"), budget={currency:"USD",amount:5}, meter=ui.get("usageSpendingMeter");
  ui.click("openInsights");
  const update=(entries,limit=budget)=>ui.receive({type:"cost",cost:{...summarizeCosts(entries),budget:limit}});
  const usd={cost:{source:"measured",amount:.805,currency:"USD"}};
  const eur={cost:{source:"estimated",amount:12,currency:"EUR"}};
  const unknown={cost:{source:"unknown"}};
  update([usd]);
  assert.equal(ui.get("insightCost").textContent,"USD 0.805 / 5");
  assert.equal(ui.get("usageSpendingShare").textContent,"16.1%");
  assert.equal(ui.get("usageRemaining").textContent,"USD 4.195 left");
  assert.equal(ui.get("usageRemaining").hidden,false);
  assert.equal(ui.get("usageSpendingShare").hidden,false);
  assert.equal(meter["aria-valuetext"],"USD 0.805 of USD 5 · 16.1%");
  assert.equal(meter.value,.161);
  assert.equal(meter.dataset.reached,"false");
  assert.equal(ui.get("usageCostDetails").hidden,true);
  update([usd,eur,unknown]);
  assert.equal(meter.value,.161);
  assert.equal(ui.get("usageRemaining").hidden,true);
  assert.equal(ui.get("usageCostDetails").hidden,false);
  assert.match(ui.get("usageCostDetails").textContent,/EUR 12 estimated.*USD 0.805 reported.*1 unpriced call/);
  update([eur],{currency:"EUR",amount:10});
  assert.equal(meter.value,1);
  assert.equal(meter.dataset.reached,"true");
  assert.equal(ui.get("usageSpendingShare").textContent,"120%");
  assert.equal(ui.get("usageRemaining").textContent,"~EUR 2 over limit");
  assert.equal(ui.get("usageRemaining").hidden,false);
  assert.match(meter["aria-valuetext"],/~EUR 12 of EUR 10 · 120%/);
  update([unknown]);
  assert.equal(ui.get("usageSpendingTrack").hidden,true);
  assert.match(ui.get("insightCost").textContent,/Unknown of USD 5/);
  assert.equal(ui.get("usageSpendingShare").hidden,true);
  update([usd],null);
  assert.equal(ui.get("usageSpendingTrack").hidden,true);
  assert.equal(ui.get("insightCost").textContent,"USD 0.805 reported · Unlimited");
  assert.equal(ui.get("usageSpendingShare").hidden,true);
});

test("desktop keeps ordinary model choices compact without suppressing special capabilities or search terms",()=>{
  const ui=view("desktop"), modelCatalog=[
    {id:"basic",description:"Text input"},
    {id:"large",description:"Text input · 64,000-token context",capabilitiesText:"Text input",inputCapacity:64000},
    {id:"images",description:"Text and image input"},
    {id:"tools",description:"Text input · tool use"},
  ];
  ui.receive({type:"ready",sessions:[],modelCatalog,presets:[],favoriteModels:[]});
  const rows=()=>ui.get("modelList").children;
  assert.deepEqual(rows().map(row=>row.children[0].children[0].querySelector(".model-description")?.textContent),
    [undefined,undefined,"Text and image input","Text input · tool use"]);
  ui.get("modelSearch").value="text 64,000";
  ui.get("modelSearch").oninput();
  assert.deepEqual(rows().map(row=>row.dataset.model),["large"]);
});

test("VS Code filters models using only the current draft estimate",t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const ui=view("editor"), conversationKey="scope";
  const modelCatalog=[{id:"small",inputCapacity:12000},{id:"large",inputCapacity:64000}];
  ui.receive({type:"location",workspaceKey:"repo",draftKey:"repo.saved",conversationKey});
  ui.receive({type:"ready",sessions:[],modelCatalog,presets:[],favoriteModels:[],conversationKey,sessionId:"saved"});
  const draft=text=>{
    ui.get("prompt").value=text;
    ui.get("prompt").oninput();
    t.mock.timers.tick(300);
    return ui.sent.findLast(m=>m.type==="estimateContext").ticket;
  };
  const fit=ui.get("modelFitFilter"), filters=ui.get("modelFilters");
  fit.dataset.filter="fit";
  filters.querySelectorAll=()=>[fit];
  const stale=draft("Earlier prompt"), ticket=draft("Review this change.");
  ui.receive({type:"contextEstimate",ticket:stale,estimatedTokens:100});
  assert.equal(fit.hidden,true);
  ui.receive({type:"contextEstimate",ticket,estimatedTokens:8000,pickerContextMultiplier:2});
  ui.click("models");
  assert.equal(fit.hidden,false);
  assert.equal(ui.get("modelDraftEstimate").hidden,false);
  filters.onclick({target:{closest:()=>fit}});
  const rows=()=>ui.get("modelList").children.map(row=>row.dataset.model);
  assert.deepEqual(rows(),["large"]);
  ui.click("closeModels");
  ui.receive({type:"contextEstimate",ticket:draft(""),estimatedTokens:500});
  assert.equal(fit.hidden,true);
  ui.receive({type:"contextEstimate",ticket:draft("Another prompt"),unavailable:true});
  ui.click("models");
  assert.equal(fit.hidden,true);
  assert.equal(ui.get("modelDraftEstimate").hidden,true);
  assert.deepEqual(rows(),["small","large"]);
});

test("desktop history shortcut finds failures across models and clears for a fresh conversation",()=>{
  const ui=view("desktop"), conversationKey="failed-history";
  ui.receive({type:"ready",sessions:[],conversationKey,modelCatalog:[],presets:[],favoriteModels:[]});
  ui.receive({type:"cost",cost:{calls:1,failedCalls:0}});
  assert.equal(ui.get("usageFailureLink").hidden,true);
  ui.receive({type:"cost",cost:{calls:2,failedCalls:1}});
  assert.equal(ui.get("usageFailureLink").hidden,false);
  assert.equal(ui.get("usageFailureCount").textContent,"View 1 failed call");
  ui.get("inferenceModel").value="model:other";
  ui.get("inferenceOrder").value="duration";
  ui.click("usageFailureLink");
  assert.equal(ui.get("failedInferences").value,"failed");
  assert.equal(ui.get("usageInferenceDetails").open,true);
  assert.equal(ui.get("inferenceDebug").open,true);
  assert.equal(ui.sent.at(-1).failures,true);
  assert.equal(ui.sent.at(-1).model,undefined);
  assert.equal(ui.sent.at(-1).order,undefined);
  ui.receive({type:"clear"});
  assert.equal(ui.get("usageFailureLink").hidden,true);
});

test("desktop shows configured model rates with currency and distinguishes free from missing prices",()=>{
  const ui=view("desktop"), modelCatalog=[
    {id:"priced",priceTier:"paid",pricing:{currency:"EUR",inputPerMillion:0.0015,outputPerMillion:2}},
    {id:"included",priceTier:"free"}, {id:"legacy",priceTier:"paid"}, {id:"unknown"},
  ];
  ui.receive({type:"ready",sessions:[],modelCatalog,presets:[],favoriteModels:[]});
  const [priced,free,legacy,unknown]=ui.get("modelList").children.map(row=>row.children[0].children[1]);
  assert.equal(priced.title,"EUR "+(0.0015).toLocaleString(undefined,{maximumSignificantDigits:15})+" / 2 input / output per million tokens");
  assert.equal(ui.get("modelColumns").children[1].children[0].textContent,"EUR per 1M tokens");
  assert.deepEqual(priced.children[0].children.map(rate=>rate.textContent),[(0.0015).toLocaleString(undefined,{maximumSignificantDigits:15}),"2"]);
  assert.match(priced.children[1].textContent,/^EUR .+ in · 2 out/);
  assert.equal(free.textContent,"Free");
  assert.equal(legacy.textContent,"Paid · rates unknown");
  assert.equal(unknown.textContent,"Price unknown");
});

test("desktop aligns model decimals and leaves a zero input rate distinct from a free model",()=>{
  const ui=view("desktop"),modelCatalog=[
    {id:"fraction",priceTier:"paid",pricing:{currency:"USD",inputPerMillion:0.25,outputPerMillion:3}},
    {id:"output-only",priceTier:"paid",pricing:{currency:"USD",inputPerMillion:0,outputPerMillion:1.75}}
  ];
  ui.receive({type:"ready",sessions:[],modelCatalog,presets:[],favoriteModels:[]});
  const [first,second]=ui.get("modelList").children.map(row=>row.children[0].children[1]);
  const spacer=new Intl.NumberFormat().formatToParts(1.5).find(part=>part.type==="decimal").value+"00";
  assert.equal(first.children[0].children[1].dataset.spacer,spacer);
  assert.equal(second.children[0].children[0].dataset.spacer,spacer);
  assert.equal(second.children[0].children[0].textContent,"0");
  assert.equal(second.dataset.tier,"paid");
});

test("desktop keeps mixed currency rates and paid cache-only models explicit",()=>{
  const ui=view("desktop"),modelCatalog=[
    {id:"cached",priceTier:"paid",pricing:{currency:"USD",inputPerMillion:0,outputPerMillion:0}},
    {id:"priced",priceTier:"paid",pricing:{currency:"EUR",inputPerMillion:3,outputPerMillion:10}}
  ];
  ui.receive({type:"ready",sessions:[],modelCatalog,presets:[],favoriteModels:[]});
  const [cached,priced]=ui.get("modelList").children.map(row=>row.children[0].children[1]);
  assert.equal(ui.get("modelColumns").children[1].children[0].textContent,"Rates per 1M tokens");
  assert.equal(cached.children[0].textContent,"Paid · USD");
  assert.equal(priced.children[0].textContent,"EUR");
  assert.deepEqual(priced.children[1].children.map(rate=>rate.textContent),["3","10"]);
});

for (const pinned of ["large","small"]) test("desktop checks the draft model's reply limit over the pinned "+pinned+" model",t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const ui=view("desktop"), warning=ui.get("replyWarning"), prompt=ui.get("prompt");
  const modelCatalog=[{id:"small",maxOutputTokens:512,inputCapacity:4000},{id:"large",maxOutputTokens:4000,inputCapacity:4000}];
  ui.receive({type:"location",workspaceKey:"project",draftKey:"project.saved",conversationKey:"scope"});
  ui.receive({type:"ready",sessions:[],conversationKey:"scope",sessionId:"saved",conversationModel:pinned,modelCatalog,favoriteModels:[],presets:[]});
  Object.assign(ui.get("replyEstimate"),{value:"1000",valueAsNumber:1000,validity:{valid:true}});
  function estimate(directive) {
    prompt.value=(directive ? "/model "+directive+" " : "")+"Review the code.";
    prompt.oninput();
    t.mock.timers.tick(300);
    const {ticket}=ui.sent.findLast(m=>m.type==="estimateContext");
    ui.receive({type:"contextEstimate",ticket,model:directive || pinned,estimatedTokens:200,inputLimit:4000,
      ...(directive && {requestedModel:directive,modelDirectiveRange:[7,7+directive.length]})});
  }
  const override=pinned==="small" ? "large" : "small";
  estimate(override);
  assert.equal(ui.get("modelLabel").textContent,"Draft · "+override);
  assert.equal(warning.hidden,override==="large");
  assert.equal(ui.get("models").value,pinned);
  estimate();
  assert.equal(warning.hidden,pinned==="large");
});

test("desktop separates the next-request share from exact input and conversation spending",t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const ui=view("desktop"), button=ui.get("openInsights"), summary=ui.get("usageContextLabel");
  ui.receive({type:"location",workspaceKey:"project",draftKey:"project.new",conversationKey:"scope"});
  ui.receive({type:"ready",sessions:[],modelCatalog:[],favoriteModels:[],presets:[],conversationKey:"scope"});
  ui.click("openInsights");
  function report(estimate) {
    ui.get("prompt").value="Check this draft.";
    ui.get("prompt").oninput();
    t.mock.timers.tick(300);
    ui.receive({type:"contextEstimate",ticket:ui.sent.at(-1).ticket,...estimate});
  }
  report({estimatedTokens:1845,inputLimit:64000});
  assert.equal(summary.textContent,"~3%");
  assert.equal(ui.get("composerContextGauge").hidden,false);
  assert.equal(button.dataset.tokenCount,"false");
  const fill=ui.get("composerContextFill");
  assert.equal(parseFloat(fill["stroke-dasharray"]),1845/64000*100);
  assert.match(button["aria-label"],/~3% of context.*View conversation usage/);
  assert.match(button["aria-description"],/~3% of context.*1,845 estimated input tokens/);
  assert.equal(ui.get("insightContext").textContent,"~1,845 / 64,000 tokens");
  assert.equal(ui.get("insightContext").title,"1,845 estimated input tokens of 64,000 usable");
  assert.equal(ui.get("insightCost").textContent,"No charges recorded");
  for (const amount of [5,10]) {
    ui.receive({type:"cost",cost:{currencies:[{currency:"USD",total:.805}],budget:{currency:"USD",amount}}});
    assert.equal(ui.get("editConversationBudget").textContent,"$0.805 / $"+amount);
    assert.equal(summary.textContent,"~3%");
    assert.equal(parseFloat(fill["stroke-dasharray"]),1845/64000*100);
  }
  report({estimatedTokens:5,inputLimit:10000});
  assert.equal(summary.textContent,"<1%");
  report({estimatedTokens:1200,inputLimit:null,breakdown:[{label:"calibration.js",attachmentId:"1",tokens:900}]});
  assert.equal(button.dataset.includesFiles,"true");
  assert.match(button["aria-description"],/Includes attached files/);
  assert.equal(ui.get("composerContextGauge").hidden,true);
  assert.equal(summary.textContent,"~1,200 tokens");
  assert.equal(button.dataset.tokenCount,"true");
  assert.match(ui.get("insightContext").textContent,/limit unknown/);
  report({estimatedTokens:1200,inputLimit:1000});
  assert.equal(button.dataset.includesFiles,"false");
  assert.doesNotMatch(button["aria-description"],/Includes attached files/);
  assert.equal(summary.textContent,"Over context limit");
  report({estimatedTokens:1200,inputLimit:null,overBudget:true});
  assert.equal(summary.textContent,"~1,200 tokens · over limit");
  assert.match(button["aria-label"],/Over context limit/);
  report({unavailable:true});
  assert.equal(summary.textContent,"Context —");
  assert.equal(button.dataset.tokenCount,"false");
  assert.match(button["aria-label"],/Unavailable.*View conversation usage/);
  assert.equal(button.dataset.overBudget,"false");
});

for (const client of ["editor","desktop"]) {
  test(client+" keeps its current draft preview during estimation and ignores superseded replies",t=>{
    t.mock.timers.enable({apis:["setTimeout"]});
    const ui=view(client), prompt=ui.get("prompt"), expected=ui.get("expectedModel");
    const count=ui.get(client==="desktop" ? "usageContextLabel" : "contextEstimate");
    const busy=client==="desktop" ? ui.get("openInsights") : count;
    const location=id=>ui.receive({type:"location",workspaceKey:"project",draftKey:"project."+id,conversationKey:id});
    location("first");
    ui.receive({type:"ready",sessions:[],modelCatalog:[],favoriteModels:[],presets:[],conversationKey:"first"});
    const edit=text=>{prompt.value=text;prompt.oninput();t.mock.timers.tick(300);return ui.sent.at(-1).ticket;};
    const report=(ticket,model,estimatedTokens)=>ui.receive({type:"contextEstimate",ticket,model,estimatedTokens});
    ui.click("openInsights");
    ui.receive({type:"requestInsights",conversationKey:"first",requests:[],inferences:[]});
    const first=edit("Review this draft.");
    report(first,"original",120);
    const second=edit("Review this draft and its tests.");
    const third=edit("Review and summarize.");
    report(second,"obsolete",950);
    ui.click("copySummary");
    assert.equal(ui.sent.at(-1).context.model,"original");
    assert.equal(ui.sent.at(-1).context.estimatedTokens,120);
    assert.equal(count.textContent,client==="desktop" ? "~120 tokens" : "120 estimated input tokens");
    assert.equal(busy["aria-busy"],"true");
    if (client==="desktop") {
      assert.equal(expected.hidden,false);
      assert.equal(expected.textContent,"Estimating model…");
      assert.equal(ui.get("modelLabel").textContent,"Checking model…");
      assert.equal(ui.get("modelRouteAction").hidden,true);
    }
    report(third,"new-model",140);
    assert.equal(count.textContent,client==="desktop" ? "~140 tokens" : "140 estimated input tokens");
    assert.equal(busy["aria-busy"],"false");
    if (client==="desktop") assert.equal(expected.textContent,"Expected model · new-model");
    const pending=edit("Continue.");
    ui.receive({type:"clear"});
    report(pending,"prior-conversation",1500);
    location("second");
    assert.equal(count.textContent,client==="desktop" ? "Context —" : "");
    if (client==="desktop") assert.equal(expected.hidden,true);
  });
  test(client+" checks the model named in an image draft and ignores stale estimates",async t=>{
    t.mock.timers.enable({apis:["setTimeout"]});
    const ui=view(client), prompt=ui.get("prompt");
    ui.receive({type:"location",workspaceKey:"project",draftKey:"project.new",conversationKey:"scope"});
    ui.receive({type:"ready",sessions:[],modelCatalog:[],favoriteModels:[],presets:[],conversationKey:"scope",
      imageRoutes:{models:["camera"],profiles:[""]}});
    ui.receive({type:"attached",items:[{kind:"image",name:"swatch.png"}]});
    const estimate = text => {
      prompt.value=text;
      prompt.oninput();
      assert.equal(ui.get("send").disabled,true);
      t.mock.timers.tick(300);
      return ui.sent.at(-1).ticket;
    };
    const reply = (ticket,requestedModel) => ui.receive({type:"contextEstimate",ticket,requestedModel,estimatedTokens:200,inputLimit:800});
    ui.get("models").value="text";
    const first=estimate("Please use camera to review.");
    reply(first,"camera");
    assert.equal(ui.get("send").disabled,false);
    assert.equal(ui.get("usageContextMeter").value,.25);
    if (client==="desktop") assert.equal(ui.get("usageContextShare").textContent,"~25%");
    assert.equal(ui.get("usageContextLabel").textContent,client==="desktop" ? "~25%" : "200 estimated input tokens of 800 usable");
    ui.get("models").value="camera";
    const second=estimate("/model text review.");
    reply(first,"camera");
    assert.equal(ui.get("send").disabled,true);
    reply(second,"text");
    assert.match(ui.get("imageCompatibilityHint").textContent,/named in this draft/);
    assert.equal(ui.get("chooseImageModel").hidden,true);
    assert.equal(ui.get("send").disabled,true);
    prompt.value="Describe the colors.";
    prompt.oninput();
    assert.equal(ui.get("send").disabled,false);
    reply(second,"text");
    assert.equal(ui.get("send").disabled,false);
  });
  test(client+" shows imported cost estimates and reported zeros in usage and exports",() => {
    const ui=view(client);
    const rows=[{kind:"import-total",model:"sample",cost:{source:"estimated",amount:2.5,currency:"USD"}}];
    const render=()=>{
      const cost=summarizeCosts(rows);
      ui.receive({type:"cost",cost});
      return usageMarkdown({cost,inferences:[]});
    };
    const onlyEstimate=render();
    assert.equal(ui.get("usageCost").textContent,"USD 2.5 estimated");
    assert.equal(ui.get("usageCost").title,"USD 2.5 estimated");
    assert.match(onlyEstimate,/Recorded cost: USD 2.5 \(estimated\)/);
    rows.push({kind:"import-total",model:"sample",cost:{source:"measured",amount:0,currency:"USD"}});
    const mixed=render();
    assert.equal(ui.get("usageCost").textContent,"USD 2.5 incl. estimates");
    assert.match(ui.get("usageCost").title,/USD 0 reported · USD 2.5 estimated/);
    assert.match(mixed,/Recorded cost: USD 2.5 \(includes estimates\)/);
  });
  test(client+" shows conversation token coverage, compaction and response detail",() => {
    const ui=view(client);
    ui.receive({type:"ready",sessions:[],modelCatalog:[],favoriteModels:[],presets:[],responseDetail:"compact"});
    assert.equal(ui.get("responseDetail").value,"compact");
    ui.get("responseDetail").value="detailed";
    ui.get("responseDetail").onchange();
    assert.deepEqual({...ui.sent.at(-1)},{type:"setResponseDetail",value:"detailed"});
    const row={model:"dev-model",calls:3,tokens:{inputTokens:80,cachedInputTokens:20,totalTokens:95},
      tokenCoverage:{inputTokens:2,cachedInputTokens:1,totalTokens:2},cacheSample:{input:40,hits:20,calls:1},
      cacheHitCalls:1,tokenMix:{read:20,write:0,input:0,output:0,unclassified:75,incompleteCalls:1},
      currencies:[{currency:"USD",measured:0,estimated:.00032,total:.00032,measuredCalls:1,estimatedCalls:1}],unknownCalls:1};
    ui.receive({type:"cost",cost:{...row,models:[row]}});
    assert.equal(ui.get("usageTokens").textContent,"95 known tokens");
    assert.equal(ui.get("usageCalls").textContent,"3 calls");
    assert.equal(ui.get("usageHits").textContent,"1/1 cache hits");
    const cacheHelp="1 of 3 calls reported cache reads. 1 reused cached input. Across 1 call reporting both counts, 20 of 40 input tokens were cached (50%).";
    assert.equal(ui.get("usageHits")["aria-description"],cacheHelp);
    assert.equal(ui.get("usageCost").textContent,"USD 0.00032 incl. estimates · 1 unpriced call");
    assert.match(ui.get("usageCost").title,/USD 0 reported/);
    assert.equal(ui.get("mixReadBar").style.flexGrow,"20");
    assert.equal(ui.get("mixWriteCount").textContent,"Unreported");
    assert.match(ui.get("usageMixBar")["aria-label"],/Unclassified 75/);
    ui.get("usageMixModel").value="model:dev-model";
    ui.get("usageMixModel").onchange();
    assert.match(ui.get("usageMixBar")["aria-label"],/^dev-model/);
    assert.match(ui.get("usageMixNote").textContent,/Incomplete token counts for 1 call/);
    ui.click("openInsights");
    assert.equal(ui.get("insightInput").textContent,"80 (2/3 calls)");
    assert.equal(ui.get("insightOutput").textContent,"Unreported");
    assert.equal(ui.get("insightHits").textContent,"50% · 1/3 calls");
    assert.equal(ui.get("insightHitsHelp").textContent,cacheHelp);
    assert.deepEqual(Array.from(ui.get("insightModels").children[0].children,cell=>cell.textContent),
      ["dev-model","3","80 (2/3 calls)","20 (1/3 calls)","Unreported","Unreported","USD 0 reported · USD 0.00032 estimated · 1 unpriced call"]);
    ui.receive({type:"workflowState",state:{mode:"act",compaction:{count:1,beforeTokens:800,afterTokens:200}}});
    assert.equal(ui.get("insightCompact").textContent,"800 → 200 estimated history tokens");
    ui.receive({type:"cost",cost:{...row,tokenCoverage:{...row.tokenCoverage,cachedInputTokens:2}}});
    assert.match(ui.get("insightHitsHelp").textContent,/2 of 3 calls reported cache reads\. 1 reused cached input\. Across 1 call reporting both counts/);
    ui.receive({type:"cost",cost:{calls:1,tokens:{inputTokens:100},tokenCoverage:{},models:[]}});
    assert.equal(ui.get("insightHits").textContent,"Unavailable");
    assert.match(ui.get("insightHitsHelp").textContent,/Cache-read counts are unavailable for individual calls/);
    ui.click("closeInsights");
    assert.equal(ui.active(),undefined);
    Object.defineProperty(ui.get("chat"),"lastElementChild",{get(){return this.children.at(-1);}});
    ui.receive({type:"running",conversationKey:"active"});
    ui.receive({type:"skillsLoaded",conversationKey:"earlier-turn",skills:[{name:"Stale",tokens:1}]});
    assert.equal(ui.get("loadedSkills").hidden,true);
    ui.receive({type:"skillsLoaded",conversationKey:"active",skills:[{name:"Fixture review",tokens:24}]});
    assert.equal(ui.get("loadedSkills").hidden,false);
    assert.equal(ui.get("loadedSkills").open,false);
    assert.equal(ui.get("loadedSkillsSummary").textContent,"Loaded skill · Fixture review");
    assert.equal(ui.get("loadedSkillsList").children[0].textContent,"Fixture review · ~24 tokens");
    ui.receive({type:"turnActivity",phase:"generation",model:"fixture",toolCalls:0});
    assert.equal(ui.get("turnActivity").textContent,"Thinking…");
    ui.receive({type:"delta",text:"Ready."});
    assert.equal(ui.get("turnActivity").textContent,"Writing reply…");
    assert.equal(ui.get("turnActivity").dataset.running,"true");
    const endedAt = "2026-03-01T10:11:12.000Z";
    ui.receive({type:"finished",outcome:"complete",endedAt});
    assert.equal(ui.get("turnActivity").textContent,"");
    assert.equal(ui.get("turnActivity").dataset.running,undefined);
    const stamp = ui.get("chat").lastElementChild.children.at(-1);
    assert.equal(stamp.dateTime,endedAt);
    assert.match(stamp.textContent,/^Finished · /);
    assert.match(ui.get("insightLastTurn").textContent,/Completed.*fixture.*total/);
    assert.equal(ui.get("loadedSkills").hidden,false);
    ui.receive({type:"clear"});
    assert.equal(ui.get("loadedSkills").hidden,true);
    assert.equal(ui.get("insightLastTurn").textContent,"None recorded");
    assert.equal(ui.get("usageTokens").textContent,"0 tokens");
    assert.equal(ui.get("usageHits")["aria-description"],"No provider calls recorded.");
    if (client==="editor") assert.equal(ui.get("usageContextMeter").hidden,true);
    else {
      assert.equal(ui.get("usageContextLabel").textContent,"Context —");
      assert.equal(ui.get("usageContextTrack").hidden,true);
      assert.equal(ui.get("usageContextShare").hidden,true);
    }
  });

  test(client+" updates the open next-request breakdown when the draft estimate changes", t => {
    t.mock.timers.enable({apis:["setTimeout"]});
    const ui=view(client);
    ui.receive({type:"location",workspaceKey:"project",draftKey:"project.new",conversationKey:"scope"});
    ui.receive({type:"ready",sessions:[],modelCatalog:[],favoriteModels:[],presets:[],conversationKey:"scope"});
    ui.click("openInsights");
    const render = breakdown => {
      ui.get("prompt").value="Explain the failure.";
      ui.get("prompt").oninput();
      t.mock.timers.tick(300);
      ui.receive({type:"contextEstimate",ticket:ui.sent.at(-1).ticket,estimatedTokens:200,breakdown});
      return ui.get("draftTokenSources").children.map(row=>row.textContent);
    };
    const draft={label:"Draft message",tokens:10};
    assert.deepEqual(render([{label:"Attachment · failure.log",tokens:190},draft]),["Attachment · failure.log · 190 tokens","Draft message · 10 tokens"]);
    assert.deepEqual(render([draft]),["Draft message · 10 tokens"]);
  });
  test(client+" holds queued messages after cancellation and reopening until Send next",()=>{
    const saved=new Map(), ready={type:"ready",sessions:[],modelCatalog:[],favoriteModels:[],presets:[],sessionId:"session",conversationKey:"key"};
    const location={type:"location",workspace:"repo",workspaceKey:"repo",draftKey:"repo.session"};
    let ui=view(client,{saved});
    ui.receive(location); ui.receive(ready);
    ui.receive({type:"running",conversationKey:"turn"});
    ui.get("prompt").value="Wait for my next build."; ui.click("queueTurn");
    ui.receive({type:"finished",outcome:"cancelled"});
    ui.receive({type:"runSettled",outcome:"cancelled",conversationKey:"turn"});
    assert.equal(ui.sent.some(message=>message.type==="run"),false);
    ui=view(client,{saved});
    ui.receive(location); ui.receive(ready);
    const item=ui.get("pendingTurns").children[0];
    assert.match(item.children[0].textContent,/^Held.*next build/);
    assert.equal(item.children[1].textContent,"Send next");
    assert.equal(ui.sent.some(message=>message.type==="run"),false);
    item.children[1].onclick();
    assert.ok(ui.sent.some(message=>message.type==="run" && message.queued && message.prompt==="Wait for my next build."));
  });
  test(client+" changes the suggestion model independently and shows the saved provider's provenance",()=>{
    const ui=view(client),conversationKey="one";
    const ready={type:"ready",sessions:[],modelCatalog:[{id:"chat",displayName:"Chat"},{id:"expert",displayName:"Expert"}],
      presets:["active"],favoriteModels:[],conversationKey,sessionId:"thread",suggestionReplyIndex:4};
    ui.receive({...ready,savedFollowup:{text:"Check the remaining row.",model:"chat"}});
    assert.match(ui.get("promptHint").textContent,/Chat/);
    assert.match(ui.get("promptHint").title,/chat/);
    ui.get("models").value="chat";
    ui.click("routerSettings");
    const payload={type:"routerSettings",conversationKey,defaultProfile:"active",profileSuggestionModel:"chat",
      profiles:[{id:"active",pool:["chat"],defaultOrder:["chat"],priority:[]}]};
    ui.receive({...payload,ticket:ui.sent.at(-1).ticket,suggestionModel:""});
    const selector=ui.get("suggestionModel");
    if (client==="desktop") {
      assert.equal(ui.get("routerMoves").hidden,true);
      assert.equal(ui.get("routerPool").textContent,"Only one eligible model.");
      assert.ok(ui.get("routerEditor").classList.has("single-model"));
      assert.equal(ui.get("routerProfileFile").hidden,false);
    }
    assert.deepEqual(selector.children.map(option=>option.value),["","chat","expert"]);
    selector.value="expert";
    selector.onchange();
    const save=ui.sent.at(-1);
    assert.deepEqual({...save},{type:"setSuggestionModel",conversationKey,ticket:save.ticket,model:"expert",previousModel:""});
    ui.receive({...payload,ticket:save.ticket,suggestionModel:"expert"});
    assert.equal(selector.value,"expert");
    assert.equal(ui.get("models").value,"chat");
    assert.match(ui.get("promptHint").textContent,/Chat/);
  });
  if (client==="desktop") test("desktop distinguishes pinned profiles from following the default",()=>{
    const ui=view(client);
    ui.receive({type:"ready",sessions:[],modelCatalog:[],presets:["default","a","b"],defaultRoutingProfile:"default",
      presetLabels:{default:"Default",a:"Review",b:"Review"},favoriteModels:[],conversationKey:"scope"});
    const picker=ui.get("presets");
    assert.deepEqual(Array.from(picker.children,o=>[o.text,o.value]),
      [["Default",""],["Pin to default","default"],["Review · a","a"],["Review · b","b"]]);
    assert.match(picker.title,/provider default · default/);
  });
  test(client+" edits one router's preferred models and preserves drafts on a concurrent change",()=>{
    const ui=view(client), conversationKey="scope";
    const catalog=[{id:"a",displayName:"Alpha",priceTier:"paid",inputCapacity:64000,
      pricing:{currency:"EUR",inputPerMillion:2,outputPerMillion:8}},{id:"b",displayName:"Beta"}];
    ui.receive({type:"ready",sessions:[],modelCatalog:catalog,presets:["fast","smart"],defaultRoutingProfile:"smart",presetLabels:{smart:"Project review"},favoriteModels:[],conversationKey});
    assert.deepEqual(Array.from(ui.get("presets").children,option=>[option.text,option.value]),
      [[client==="desktop" ? "Default · Project review" : "Default routing profile",""],["fast","fast"],["Project review","smart"]]);
    ui.get("presets").value="smart";
    const profiles=[{id:"fast",pool:["a"],priority:[],defaultOrder:["a"]},
      {id:"smart",pool:["a","b"],priority:[],defaultOrder:["a","b"]}];
    const respond=(request=ui.sent.at(-1), data=profiles)=>ui.receive({
      type:"routerSettings",conversationKey,ticket:request.ticket,defaultProfile:"fast",profiles:data});
    ui.click("routerSettings");
    const dismissed=ui.sent.at(-1);
    ui.click("routerClose");
    ui.click("routerSettings");
    const open=ui.sent.at(-1);
    respond(dismissed);
    assert.equal(ui.get("routerSave").disabled,true);
    respond(open);
    assert.equal(ui.get("routerPreset").value,"smart");
    assert.equal(ui.get("routerPreset").children[1].text,"Project review · smart");
    assert.equal(ui.get("routerSave").disabled,true);
    const rows=()=>Array.from(ui.get("routerOrder").children,row=>row.dataset.model);
    const pick=i=>ui.get("routerOrder").children[i].children[0].children[0].onchange();
    assert.deepEqual(rows(),["a","b"]);
    assert.equal(ui.get("routerOrderMode").value,"automatic");
    if (client==="desktop") {
      const row=ui.get("routerOrder").children[0].children[0];
      assert.equal(row.querySelector(".router-tier").textContent,"EUR 2 / 8");
      assert.equal(row.querySelector(".router-capacity").textContent,(64000).toLocaleString());
      assert.match(ui.get("routerSelectedDetails").textContent,/EUR 2 \/ 8/);
    }
    pick(1);
    if (client==="desktop") assert.equal(ui.get("routerSelectedDetails").textContent,"Price unknown · Input capacity unknown");
    assert.equal(ui.get("routerUp")["aria-label"],"Move Beta up");
    assert.equal(ui.get("routerSave").disabled,true);
    ui.click("routerUp");
    assert.equal(ui.get("routerOrderMode").value,"custom");
    assert.deepEqual(rows(),["b","a"]);
    if (client==="desktop") {
      const mode=ui.get("routerOrderMode");
      mode.value="automatic";
      mode.onchange();
      assert.equal(ui.get("routerSave").disabled,true);
      assert.match(ui.get("routerStatus").textContent,/Already using automatic/);
      mode.value="custom";
      mode.onchange();
      assert.deepEqual(rows(),["b","a"]);
      assert.match(ui.get("routerChanges").children[0].children[0].textContent,/Alpha → Beta/);
    }
    assert.equal(ui.get("routerPreset").disabled,true);
    pick(1);
    ui.click("routerRemove");
    assert.deepEqual(rows(),["b"]);
    ui.get("routerCandidate").value="a";
    ui.click("routerAdd");
    assert.deepEqual(rows(),["b","a"]);
    assert.equal(ui.get("routerRemove")["aria-label"],"Remove Alpha");
    ui.click("routerSave");
    const update=ui.sent.at(-1);
    assert.deepEqual(JSON.parse(JSON.stringify(update)),{type:"saveRouterSettings",ticket:update.ticket,
      conversationKey,profile:"smart",priority:["b","a"],previousPriority:[]});
    ui.receive({type:"error",ticket:update.ticket,message:"Router settings changed. Reload the current order."});
    assert.equal(ui.get("routerReload").textContent,"Discard edits and reload");
    assert.deepEqual(rows(),["b","a"]);
    ui.click("routerReload");
    assert.ok(ui.get("settingsDiscardDialog").open);
    ui.click("settingsDiscard");
    respond(undefined,[profiles[0],{...profiles[1],priority:["b"]}]);
    assert.deepEqual(rows(),["b"]);
    ui.get("routerOrderMode").value="automatic";
    ui.get("routerOrderMode").onchange();
    assert.deepEqual(rows(),["a","b"]);
    ui.click("routerSave");
    const reset=ui.sent.at(-1);
    assert.deepEqual(Array.from(reset.previousPriority),["b"]);
    assert.deepEqual(Array.from(reset.priority),[]);
    respond(reset);
    assert.match(ui.get("routerStatus").textContent,/Saved/);
    assert.equal(ui.get("routerSave").disabled,true);
    pick(1);
    ui.click("routerFirst");
    assert.equal(ui.get("routerUnsaved").hidden,false);
    assert.match(ui.get("routerUnsaved").textContent,/Conversation.*Custom order/);
    ui.click("routerClose");
    assert.ok(ui.get("settingsDiscardDialog").open);
    if(client==="desktop") {
      assert.equal(ui.get("settingsDiscardHeading").textContent,"Close with unsaved orders?");
      assert.match(ui.get("leavingOrders").children[0].textContent,/Conversation/);
    } else assert.match(ui.get("settingsDiscardHeading").textContent,/Conversation.*Custom order/);
    ui.click("settingsKeepEditing");
    assert.ok(ui.get("routerDialog").open);
    assert.deepEqual(rows(),["b","a"]);
    ui.get("routerDialog").oncancel({preventDefault(){}});
    ui.click("settingsDiscard");
    assert.equal(ui.get("routerDialog").open,false);
    assert.equal(ui.sent.at(-1),reset);
    ui.click("routerSettings");
    const late=ui.sent.at(-1);
    ui.receive({type:"clear"});
    respond(late);
    assert.equal(ui.get("routerDialog").open,false);
    assert.equal(ui.get("routerSettings").disabled,true);
  });
  test(client+" saves and resets a subagent fallback order independently of its caller",()=>{
    const ui=view(client), conversationKey="scope";
    ui.receive({type:"ready",sessions:[],modelCatalog:[],presets:["frontier"],favoriteModels:[],conversationKey});
    ui.click("routerSettings");
    const profile={id:"frontier",pool:["large"],priority:["large"],defaultOrder:["large"],
      subagents:{pool:["small","tiny","free"],priority:[],defaultOrder:["small","tiny"]}};
    const respond=()=>ui.receive({type:"routerSettings",conversationKey,ticket:ui.sent.at(-1).ticket,
      defaultProfile:"frontier",profiles:[profile]});
    const target=ui.get("routerTarget");
    const edit=value=>{target.value=value; target.onchange();};
    const rows=()=>ui.get("routerOrder").children.map(row=>row.dataset.model);
    respond();
    assert.deepEqual(rows(),["large"]);
    edit("subagents");
    assert.deepEqual(rows(),["small","tiny"]);
    assert.deepEqual(ui.get("routerCandidate").children.map(option=>option.value),["free"]);
    ui.get("routerOrder").children[1].children[0].children[0].onchange();
    ui.click("routerFirst");
    edit("conversation");
    assert.deepEqual(rows(),["large"]);
    assert.equal(ui.get("routerSave").disabled,false);
    edit("subagents");
    assert.deepEqual(rows(),["tiny","small"]);
    if (client==="desktop") {
      ui.click("routerResetOrder");
      assert.deepEqual(rows(),["small","tiny"]);
      edit("conversation");
      assert.ok(ui.get("routerUndoReset").hidden);
      edit("subagents");
      ui.click("routerUndoReset");
      assert.deepEqual(rows(),["tiny","small"]);
    }
    ui.click("routerSave");
    const update=ui.sent.at(-1);
    assert.deepEqual(JSON.parse(JSON.stringify(update)),{type:"saveRouterSettings",ticket:update.ticket,
      conversationKey,profile:"frontier",priority:["large"],previousPriority:["large"],
      subagentPriority:["tiny","small"],previousSubagentPriority:[]});
    profile.subagents.priority=["tiny","small"];
    respond();
    assert.equal(target.value,"subagents");
    ui.get("routerOrderMode").value="automatic";
    ui.get("routerOrderMode").onchange();
    assert.deepEqual(rows(),["small","tiny"]);
    ui.click("routerSave");
    assert.deepEqual(Array.from(ui.sent.at(-1).subagentPriority),[]);
    assert.deepEqual(Array.from(ui.sent.at(-1).previousSubagentPriority),["tiny","small"]);
  });
  test(client+" opens router settings on the selected virtual model and shows its catalog label",()=>{
    const ui=view(client), conversationKey="scope";
    const catalog=[{id:"pliny/auto-smart",displayName:"FreeAuto Smart"},{id:"a",displayName:"Alpha"}];
    ui.receive({type:"ready",sessions:[],modelCatalog:catalog,presets:["fast","smart"],favoriteModels:[],conversationKey});
    ui.get("presets").value="fast";
    ui.get("models").value="pliny/auto-smart";
    ui.click("routerSettings");
    const profiles=["fast","smart"].map(id=>({id,modelId:"pliny/auto-"+id,pool:["a"],defaultOrder:["a"],priority:[]}));
    ui.receive({type:"routerSettings",conversationKey,ticket:ui.sent.at(-1).ticket,profiles,defaultProfile:"fast"});
    assert.equal(ui.get("routerPreset").value,"smart");
    assert.equal(ui.get("routerPreset").children[1].text,"FreeAuto Smart · smart");
  });
  test(client+" preserves a dirty router order across a background turn and waits until it finishes to save",()=>{
    const ui=view(client), conversationKey="scheduled-chat";
    ui.receive({type:"ready",sessions:[],modelCatalog:[{id:"a"},{id:"b"}],presets:["default"],favoriteModels:[],conversationKey});
    ui.click("routerSettings");
    const request=ui.sent.at(-1);
    ui.receive({type:"routerSettings",conversationKey,ticket:request.ticket,defaultProfile:"default",
      profiles:[{id:"default",pool:["a","b"],priority:[],defaultOrder:["a","b"]}]});
    ui.get("routerOrder").children[1].children[0].children[0].onchange();
    ui.click("routerUp");
    ui.receive({type:"running",conversationKey});
    assert.ok(ui.get("routerDialog").open);
    assert.equal(ui.get("routerUnsaved").hidden,false);
    assert.equal(ui.get("routerTurnLock").hidden,false);
    assert.ok(ui.get("routerEditor").inert && ui.get("routerSave").disabled);
    ui.click("routerSave");
    assert.ok(!ui.sent.some(message=>message.type==="saveRouterSettings"));
    ui.receive({type:"finished",conversationKey,outcome:"complete"});
    assert.equal(ui.get("routerTurnLock").hidden,true);
    assert.equal(ui.get("routerEditor").inert,false);
    assert.equal(ui.get("routerSave").disabled,false);
    ui.click("routerSave");
    const save=ui.sent.at(-1);
    assert.deepEqual([save.type,save.conversationKey,...save.priority],["saveRouterSettings",conversationKey,"b","a"]);
  });
  test(client+" tests a saved disabled MCP server and shows its tools",()=>{
    const ui=view(client), conversationKey="scope";
    ui.receive({type:"ready",sessions:[],modelCatalog:[],favoriteModels:[],presets:[],conversationKey});
    ui.click("mcpSettings");
    const server={name:"docs",command:"node",enabled:false};
    ui.receive({type:"mcpSettings",conversationKey,revision:"v1",servers:[server],ticket:ui.sent.at(-1).ticket});
    const row=ui.get("mcpList").children[0], testButton=row.children[3];
    assert.equal(testButton["aria-label"],"Test connection to docs");
    testButton.onclick();
    const request=ui.sent.at(-1), status=ui.get("mcpTestStatus"), list=ui.get("mcpTestTools");
    assert.deepEqual({...request},{type:"testMcpConnection",name:"docs",conversationKey,revision:"v1",ticket:request.ticket});
    assert.equal(testButton.disabled,true);
    assert.equal(ui.get("mcpTestCancel").hidden,false);
    assert.match(status.textContent,/Testing connection to docs/);
    const reply={type:"mcpConnectionResult",conversationKey,ticket:request.ticket,tools:[{name:"echo",description:"<b>Echo</b>"},{name:"ping"}]};
    ui.receive({...reply,conversationKey:"other"});
    assert.equal(list.hidden,true);
    ui.receive(reply);
    assert.equal(testButton.disabled,false);
    assert.equal(ui.get("mcpTestCancel").hidden,true);
    assert.equal(status.textContent,"Connected to docs. 2 tools available.");
    assert.equal(list.hidden,false);
    assert.equal(list.children[0].children[0].textContent,"echo");
    assert.equal(list.children[0].children[1].textContent,"<b>Echo</b>");
    assert.equal(list.children[1].children[0].textContent,"ping");
    testButton.onclick();
    const empty=ui.sent.at(-1);
    ui.receive(reply);
    assert.equal(list.children.length,0);
    ui.receive({...reply,tools:[],ticket:empty.ticket});
    assert.equal(status.textContent,"Connected to docs. No tools available.");
    assert.equal(list.hidden,true);
    testButton.onclick();
    ui.receive({...reply,truncated:true,ticket:ui.sent.at(-1).ticket});
    assert.equal(status.textContent,"Connected to docs. Showing the first 2 tools.");
    testButton.onclick();
    ui.receive({type:"error",ticket:ui.sent.at(-1).ticket,message:"Server did not respond."});
    assert.equal(status.textContent,"Connection test failed for docs. Server did not respond.");
    assert.equal(testButton.disabled,false);
    assert.equal(row.children[2].textContent,"Enable");
    assert.ok(ui.sent.every(m=>!["setMcpServerEnabled","saveMcpServer","run"].includes(m.type)));
  });
  test(client+" cancels superseded MCP tests and ignores their late results",()=>{
    const ui=view(client), conversationKey="scope";
    ui.receive({type:"ready",sessions:[],modelCatalog:[],favoriteModels:[],presets:[],conversationKey});
    const servers=["docs","files"].map(name=>({name,command:"node",enabled:true}));
    const open=()=>{
      ui.click("mcpSettings");
      ui.receive({type:"mcpSettings",conversationKey,revision:"v1",servers,ticket:ui.sent.at(-1).ticket});
    };
    const rows=()=>ui.get("mcpList").children;
    const start=index=>{rows()[index].children[3].onclick();return ui.sent.at(-1).ticket;};
    const checkCancel=(ticket,index=-1)=>assert.deepEqual({...ui.sent.at(index)},{type:"cancelMcpConnectionTest",conversationKey,ticket});
    open();
    const first=start(0), second=start(1);
    checkCancel(first,-2);
    assert.equal(rows()[0].children[3].disabled,false);
    ui.click("mcpTestCancel");
    checkCancel(second);
    ui.receive({type:"mcpConnectionResult",conversationKey,ticket:second,tools:[]});
    assert.equal(ui.get("mcpTestStatus").textContent,"Connection test cancelled for files.");
    const editing=start(0);
    rows()[0].children[1].onclick();
    checkCancel(editing);
    assert.equal(ui.get("mcpTestResult").hidden,true);
    ui.click("mcpCancel");
    const closing=start(1);
    ui.click("mcpClose");
    checkCancel(closing);
    open();
    const switching=start(1);
    ui.receive({type:"clear"});
    checkCancel(switching);
    assert.equal(ui.get("mcpDialog").open,false);
    ui.receive({type:"error",ticket:switching,message:"Old error"});
    assert.equal(ui.get("mcpTestStatus").textContent,"");
  });
  if (client==="desktop") test("desktop previews executable and quoted arguments without saving or starting an MCP server",()=>{
    const ui=view(client), conversationKey="scope";
    ui.receive({type:"ready",sessions:[],modelCatalog:[],favoriteModels:[],presets:[],conversationKey});
    ui.get("activeProfile").textContent="demo.json";
    ui.click("mcpSettings");
    ui.receive({type:"mcpSettings",conversationKey,revision:"v1",servers:[],ticket:ui.sent.at(-1).ticket});
    ui.click("mcpAdd");
    assert.match(ui.get("mcpScope").textContent,/demo\.json/);
    const command=ui.get("mcpCommand");
    command.value='C:/Program Files/tools/runner.exe --name "project notes"';
    command.oninput();
    ui.click("mcpSplit");
    assert.match(ui.get("mcpPreview").textContent,/Argument 2 · project notes/);
    assert.equal(ui.get("mcpArgs").children.length,0);
    ui.click("mcpApplySplit");
    assert.equal(command.value,"C:/Program Files/tools/runner.exe");
    assert.deepEqual(Array.from(ui.get("mcpArgs").children,row=>row.firstElementChild.value),["--name","project notes"]);
    command.value="runner -- --raw";
    command.oninput();
    ui.click("mcpSplit");
    assert.equal(ui.get("mcpApplySplit").disabled,true);
    ui.get("mcpBoundary").value="before";
    ui.get("mcpBoundary").onchange();
    assert.equal(ui.get("mcpApplySplit").disabled,false);
    assert.match(ui.get("mcpPreview").textContent,/Argument 1 · --name · retained\nArgument 2 · project notes · retained\nArgument 3 · --\nArgument 4 · --raw · passed through/);
    command.value='runner --title "unfinished';
    command.oninput();
    assert.equal(ui.get("mcpQuote").hidden,false);
    assert.equal(ui.get("mcpSplit").hidden,true);
    command.value='runner --trace';
    command.oninput();
    assert.equal(ui.get("mcpQuote").hidden,true);
    ui.click("mcpSplit");
    assert.match(ui.get("mcpPreview").textContent,/Argument 3 · project notes · retained/);
    ui.get("mcpRetain").value="replace";
    ui.get("mcpRetain").onchange();
    assert.doesNotMatch(ui.get("mcpPreview").textContent,/retained/);
    ui.click("mcpApplySplit");
    assert.deepEqual(Array.from(ui.get("mcpArgs").children,row=>row.firstElementChild.value),["--trace"]);
    command.value='node --config="East Bay.json"';
    command.oninput();
    ui.click("mcpSplit");
    assert.match(ui.get("mcpPreview").textContent,/Argument 1 · --config=East Bay.json/);
    command.value="node C:/tools/runner.exe --current";
    command.oninput();
    ui.click("mcpSplit");
    assert.equal(ui.get("mcpApplySplit").disabled,true);
    ui.get("mcpLauncher").value="separate";
    ui.get("mcpLauncher").onchange();
    assert.equal(ui.get("mcpApplySplit").disabled,false);
    assert.match(ui.get("mcpPreview").textContent,/Executable · node\nArgument 1 · C:\/tools\/runner.exe/);
    assert.equal(ui.sent.at(-1).type,"getMcpSettings");
  });
  test(client+" edits a server without returning its saved environment value and keeps a conflicting draft",()=>{
    const ui=view(client), conversationKey="scope";
    const data={type:"ready",sessions:[],modelCatalog:[],favoriteModels:[],presets:[],conversationKey};
    ui.receive(data);
    ui.click("mcpSettings");
    const first=ui.sent.at(-1);
    ui.click("mcpClose"); ui.click("mcpSettings");
    const get=ui.sent.at(-1);
    const server={name:"docs",command:"node",args:["","one argument"],enabled:true,timeoutMs:1001,env:{TOKEN:null},envFrom:{PATH_REF:"DOCS_PATH"}};
    const reply={type:"mcpSettings",conversationKey,revision:"version1",servers:[server]};
    ui.receive({...reply,ticket:first.ticket});
    assert.equal(ui.get("mcpList").children.length,0);
    ui.receive({...reply,ticket:get.ticket});
    const row=ui.get("mcpList").children[0];
    row.children[1].onclick();
    assert.equal(ui.get("mcpTimeout").value,1.001);
    assert.equal(ui.get("mcpEnv").children[0].children[2].firstElementChild.value,"");
    ui.get("mcpCommand").value="other program";
    ui.receive(data);
    ui.get("mcpForm").onsubmit({preventDefault(){}});
    if (client==="desktop") {
      assert.equal(ui.get("mcpReview").hidden,false);
      assert.equal(ui.sent.at(-1).type,"getMcpSettings");
      ui.click("mcpKeepCommand");
      ui.get("mcpForm").onsubmit({preventDefault(){}});
    }
    const update=ui.sent.at(-1);
    assert.equal(update.type,"saveMcpServer");
    assert.equal(update.originalName,"docs");
    assert.equal(update.conversationKey,conversationKey);
    assert.equal(update.revision,"version1");
    assert.deepEqual(JSON.parse(JSON.stringify(update.server)),{...server,command:"other program"});
    ui.receive({type:"error",ticket:update.ticket,message:"Settings changed."});
    assert.equal(ui.get("mcpStatus").textContent,"Settings changed.");
    assert.equal(ui.get("mcpFields").disabled,false);
    assert.equal(ui.get("mcpCommand").value,"other program");
    ui.click("mcpReload");
    assert.ok(ui.get("settingsDiscardDialog").open);
    ui.click("settingsKeepEditing");
    assert.equal(ui.get("mcpCommand").value,"other program");
    ui.click("mcpReload");
    ui.click("settingsDiscard");
    ui.receive({...reply,revision:"version2",ticket:ui.sent.at(-1).ticket});
    assert.equal(ui.get("mcpForm").hidden,true);
    ui.get("mcpList").children[0].children[2].onclick();
    const toggle=ui.sent.at(-1);
    assert.equal(toggle.type,"setMcpServerEnabled");
    assert.equal(toggle.enabled,false);
    assert.equal(toggle.revision,"version2");
    ui.receive({type:"clear"});
    ui.receive({...reply,ticket:toggle.ticket});
    assert.equal(ui.get("mcpDialog").open,false);
    ui.receive(data);
    ui.receive({type:"running",conversationKey:"next-turn"});
    assert.equal(ui.get("mcpSettings").disabled,true);
    ui.receive({type:"finished",outcome:"failed"});
    assert.equal(ui.get("mcpSettings").disabled,false);
  });
  test(client+" keeps the original follow-up when cancelling a rewrite and ignores late replies",()=>{
    const ui=view(client), conversationKey="saved", text="Verify the build.";
    ui.receive({type:"ready",sessions:[],presets:[],modelCatalog:[],favoriteModels:[],conversationKey,
      sessionId:"saved",suggestionReplyIndex:5,savedFollowup:{text}});
    ui.click("improve");
    const {ticket}=ui.sent.at(-1);
    assert.equal(ui.get("cancelRewrite").hidden,false);
    ui.click("cancelRewrite");
    assert.equal(ui.sent.at(-1).type,"cancelSuggestion");
    assert.equal(ui.sent.at(-1).ticket,ticket);
    assert.equal(ui.get("cancelRewrite").hidden,true);
    assert.equal(ui.suggestion(),text);
    assert.equal(ui.get("improve").disabled,false);
    ui.click("improve");
    ui.receive({type:"suggestion",ticket,conversationKey,text:"Stale rewrite."});
    assert.equal(ui.get("cancelRewrite").hidden,false);
    ui.click("cancelRewrite");
    ui.click("useFollowup");
    assert.equal(ui.get("prompt").value,text);
  });
  test(client+" offers editable inline prompts and ignores stale suggestions",async()=>{
    const ui=view(client),key="current-turn", input=ui.get("prompt");
    const ready={type:"ready",sessions:[],presets:[],modelCatalog:[],favoriteModels:[],conversationKey:key,followups:true};
    const deliver=(request,text,conversationKey=key)=>ui.receive({type:"suggestion",ticket:request.ticket,conversationKey,text});
    ui.receive(ready);
    assert.equal(input.value,"");
    assert.match(ui.suggestion(),/workspace/);
    if (client==="desktop") {
      assert.equal(input.placeholder,"Ask a question or describe a change");
      assert.equal(ui.get("useFollowup").hidden,false);
      assert.ok(ui.get("suggestionKeys").textContent.includes(ui.suggestion()));
    }
    assert.ok(!ui.sent.some(message=>message.type==="suggest"));
    ui.click("improve");
    const first=ui.sent.at(-1);
    assert.equal(first.draft,ui.suggestion());
    deliver(first,"Explain the build.");
    assert.equal(ui.suggestion(),"Explain the build.");
    let prevented=false;
    const tab={key:"Tab",preventDefault(){prevented=true;}};
    input.onkeydown({...tab,shiftKey:true});
    assert.equal(prevented,false);
    input.onkeydown(tab);
    assert.equal(prevented,true);
    assert.equal(input.value,"Explain the build.");
    ui.click("improve");
    const second=ui.sent.at(-1);
    input.value="Write tests.";input.oninput();
    assert.equal(ui.sent.at(-1).type,"cancelSuggestion");
    deliver(second,"Stale rewrite.");
    assert.equal(input.value,"Write tests.");
    ui.click("improve");
    const third=ui.sent.at(-1);
    deliver(third,"Another chat.","wrong-key");
    assert.equal(input.value,"Write tests.");
    deliver(third,"Add a test for parsing the manifest.");
    ui.receive({...ready,sessionId:"saved"});
    ui.receive({type:"scheduleDue",conversationKey:key,id:"due"});
    assert.ok(!ui.sent.some(message=>message.type==="takeScheduled"));
    assert.equal(ui.active(),"rewriteDialog");
    assert.equal(input.value,"Write tests.");
    assert.equal(ui.get("originalPrompt").textContent,input.value);
    assert.equal(ui.get("rewrittenPrompt").textContent,"Add a test for parsing the manifest.");
    ui.click("keepOriginal");
    assert.equal(ui.active(),undefined);
    assert.equal(input.value,"Write tests.");
    ui.click("improve");
    deliver(ui.sent.at(-1),"Add a test for parsing the manifest.");
    ui.click("useRewrite");
    assert.equal(input.value,"Add a test for parsing the manifest.");
    input.value="";input.oninput();
    ui.receive({...ready,sessionId:"saved"});
    ui.receive({type:"finished",conversationKey:key,outcome:"complete",suggestionReplyIndex:3});
    await new Promise(resolve=>setTimeout(resolve,750));
    const auto=ui.sent.at(-1);
    assert.equal(auto.followup,true);
    deliver(auto,"Verify the result.");
    assert.equal(input.value,"");
    assert.equal(ui.suggestion(),"Verify the result.");
    assert.equal(ui.get("useFollowup").hidden,false);
    input.value="My own next step.";input.oninput();
    assert.equal(ui.get("useFollowup").hidden,true);
    ui.click("useFollowup");
    assert.equal(input.value,"My own next step.");
    assert.notEqual(ui.suggestion(),"Verify the result.");
    assert.ok(ui.sent.every(m=>m.type!=="run"));
  });
  if (client==="desktop") test("desktop restores only the active reply's suggestion and respects dismissal after editing",t=>{
    t.mock.timers.enable({apis:["setTimeout"]});
    const ui=view(client), input=ui.get("prompt");
    const ready={type:"ready",sessions:[],presets:[],modelCatalog:[],favoriteModels:[],conversationKey:"saved",
      sessionId:"saved",suggestionReplyIndex:5,savedFollowup:{text:"Verify the build."}};
    ui.receive(ready);
    const edit=text=>{input.value=text;input.oninput();};
    edit("My notes");
    assert.equal(ui.get("insertFollowup").hidden,false);
    assert.match(ui.get("insertFollowup")["aria-description"],/Verify the build\./);
    edit("");
    assert.equal(ui.get("insertFollowup")["aria-description"],undefined);
    assert.equal(ui.suggestion(),"Verify the build.");
    input.onkeydown({key:"Escape",preventDefault(){}});
    edit("More notes");
    edit("");
    assert.equal(ui.suggestion(),"");
    ui.receive({type:"clear"});
    ui.receive({...ready,conversationKey:"next",sessionId:"next",savedFollowup:{text:"Review changes."}});
    edit("Local notes");
    edit("");
    assert.equal(ui.suggestion(),"Review changes.");
    t.mock.timers.tick(5000);
    assert.ok(!ui.sent.some(message=>message.type==="suggest" || message.type==="run"));
  });
  test(client+" restores a follow-up or its dismissal and regenerates only on request",t=>{
    t.mock.timers.enable({apis:["setTimeout"]});
    const ui=view(client),input=ui.get("prompt");
    const ready={type:"ready",sessions:[],presets:[],modelCatalog:[],favoriteModels:[],conversationKey:"saved",
      sessionId:"saved",suggestionReplyIndex:5,followups:true};
    for (const savedFollowup of [undefined,{text:"Verify the build."},{dismissed:true}]) {
      ui.receive({type:"clear"});
      ui.receive({...ready,savedFollowup});
      t.mock.timers.tick(5000);
      assert.equal(ui.sent.filter(m=>m.type==="suggest").length,0);
      assert.equal(ui.get("useFollowup").hidden,client==="desktop" ? !!savedFollowup?.dismissed : !savedFollowup?.text);
      assert.equal(ui.get("regenerateFollowup").hidden,false);
      if (savedFollowup?.text) {
        assert.equal(ui.suggestion(),savedFollowup.text);
        if (client==="desktop") {
          assert.equal(input.placeholder,"Ask a question or describe a change");
          assert.equal(ui.get("suggestionCaption").textContent,"Suggested follow-up");
          assert.ok(ui.get("suggestionKeys").textContent.includes(savedFollowup.text));
        }
        input.onkeydown({key:"Escape",preventDefault(){}});
        assert.equal(ui.sent.at(-1).type,"dismissFollowup");
        assert.equal(ui.sent.at(-1).replyIndex,5);
      }
    }
    ui.click("regenerateFollowup");
    const request=ui.sent.at(-1);
    assert.equal(request.regenerate,true);
    ui.receive({type:"suggestion",conversationKey:"saved",ticket:request.ticket,text:"Run the build."});
    assert.equal(ui.suggestion(),"Run the build.");
  });
  test(client+" keeps a local follow-up when the model is unavailable or has no proposal",t=>{
    t.mock.timers.enable({apis:["setTimeout"]});
    const ui=view(client), input=ui.get("prompt");
    const ready={type:"ready",sessions:[],presets:[],modelCatalog:[],favoriteModels:[],
      sessionId:"saved",conversationKey:"chat",followups:true};
    ui.receive({type:"resumed",history:[{role:"assistant",text:"The staging row remains unchecked."}]});
    ui.receive(ready);
    const fallback=ui.suggestion();
    assert.match(fallback,/verify/);
    if (client==="desktop") assert.equal(fallback,"How can I verify the staging row?");
    else assert.match(fallback,/staging row remains unchecked/);
    assert.match(ui.get("promptHint").title,/Built-in/);
    assert.equal(ui.get("improve").disabled,false);
    for (const [index,response] of [[2,{text:""}],[4,{error:"Provider offline."}]]) {
      ui.receive({type:"finished",conversationKey:"chat",outcome:"complete",suggestionReplyIndex:index});
      t.mock.timers.tick(1000);
      const request=ui.sent.at(-1);
      assert.equal(request.followup,true);
      ui.receive({type:"suggestion",conversationKey:"chat",ticket:request.ticket,...response});
      assert.equal(ui.suggestion(),fallback);
      const count=ui.sent.length;
      ui.receive({...ready,suggestionReplyIndex:index});
      t.mock.timers.tick(5000);
      assert.equal(ui.sent.length,count);
    }
    ui.receive({type:"followupSetting",conversationKey:"chat",enabled:false});
    assert.notEqual(ui.suggestion(),fallback);
    assert.equal(ui.get("promptHint").textContent,"");
    assert.equal(input.value,"");
  });
  test(client+" offers durable permissions in a fresh chat and reports a retired routing preset before send",()=>{
    const ui=view(client), conversationKey="new", initial={read:true,edit:false,commands:false,mcp:false,web:false,conversations:false};
    const state={current:initial,defaults:initial,inheritsDefaults:true};
    ui.receive({type:"ready",sessions:[],modelCatalog:[],favoriteModels:[],presets:["available"],selectedPreset:"removed",
      conversationKey,actPermissions:state});
    ui.receive({type:"workflowState",conversationKey,state:{mode:"act"}});
    assert.match(ui.get("routingPresetNotice").textContent,/removed.*unavailable/);
    ui.get("prompt").value="Keep this draft.";
    ui.get("prompt").oninput();
    assert.equal(ui.get("send").disabled,true);
    assert.equal(ui.get("improve").disabled,true);
    ui.get("form").onsubmit({preventDefault(){}});
    assert.ok(!ui.sent.some(message=>message.type==="run"));
    ui.get("presets").value="available";
    ui.get("presets").onchange();
    assert.deepEqual({...ui.sent.at(-1)},{type:"setRoutingPreset",conversationKey,preset:"available",previousPreset:"removed"});
    ui.receive({type:"routingPreset",conversationKey,preset:"available",presets:["available"]});
    assert.equal(ui.get("routingPresetNotice").hidden,true);
    assert.equal(ui.get("send").disabled,false);
    ui.click("actPermissions");
    ui.receive({type:"actPermissions",ticket:ui.sent.at(-1).ticket,conversationKey,...state});
    assert.equal(ui.get("permissionScope").value,"defaults");
    assert.match(ui.get("permissionDefaults").textContent,/This and future/);
    ui.get("permissionFull").checked=true;
    ui.get("permissionFull").onchange();
    ui.get("models").value="chosen-for-new-chat";
    ui.click("savePermissions");
    assert.equal(ui.sent.at(-1).scope,"defaults");
    assert.equal(ui.sent.at(-1).draftModel,"chosen-for-new-chat");
  });
  test(client+" shows saved failures and the local JSON file beside the save button",()=>{
    const ui=view(client), conversationKey="sample";
    ui.receive({type:"ready",sessions:[],conversationKey,presets:[],modelCatalog:[],favoriteModels:[]});
    ui.click("troubleshoot");
    assert.equal(ui.active(),"reportDialog");
    assert.equal(ui.sent.at(-1).type,"troubleshooting");
    ui.receive({type:"troubleshooting",conversationKey,workspaceSelected:true,providerReady:true,repository:"example/help"});
    assert.equal(ui.get("diagnosticSummary").textContent,"Unsent conversation");
    assert.equal(ui.get("reviewReportIssue").hidden,true);
    ui.click("openDraftIssueForm");
    assert.deepEqual({...ui.sent.at(-1)},{type:"openDraftIssueForm",conversationKey,repository:"example/help"});
    ui.click("dismissReport");
    ui.click("troubleshoot");
    const diagnostics={outcome:"failed",mode:"act",failure:{type:"provider",httpStatus:429},toolCalls:0,elapsedMs:240};
    ui.receive({type:"troubleshooting",conversationKey,workspaceSelected:true,providerReady:true,repository:"example/help",diagnostics});
    assert.match(ui.get("diagnosticSummary").textContent,/HTTP 429.*0 tool calls/);
    assert.match(ui.get("diagnosticGuidance").textContent,/rate or usage limit/);
    assert.equal(ui.get("description").value,"Provider request failed (HTTP 429).");
    assert.equal(ui.get("reviewReportIssue").hidden,client==="desktop");
    const save=()=>ui.get("reportForm").onsubmit({preventDefault(){},submitter:{id:"saveLocalReport"}});
    save();
    assert.equal(ui.sent.at(-1).reviewIssue,false);
    assert.equal(ui.get("saveLocalReport").disabled,true);
    ui.receive({type:"reportError",conversationKey,message:"Cannot write the report."});
    assert.equal(ui.get("localReportStatus").textContent,"Cannot write the report.");
    assert.equal(ui.get("saveLocalReport").disabled,false);
    save();
    ui.receive({type:"reported",conversationKey:"previous",path:"other.json"});
    assert.equal(ui.get("saveLocalReport").disabled,true);
    ui.receive({type:"reported",conversationKey,path:"/reports/test.json"});
    assert.equal(ui.active(),"reportDialog");
    assert.equal(ui.get("localReportPath").textContent,"/reports/test.json");
    assert.doesNotMatch(ui.get("status").textContent || "",/test\.json/);
    ui.click("openLocalReport");
    assert.deepEqual({...ui.sent.at(-1)},{type:"showReport",conversationKey});
    ui.receive({type:"reportError",conversationKey,message:"Could not open the default JSON app."});
    assert.equal(ui.get("localReportStatus").textContent,"Could not open the default JSON app.");
    assert.equal(ui.get("localReportResult").hidden,false);
    assert.equal(ui.get("localReportPath").textContent,"/reports/test.json");
    ui.click("dismissReport");
    ui.receive({type:"running",conversationKey:"running"});
    ui.click("troubleshoot");
    assert.equal(ui.get("diagnosticSummary").textContent,"Turn in progress");
    ui.receive({type:"finished",conversationKey:"running",outcome:"cancelled"});
    ui.receive({type:"runSettled",conversationKey:"running",outcome:"cancelled"});
    assert.deepEqual({...ui.sent.at(-1)},{type:"troubleshooting",conversationKey:"running"});
    ui.receive({type:"clear"});
    assert.equal(ui.get("localReportResult").hidden,true);
    assert.equal(ui.get("openLocalReport").hidden,true);
  });
  if (client==="editor") test("editor keeps a refused issue available for browser review",()=>{
    const ui=view(client), conversationKey="sample";
    ui.receive({type:"ready",sessions:[],conversationKey,presets:[],modelCatalog:[],favoriteModels:[]});
    ui.click("troubleshoot");
    ui.receive({type:"troubleshooting",conversationKey,diagnostics:{outcome:"failed"}});
    ui.get("reportForm").onsubmit({preventDefault(){},submitter:{id:"reviewReportIssue"}});
    assert.equal(ui.sent.at(-1).reviewIssue,true);
    assert.equal(ui.sent.some(message=>message.type==="publishIssue"),false);
    ui.receive({type:"issuePreview",conversationKey,repository:"example/help",title:"Failed request",body:"Reviewed diagnostics",previewId:"inline"});
    ui.click("publishIssue");
    assert.equal(ui.get("issueDialog").open,true);
    assert.equal(ui.get("cancelIssue").disabled,true);
    ui.receive({type:"issuePublishError",conversationKey,message:"Sign in to GitHub.",uncertain:false});
    assert.match(ui.get("issuePublishStatus").textContent,/Sign in/);
    ui.click("browserIssue");
    assert.deepEqual({...ui.sent.at(-1)},{type:"openReviewedIssueForm",conversationKey,previewId:"inline"});
    ui.receive({type:"issuePublishError",conversationKey,message:"Check the repository.",uncertain:true});
    assert.equal(ui.get("publishIssue").disabled,true);
    assert.equal(ui.get("browserIssue").textContent,"Check issues on GitHub");
    ui.click("cancelIssue");
  });
  if (client==="editor") test("editor prepares attachment files and reveals them before or after creating a summary issue",()=>{
    const ui=view(client), conversationKey="sample";
    ui.receive({type:"ready",sessions:[],conversationKey,presets:[],modelCatalog:[],favoriteModels:[]});
    const preview={type:"issuePreview",conversationKey,repository:"example/help",title:"Failed request",body:"Reviewed diagnostics",previewId:"inline"};
    ui.receive(preview);
    ui.click("prepareIssueAttachments");
    assert.deepEqual({...ui.sent.at(-1)},{type:"prepareIssueAttachments",conversationKey,previewId:"inline"});
    ui.receive({...preview,body:"Short summary",previewId:"files",attachments:[{name:"diagnostics.json",bytes:12000}]});
    assert.equal(ui.get("issueBody").value,"Short summary");
    assert.equal(ui.get("issueAttachmentSection").hidden,false);
    assert.equal(ui.get("publishIssue").textContent,"Create issue with summary only");
    assert.equal(ui.get("browserIssue").textContent,"Copy summary and attach files on GitHub");
    assert.equal(ui.get("issueActions").children[0],ui.get("browserIssue"));
    const [label,reveal]=ui.get("issueAttachmentFiles").children[0].children;
    assert.match(label.textContent,/diagnostics\.json/);
    reveal.onclick();
    assert.deepEqual({...ui.sent.at(-1)},{type:"showIssueAttachment",conversationKey,previewId:"files",name:"diagnostics.json"});
    ui.click("publishIssue");
    ui.receive({type:"issuePublished",conversationKey,url:"https://github.com/example/help/issues/42"});
    assert.match(ui.get("issuePublishStatus").textContent,/attach files in a comment/);
    assert.equal(ui.get("issueAttachmentSection").hidden,false);
  });
  test(client+" applies Act permissions to the selected scope and discards cancelled edits",()=>{
    const ui=view(client), conversationKey="task-one";
    const none={read:false,edit:false,commands:false,mcp:false,web:false,conversations:false};
    const defaults={...none,read:true}, current={...none,edit:true}, full={read:true,edit:true,commands:true,mcp:true,web:true,conversations:true};
    const state={current,defaults,conversationKey};
    const reply=(values=state,ticket=ui.sent.at(-1).ticket)=>ui.receive({type:"actPermissions",ticket,...values});
    const toggle=(id,on)=>{ui.get(id).checked=on;ui.get(id).onchange();};
    ui.receive({type:"ready",modelCatalog:[],favoriteModels:[],sessions:[],presets:[],conversationKey,actPermissions:state});
    ui.receive({type:"workflowState",state:{mode:"act"}});
    const trigger=ui.get("actPermissions");
    assert.equal(trigger.textContent,"Permissions · Auto-allow edits");
    assert.equal(trigger.hidden,false);
    assert.equal(trigger["aria-description"],"Act can edit files without asking. Open to change approval rules.");
    ui.click("actPermissions");
    const first=ui.sent.at(-1);
    assert.equal(first.type,"getActPermissions");
    assert.equal(first.conversationKey,conversationKey);
    assert.equal(ui.get("permissionFields").disabled,true);
    ui.click("cancelPermissions");
    ui.click("actPermissions");
    reply(state,first.ticket);
    assert.equal(ui.get("permissionFields").disabled,true);
    reply();
    assert.equal(ui.get("permissionEdit").checked,true);
    assert.equal(ui.get("permissionRead").checked,false);
    const desktop=client==="desktop";
    assert.equal(ui.get("permissionFull").indeterminate,!desktop);
    assert.equal(ui.get("permissionSummary").textContent,desktop ? "Act can edit files without asking." : "Custom · 1 of 6 allowed");
    if (desktop) {
      assert.equal(ui.get("permissionEditAsk").checked,false);
      assert.equal(ui.get("permissionReadAsk").checked,true);
      assert.equal(ui.get("permissionCount").textContent,"Custom · 1 automatic · 5 ask");
    }
    assert.equal(ui.get("savePermissions").textContent,"Apply to this chat");
    toggle("permissionEdit",false);
    assert.equal(ui.get("permissionSummary").textContent,desktop ? "This chat · Effective now · Automatic for edits\nAfter applying · Ask every time" : "Ask every time");
    if (desktop) {
      assert.equal(ui.get("permissionCount").textContent,"0 automatic · 6 ask");
      assert.equal(ui.get("permissionEditAsk").checked,true);
      toggle("permissionCommands",true);
      toggle("permissionFull",true);
      toggle("permissionFull",false);
      assert.equal(ui.get("permissionCommands").checked,true);
      assert.equal(ui.get("permissionRead").checked,false);
      for (const scope of ["defaults","conversation"]) {
        ui.get("permissionScope").value=scope;
        ui.get("permissionScope").onchange();
      }
      assert.equal(ui.get("permissionCommands").checked,true);
      assert.equal(ui.get("permissionEdit").checked,false);
    }
    ui.click("cancelPermissions");
    ui.click("actPermissions");
    reply();
    assert.equal(ui.get("permissionEdit").checked,true);
    ui.get("permissionScope").value="defaults";
    ui.get("permissionScope").onchange();
    assert.equal(ui.get("permissionRead").checked,true);
    assert.equal(ui.get("permissionEdit").checked,false);
    toggle("permissionFull",true);
    assert.equal(ui.get("permissionWeb").checked,true);
    if (desktop) {
      assert.equal(ui.get("permissionWebAsk").checked,false);
      assert.equal(ui.get("permissionSummary").textContent,"New chat defaults · Effective now · Automatic for reads\nAfter applying · Full Automatic · All actions");
    }
    ui.click("savePermissions");
    const sent=ui.sent.at(-1);
    assert.equal(sent.type,"setActPermissions");
    assert.equal(sent.scope,"defaults");
    assert.equal(sent.conversationKey,conversationKey);
    assert.deepEqual({...sent.permissions},full);
    assert.deepEqual({...sent.previousPermissions},defaults);
    assert.equal(ui.get("cancelPermissions").disabled,true);
    reply({...state,defaults:full});
    assert.equal(ui.active(),undefined);
    assert.equal(trigger.textContent,"Permissions · Auto-allow edits");
    ui.receive({type:"workflowState",state:{mode:"ask"}});
    assert.equal(trigger.hidden,true);
  });
  test(client+" trims long active history without dropping a newly submitted turn",()=>{
    const ui=view(client),chat=ui.get("chat");
    const rows=Array.from({length:121},(_,i)=>({role:"user",text:"Prior turn "+i}));
    ui.receive({type:"resumed",sessionId:"example",history:rows});
    ui.receive({type:"finished"});
    assert.equal(ui.sent.at(-1).type,"historyPage");
    ui.get("prompt").value="Next user turn";
    ui.get("form").onsubmit({preventDefault(){}});
    assert.equal(ui.sent.at(-1).type,"run");
    ui.receive({type:"historyPage",entries:rows.slice(-50),before:71,prepend:false});
    assert.equal(chat.children.at(-1).children[1].textContent,"Next user turn");
    ui.receive({type:"finished"});
    assert.equal(ui.sent.at(-1).type,"historyPage");
    ui.receive({type:"historyPage",entries:[...rows.slice(-49),{role:"user",text:"Next user turn"}],before:72,prepend:false});
    assert.equal(chat.childElementCount,50);
    assert.equal(ui.get("earlier").hidden,false);
  });
  test(client+" opens workflow dialogs on request and ignores responses after dismissal",()=>{
    const ui=view(client);
    ui.click("trees");
    assert.equal(ui.active(),"treesDialog");
    assert.equal(ui.sent.at(-1).type,"trees");
    assert.equal(ui.get("treeApply").disabled,true);
    ui.receive({type:"worktrees",items:[]});
    ui.get("treeTitle").value="Test change";
    ui.click("treeCreate");
    assert.equal(ui.sent.at(-1).title,"Test change");
    const tree={branch:"task-change",id:"tree-1"};
    ui.receive({type:"worktrees",items:[tree],active:tree.id});
    assert.equal(ui.get("treeList").value,tree.id);
    assert.equal(ui.get("treeCurrentBranch").textContent,tree.branch);
    assert.equal(ui.get("treeUse").disabled,true);
    ui.get("treePublishTitle").value="Publish the test change";
    ui.click("treePublish");
    assert.equal(ui.sent.at(-1).title,"Publish the test change");
    assert.equal(ui.get("treeApply").disabled,false);
    ui.click("treeApply");
    assert.equal(ui.sent.at(-1).id,tree.id);
    const status=ui.get("treesDialog[role=status]");
    ui.receive({type:"worktreeProgress",id:tree.id,text:"Checking the primary workspace…"});
    ui.receive({type:"worktreeProgress",id:"other-tree",text:"Staging changes…"});
    assert.equal(status.textContent,"Checking the primary workspace…");
    ui.click("closeTrees");
    ui.receive({type:"worktreeProgress",id:tree.id,text:"Staging changes…"});
    assert.equal(status.textContent,"Checking the primary workspace…");

    ui.click("rules");
    assert.equal(ui.active(),"rulesDialog");
    assert.equal(ui.sent.at(-1).type,"rules");
    for (const notice of ["Worktree changes applied.","Worktree removed."])
      ui.receive({type:"worktrees",items:[],notice});
    assert.equal(ui.get("treesDialog").open,false);
    assert.equal(ui.active(),"rulesDialog");
    ui.receive({type:"ruleSources",sources:[{kind:"project",path:"AGENTS.md",scope:"."}]});
    assert.equal(ui.get("ruleSources").children[0].textContent,"AGENTS.md · Workspace root");
    ui.get("rulesPath").value="src";
    ui.click("lookupRules");
    assert.equal(ui.sent.at(-1).path,"src");
    ui.click("closeRules");
    ui.click("trees");
    ui.receive({type:"ruleSources",sources:[],truncated:false});
    assert.equal(ui.get("rulesDialog").open,false);
    assert.equal(ui.active(),"treesDialog");
    ui.click("closeTrees");
    ui.receive({type:"worktrees",items:[tree]});
    assert.equal(ui.active(),undefined);
  });
  test(client+" sends a conversation message once and preserves the next draft",()=>{
    const ui=view(client), refresh={type:"inbox",messages:[],before:null,recipients:[{sessionId:"recipient"}]};
    const respond=extra=>ui.receive({...refresh,ticket:ui.sent.at(-1).ticket,...extra});
    ui.click("mail");
    respond();
    assert.equal(ui.get("recipient").value,"");
    assert.equal(ui.get("sendMail").disabled,true);
    ui.get("recipient").value="recipient";
    ui.get("recipient").onchange();
    ui.get("mailText").value="First update";
    ui.click("sendMail");
    const send=ui.sent.at(-1);
    assert.equal(send.type,"sendMessage");
    assert.equal(ui.get("sendMail").disabled,true);
    ui.click("sendMail");
    ui.click("closeMail");
    ui.click("mail");
    assert.equal(ui.sent.at(-1),send);
    ui.get("mailText").value="Next update";
    respond({sent:true});
    assert.equal(ui.get("mailText").value,"Next update");
    assert.equal(ui.get("sendMail").disabled,false);
    ui.click("sendMail");
    respond({type:"error",message:"Message failed",background:true});
    assert.equal(ui.get("mailText").value,"Next update");
    assert.equal(ui.get("sendMail").disabled,false);
    ui.click("sendMail");
    respond({sent:true});
    assert.equal(ui.get("mailText").value,"");

    ui.click("refreshMail");
    const old=ui.sent.at(-1);
    ui.receive({type:"clear"});
    ui.click("mail");
    ui.receive({...refresh,ticket:old.ticket,before:"older"});
    assert.equal(ui.get("sendMail").disabled,true);
    assert.equal(ui.get("olderMail").hidden,true);
    respond();
    assert.equal(ui.get("sendMail").disabled,true);
  });
  test(client+" keeps identical drafts addressed to different conversations and disables a missing sender",()=>{
    const ui=view(client), address=ui.get("recipient"), text=ui.get("mailText"), inbox=ui.get("inbox");
    const recipients=[{sessionId:"alpha",title:"Diagnostics"},{sessionId:"beta",title:"Release"}];
    const messages=[{from:"alpha",text:"A note",sentAt:"Monday"},{from:"deleted",text:"Old note",sentAt:"Friday"}];
    const respond=(fields={})=>ui.receive({type:"inbox",ticket:ui.sent.at(-1).ticket,recipients,messages,...fields});
    ui.click("mail"); respond();
    const reply=inbox.children[0].children[2];
    assert.equal(reply["aria-label"],"Reply to Diagnostics");
    assert.equal(inbox.children[1].children[2].disabled,true);
    text.value="Unaddressed text";
    reply.onclick();
    assert.equal(address.value,"alpha");
    assert.equal(text.value,"");
    text.value="Same draft"; ui.click("sendMail");
    assert.equal(ui.sent.at(-1).to,"alpha");
    address.value="beta";address.onchange();
    text.value="Same draft";
    respond({sent:true,refreshFailed:true});
    assert.equal(address.value,"beta");
    assert.equal(text.value,"Same draft");
    assert.match(ui.get("mailDialog[role=status]").textContent,/Message sent.*refresh/);
    address.value="";address.onchange();
    assert.equal(text.value,"Unaddressed text");
    address.value="beta";address.onchange();
    ui.click("refreshMail");respond({recipients:[recipients[0]]});
    assert.equal(ui.get("sendMail").disabled,true);
    assert.equal(address.value,"beta");
    assert.match(address.children.at(-1).text,/Unavailable.*Release/);
    assert.equal(text.value,"Same draft");
  });
  test(client+" restores unsent inbox drafts per sender and recipient across restarts",()=>{
    const saved=new Map(), recipients=[{sessionId:"alpha",title:"Diagnostics"},{sessionId:"beta",title:"Notes"}];
    let ui=view(client,{saved});
    function open(id) {
      ui.receive({type:"clear"});
      ui.receive({type:"location",workspaceKey:"project",draftKey:"project."+id,conversationKey:id});
      ui.receive({type:"ready",sessions:[],sessionId:id,conversationKey:id,modelCatalog:[],favoriteModels:[],presets:[]});
      ui.click("mail");
      ui.receive({type:"inbox",ticket:ui.sent.at(-1).ticket,recipients,messages:[]});
    }
    function write(text) {
      ui.get("mailText").value=text;
      ui.get("mailText").oninput();
    }
    function address(id) {
      ui.get("recipient").value=id;
      ui.get("recipient").onchange();
    }
    open("handoff");
    address("alpha"); write("Windows passed");
    address("beta"); write("Prepare notes");
    address(""); write("Unaddressed note");
    address("alpha");
    open("investigation");
    assert.equal(ui.get("recipient").value,"");
    assert.equal(ui.get("mailText").value,"");
    address("alpha"); write("Someone else's message");
    ui=view(client,{saved});
    open("handoff");
    assert.equal(ui.get("recipient").value,"alpha");
    assert.equal(ui.get("mailText").value,"Windows passed");
    ui.click("sendMail");
    open("investigation");
    ui.receive({type:"mailDelivered",draftKey:"project.handoff",to:"alpha",text:"Windows passed"});
    assert.equal(ui.get("mailText").value,"Someone else's message");
    open("handoff");
    assert.equal(ui.get("mailText").value,"Unaddressed note");
    address("beta");
    assert.equal(ui.get("mailText").value,"Prepare notes");
    address("alpha");
    assert.equal(ui.get("mailText").value,"");
    ui.receive({type:"deletedChatDraft",draftKey:"project.handoff"});
    open("handoff");
    assert.equal(ui.get("mailText").value,"");
    address("beta");
    assert.equal(ui.get("mailText").value,"");
  });
}
