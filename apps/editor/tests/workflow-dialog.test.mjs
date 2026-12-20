import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const script = (await Promise.all(["context.js","actions.js","model-picker.js","act-permissions.js","mcp-settings.js","chat.js"].map(name=>fs.readFile(new URL("../media/"+name,import.meta.url),"utf8")))).join("\n");

// Drive the packaged chat script through the two real message interfaces.
// Hosting only the DOM operations used here lets a test deliver replies in an
// exact order, including after a user has closed one modal and opened another.
function view(client) {
  const elements = new Map(), sent = [];
  let active, receive;
  const get = id => {
    if (!elements.has(id)) elements.set(id,{
      value:"",open:false,disabled:false,children:[],
      focus(){}, reset(){}, setAttribute(name,value) { this[name]=value; },
      showModal() { this.open=true; active=id; },
      close() { this.open=false; if (active===id) active=undefined; },
      replaceChildren(...children) { this.children=children; },
      append(...children) { this.children.push(...children); },
      get childElementCount() {return this.children.length;},
      querySelector:selector=>get(id+selector),
    });
    return elements.get(id);
  };
  get("prompt").form=get("form");
  const transport = {postMessage:message=>sent.push(message),onMessage:fn=>{receive=fn;}};
  const window = {codefactory:transport,addEventListener:(_event,fn)=>{receive=data=>fn({data});}};
  const document = {getElementById:get,querySelector:get,createElement:()=>({
    dataset:{},children:[], focus(){}, setAttribute(name,value){this[name]=value;},
    append(...children){this.children.push(...children);},add(option){this.children.push(option);},
    get firstElementChild(){return this.children[0];},
  })};
  class Option { constructor(text,value) { this.text=text; this.value=value; } }
  vm.runInNewContext(script,{window,document,Option,performance,setTimeout,clearTimeout,
    markdownReply:()=>({append(){}}),...(client==="editor" && {acquireVsCodeApi:()=>transport})});
  if (client==="desktop") receive({type:"desktopSetup",workspace:"example",profileName:"test.json"});
  return {get,sent,receive,active:()=>active,click:id=>get(id).onclick()};
}

for (const client of ["editor","desktop"]) {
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
    assert.equal(ui.get("mcpEnv").children[0].children[2].value,"");
    ui.get("mcpCommand").value="other program";
    ui.receive(data);
    ui.get("mcpForm").onsubmit({preventDefault(){}});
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
  test(client+" ignores dismissed, out-of-order and edited suggestion previews",()=>{
    const ui=view(client),key="current-turn", input=ui.get("prompt");
    ui.receive({type:"ready",sessions:[],presets:[],modelCatalog:[],favoriteModels:[],conversationKey:key,followups:true});
    const deliver=(request,text,conversationKey=key)=>ui.receive({type:"suggestion",ticket:request.ticket,conversationKey,text});
    input.value="Rewrite my draft.";
    ui.click("suggest");
    const first=ui.sent.at(-1);
    ui.click("closeSuggestion");
    assert.equal(ui.sent.at(-1).type,"cancelSuggestion");
    ui.click("suggest");
    const second=ui.sent.at(-1);
    deliver(first,"Old rewrite.");
    assert.equal(ui.get("useSuggestion").disabled,true);
    deliver(second,"Other session.","different");
    assert.equal(ui.get("useSuggestion").disabled,true);
    deliver(second,"Fresh rewrite.");
    ui.click("useSuggestion");
    assert.equal(input.value,"Fresh rewrite.");
    input.value="";
    ui.receive({type:"finished",conversationKey:key,outcome:"complete"});
    const auto=ui.sent.at(-1);
    assert.equal(auto.followup,true);
    input.value="My own next step.";input.oninput();
    assert.equal(ui.sent.at(-1).ticket,auto.ticket);
    deliver(auto,"Delayed follow-up.");
    assert.equal(ui.get("followupPreview").hidden,true);
    assert.equal(input.value,"My own next step.");
    assert.ok(ui.sent.every(m=>m.type!=="run"));
  });
  test(client+" applies Act permissions to the selected scope and discards cancelled edits",()=>{
    const ui=view(client), conversationKey="task-one";
    const none={read:false,edit:false,commands:false,mcp:false,web:false};
    const defaults={...none,read:true}, current={...none,edit:true}, full={read:true,edit:true,commands:true,mcp:true,web:true};
    const state={current,defaults,conversationKey};
    const reply=(values=state,ticket=ui.sent.at(-1).ticket)=>ui.receive({type:"actPermissions",ticket,...values});
    const toggle=(id,on)=>{ui.get(id).checked=on;ui.get(id).onchange();};
    ui.receive({type:"ready",modelCatalog:[],favoriteModels:[],sessions:[],presets:[],conversationKey,actPermissions:state});
    ui.receive({type:"workflowState",state:{mode:"act"}});
    const trigger=ui.get("actPermissions");
    assert.equal(trigger.textContent,"Permissions · Auto-allow edits");
    assert.equal(trigger.hidden,false);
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
    assert.equal(ui.get("permissionFull").indeterminate,true);
    toggle("permissionEdit",false);
    assert.equal(ui.get("permissionStatus").textContent,"Ask every time");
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
    assert.equal(ui.get("treeApply").disabled,false);
    ui.click("treeApply");
    assert.equal(ui.sent.at(-1).id,tree.id);
    ui.click("closeTrees");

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
}
