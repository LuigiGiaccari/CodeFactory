import test from "node:test";
import assert from "node:assert/strict";
import {normalizeProfile} from "../packages/engine/profile.js";
import {selectRoute,withRouterPriorities} from "../packages/engine/router.js";
import {workerRoute} from "../packages/engine/model-operation.js";
import {decideRoute} from "../packages/engine/decision-router.js";

function fixture() {
  const routerModels = {planner:"lab/planner", coder:"lab/coder", smallWorker:"lab/fast",
    largeWorker:"lab/worker", longContext:"lab/long"};
  return {version:1, connection:{baseURL:"http://localhost"}, routerModels,
    models:[...Object.values(routerModels),"included"].map(id => ({id})), defaultProfile:"frontier"};
}

test("one private role map installs selectable presets in a fresh profile", () => {
  const raw = fixture(), config = normalizeProfile(raw), roles = raw.routerModels;
  assert.deepEqual(config.profiles.map(group => group.id),["balance","frontier"]);
  assert.equal(raw.profiles,undefined);
  const pick = (profile, options) => selectRoute(config,{profile,...options}).model;
  assert.equal(pick("frontier",{mode:"plan"}),roles.planner);
  assert.equal(pick("balance",{mode:"plan"}),roles.coder);
  assert.equal(pick("frontier",{mode:"act",prompt:"Implement the change"}),roles.coder);
  for (const profile of ["frontier","balance"]) {
    assert.equal(pick(profile,{isSubAgent:true,estimatedTokens:100000}),roles.smallWorker);
    const longer = selectRoute(config,{profile,isSubAgent:true,estimatedTokens:100001});
    assert.equal(longer.model,roles.largeWorker);
    assert.ok(!longer.candidates.includes(roles.smallWorker));
    assert.equal(pick(profile,{estimatedTokens:180000}),roles.longContext);
  }
  assert.equal(pick("frontier",{model:roles.smallWorker,estimatedTokens:100001}),roles.smallWorker);
  assert.deepEqual(normalizeProfile(config),config);
});

test("worker operations rank the requested work and honor the profile's long-context rule", () => {
  const raw = fixture(), roles = raw.routerModels;
  const frontier = normalizeProfile(raw).profiles.find(group=>group.id==="frontier");
  // An existing private Frontier profile can declare its roles on the decision preset.
  delete raw.routerModels;
  raw.profiles = [{...frontier,contextMultiplier:1.2}];
  raw.frontierDecision = {model:"selector",roles};
  raw.models.find(m=>m.id===roles.largeWorker).maxInputTokens = 192000;
  raw.models.find(m=>m.id===roles.longContext).maxInputTokens = 450000;
  const config = normalizeProfile(raw);
  for (const profile of ["frontier","frontier-decision"]) {
    const request = {profile,mode:"act",isSubAgent:true,callerModel:roles.coder,estimatedTokens:2000};
    const pick = extra => selectRoute(config,{...request,...extra}).model;
    const task = "Compare the two proposals and explain the trade-offs.";
    assert.equal(workerRoute(config,{profile,mode:"act"},{draft:"Ask for a second opinion.",task,tokens:2000,
      callerModel:roles.coder}).route.model,roles.largeWorker);
    assert.equal(pick({prompt:"List the flags.\n\nInvestigate the cause of the crash."}),roles.smallWorker);
    assert.equal(pick({prompt:'Return this title: "Review the new pipeline".'}),roles.smallWorker);
    assert.equal(pick({prompt:task,failedModels:[roles.largeWorker]}),roles.smallWorker);
    assert.equal(pick({prompt:task,callerModel:roles.largeWorker}),roles.smallWorker);
    assert.equal(pick({prompt:task,model:roles.smallWorker}),roles.smallWorker);
    const saved = withRouterPriorities(config,{[profile]:{priority:[],subagentPriority:[roles.smallWorker]}});
    assert.equal(selectRoute(saved,{...request,prompt:task}).model,roles.smallWorker);
    assert.equal(pick({estimatedTokens:160000}),roles.largeWorker);
    assert.equal(pick({estimatedTokens:160001}),roles.longContext);
    assert.equal(pick({estimatedTokens:231000,prompt:task}),roles.longContext);
    for (const extra of [{disabledModels:[roles.longContext]}, {callerModel:roles.longContext}, {estimatedTokens:400000}])
      assert.equal(pick({estimatedTokens:231000,diagnostic:true,...extra}),null);
  }
});

test("existing custom presets, ordinary defaults and virtual IDs retain their meaning", () => {
  const raw = fixture(), free={id:"free",pool:["included"],rules:[]};
  raw.defaultProfile = "free";
  raw.profiles = [free, {id:"balance",pool:["included"],rules:[]}, {id:"custom",modelId:"frontier",pool:["included"],rules:[]}];
  const custom = normalizeProfile(raw);
  assert.deepEqual(custom.profiles,raw.profiles);
  assert.deepEqual(selectRoute(custom).candidates,["included"]);
  raw.profiles.pop();
  raw.aliases = {exact:{Frontier:"included"}};
  assert.deepEqual(normalizeProfile(raw).profiles,raw.profiles);
  raw.aliases = {prefixes:[{from:"front",to:"reserved-"}]};
  assert.deepEqual(normalizeProfile(raw).profiles,raw.profiles);
  delete raw.aliases;
  raw.models.push({id:"frontier"});
  assert.deepEqual(normalizeProfile(raw).profiles,raw.profiles);
  delete raw.routerModels;
  assert.deepEqual(normalizeProfile(raw).profiles,raw.profiles);
});

test("a declared balanced upgrade replaces retired IDs only in the selected preset", () => {
  const raw = fixture();
  raw.defaultProfile = "free";
  raw.models.push({id:"old-a"}); // old-b has already disappeared from the gateway.
  raw.routerModels.previousBalancedCoders = ["old-a","old-b"];
  raw.profiles = [
    {id:"free",pool:["included"],rules:[]},
    {id:"custom",pool:["old-a"],rules:[]},
    {id:"frontier",pool:["included"],rules:[]},
    {id:"balance",modelId:"my-balanced",pool:["old-b","included","old-a"],sticky:true,
      automaticInputLimits:{"old-a":2000,"old-b":1500},rules:[
        {name:"plan",category:"planning",match:{mode:"plan"},prefer:["old-a","old-b","included"]}],
      classifier:{enabled:true,model:"old-a",timeoutMs:1000,maxChars:200,categories:{planning:"Plan"}}},
  ];
  const before = structuredClone(raw), config = normalizeProfile(raw);
  assert.deepEqual(raw,before);
  assert.deepEqual(config.profiles.slice(0,3),raw.profiles.slice(0,3));
  const balanced=config.profiles[3];
  assert.deepEqual(balanced.pool,["lab/coder","included"]);
  assert.deepEqual(balanced.rules[0].prefer,["lab/coder","included"]);
  assert.deepEqual(balanced.automaticInputLimits,{"lab/coder":1500});
  assert.equal(balanced.classifier.model,"lab/coder");
  assert.deepEqual(normalizeProfile(config),config);
  assert.equal(selectRoute(config,{model:"my-balanced",mode:"plan"}).model,"lab/coder");
});

test("upgrading a Balanced coder also migrates the preset's decision routing references", () => {
  const raw=fixture(), roles=raw.routerModels;
  const oldRoles={...roles,coder:"retired-coder"};
  const balance={id:"balance",pool:Object.values(oldRoles),rules:[{name:"coding",prefer:["retired-coder"]}],
    decisionRouter:{model:"separate-selector",path:"v1/select",roles:oldRoles}};
  raw.routerModels={...roles,previousBalancedCoders:["retired-coder"]};
  raw.profiles=[balance];
  raw.defaultProfile="balance";
  for (const selector of ["separate-selector","retired-coder"]) {
    balance.decisionRouter.model=selector;
    const config=normalizeProfile(raw);
    const migrated=config.profiles.find(group=>group.id==="balance");
    assert.deepEqual(migrated.decisionRouter,{roles,path:"v1/select",
      model:selector==="retired-coder"?roles.coder:selector});
    assert.equal(selectRoute(config,{mode:"act"}).model,roles.coder);
    assert.deepEqual(normalizeProfile(config),config);
    assert.equal(balance.decisionRouter.roles.coder,"retired-coder");
    assert.equal(balance.decisionRouter.model,selector);
  }
});

test("role assignments require valid, distinct private catalog IDs", () => {
  for (const change of [m => delete m.planner, m => {m.smallWorker=m.coder;},
    m => {m.longContext="absent";}, m => {m.previousBalancedCoders="retired";}]) {
    const raw = fixture();
    change(raw.routerModels);
    assert.throws(() => normalizeProfile(raw),/Invalid profile/);
  }
  const shadowed = fixture();
  shadowed.aliases = {exact:{"lab/planner":"lab/fast"}};
  assert.throws(() => normalizeProfile(shadowed),/Invalid profile/);
});

test("the optional decision preset inherits Frontier and preserves the original and the default", () => {
  const raw = fixture();
  raw.defaultProfile = "balance";
  raw.frontierDecision = {model:"lab/selector",path:"v1/decisions",displayName:"Frontier with lab selector"};
  const original = structuredClone(raw);
  const config = normalizeProfile(raw);
  assert.deepEqual(raw,original);
  assert.equal(config.defaultProfile,"balance");
  const frontier = config.profiles.find(p => p.id === "frontier");
  const optIn = config.profiles.find(p => p.id === "frontier-decision");
  assert.equal(frontier.decisionRouter,undefined);
  assert.deepEqual(optIn.rules,frontier.rules);
  assert.deepEqual(optIn.pool,frontier.pool);
  assert.equal(optIn.displayName,raw.frontierDecision.displayName);
  assert.deepEqual(optIn.decisionRouter,{model:"lab/selector",path:"v1/decisions",roles:raw.routerModels});
  assert.deepEqual(normalizeProfile(config),config);
  assert.ok(!selectRoute(config,{profile:optIn.id,estimatedTokens:100001}).candidates.includes(raw.routerModels.smallWorker));
  assert.equal(selectRoute(config,{profile:optIn.id,model:raw.routerModels.smallWorker,estimatedTokens:100001}).model,raw.routerModels.smallWorker);
});

test("a private named Frontier can add the decision option without a routerModels map or duplicated virtual ID", () => {
  const raw = fixture();
  const base = normalizeProfile(raw).profiles[1];
  raw.profiles = [{...base,modelId:"provider/frontier"}];
  const roles = raw.routerModels;
  delete raw.routerModels;
  raw.frontierDecision = {model:"decision-only",roles};
  const config = normalizeProfile(raw);
  assert.deepEqual(config.profiles.map(p => p.id),["frontier","frontier-decision"]);
  assert.equal(config.profiles[1].modelId,undefined);
  assert.equal(config.profiles[1].displayName,"Frontier with decision routing");
  assert.deepEqual(config.profiles[0],raw.profiles[0]);
  raw.aliases = {exact:{"Frontier-Decision":roles.coder}};
  assert.deepEqual(normalizeProfile(raw).profiles,raw.profiles);
  delete raw.aliases;
  delete raw.frontierDecision.roles;
  assert.throws(() => normalizeProfile(raw),/requires five Frontier model roles/);
});

test("only ambiguous work in the opt-in preset uses a decision call", async () => {
  const raw = fixture();
  raw.frontierDecision = {model:"lab/selector"};
  const config = normalizeProfile(raw);
  let calls = 0;
  const complete = async () => {
    calls++;
    return {data:{answers:[{type:"choice",name:"route",choice:"planner",probabilities:[{value:"planner",probability:.92}]}]}};
  };
  async function run(profile,prompt,extras = {}) {
    const request = {profile,mode:"act",prompt,decisionPrompt:prompt,estimatedTokens:2000,...extras};
    return (await decideRoute(config,request,selectRoute(config,request),{complete})).model;
  }
  const mixed = "Fix the retry handler and compare the alternatives.";
  assert.equal(await run("frontier",mixed),raw.routerModels.coder);
  assert.equal(await run("frontier-decision","Fix the retry handler."),raw.routerModels.coder);
  assert.equal(await run("frontier-decision",mixed,{model:raw.routerModels.smallWorker,estimatedTokens:100001}),raw.routerModels.smallWorker);
  assert.equal(calls,0);
  assert.equal(await run("frontier-decision",mixed),raw.routerModels.planner);
  assert.equal(calls,1);
});
