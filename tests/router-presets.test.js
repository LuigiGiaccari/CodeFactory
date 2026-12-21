import test from "node:test";
import assert from "node:assert/strict";
import {normalizeProfile} from "../packages/engine/profile.js";
import {selectRoute} from "../packages/engine/router.js";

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
