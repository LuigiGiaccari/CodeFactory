import test from "node:test";
import assert from "node:assert/strict";
import { classifyRequest, completionOptions } from "../packages/engine/classify.js";
import { normalizeProfile } from "../packages/engine/profile.js";
import { selectRoute } from "../packages/engine/router.js";

function rawProfile() {
  return {
    version:1,connection:{baseURL:"https://service.example.invalid"},
    defaultProfile:"standard",models:[
      {id:"ordinary",pricing:{currency:"USD",inputPerMillion:0,outputPerMillion:0}},
      {id:"extended",reasoning:{levels:["medium"],off:{reasoning_effort:"none"}},
        pricing:{currency:"USD",inputPerMillion:1,outputPerMillion:2,cacheReadPerMillion:0.1}},
      {id:"picker"},
    ],
    profiles:[{id:"standard",modelId:"automatic",pool:["ordinary","extended"],
      classifier:{enabled:true,model:"picker",timeoutMs:1000,maxChars:4,categories:{sketch:"Visual tasks"},modes:["work"]},
      classifiedEffort:{true:"detailed",false:"brief"},
      rules:[{name:"picture",category:"sketch",match:{pattern:"map"},prefer:["extended"],reasoningEffort:"medium"},
        {name:"default",prefer:[]}],
    }],
  };
}
const features={prompt:"illustrate something",mode:"work"};

test("classifies once using the caller's transport and passes only bounded task content",async () => {
  const profile=normalizeProfile(rawProfile());
  const calls=[];
  const complete=async data => {
    calls.push(data);
    return {text:'{"category":"sketch","deliberate":true}',usage:{inputTokens:10,outputTokens:4}};
  };
  const classification=await classifyRequest(profile,{...features,model:"automatic"},{complete});
  assert.deepEqual(classification,{tier:"sketch",think:true});
  assert.equal(calls.length,1);
  assert.equal(calls[0].model,"picker");
  assert.equal(calls[0].connection.timeoutMs,1000);
  assert.equal(JSON.parse(calls[0].messages[1].content).task,"illu");
  assert.deepEqual(calls[0].tools,[]);
  const route=selectRoute(profile,{...features,classification});
  assert.deepEqual(route.candidates,["extended","ordinary"]);
  assert.deepEqual(completionOptions(profile,route,"extended"),{reasoning_effort:"medium"});
  assert.deepEqual(completionOptions(profile,route,"ordinary"),{});
  assert.deepEqual(completionOptions(profile,{classification:{think:false}},"extended"),{reasoning_effort:"none"});
  assert.deepEqual(completionOptions(profile,{thinking:true,reasoningEffort:"unknown"},"extended"),{});
});

test("handles invalid output and transport errors with the normal ordered pool",async () => {
  const profile=normalizeProfile(rawProfile());
  for (const complete of [
    async () => ({text:'{"category":"other","deliberate":true}'}),
    async () => ({text:'{"category":"sketch","deliberate":"true"}'}),
    async () => ({text:"plain text"}),
    async () => { throw new Error("unavailable"); },
  ]) {
    const classification=await classifyRequest(profile,features,{complete});
    assert.equal(classification,undefined);
    assert.deepEqual(selectRoute(profile,{...features,classification}).candidates,["ordinary","extended"]);
  }
});

test("requests reasoning off for classification only when the utility model supports it",async () => {
  const raw=rawProfile();
  for (const reasoning of [undefined,{off:{chat_template_kwargs:{enable_thinking:false}}}]) {
    raw.models.find(model => model.id==="picker").reasoning=reasoning;
    const profile=normalizeProfile(raw);
    let captured;
    const complete=async request => {
      captured=request;
      return {text:'{"category":"sketch","deliberate":true}'};
    };
    const choice=await classifyRequest(profile,features,{complete});
    assert.deepEqual(captured.options,reasoning?.off ?? {});
    assert.equal(captured.connection.timeoutMs,1000);
    assert.equal(choice.think,true);
    const route=selectRoute(profile,{...features,classification:choice});
    assert.deepEqual(completionOptions(profile,route,"extended"),{reasoning_effort:"medium"});
  }
});

test("skips disabled, excluded, explicit, worker, out-of-mode and preclassified calls",async () => {
  const raw=rawProfile();
  raw.aliases={exact:{LegacyPicker:"picker"},prefixes:[{from:"previous-p",to:"p"}]};
  const profile=normalizeProfile(raw);
  let calls=0;
  const complete=async () => { calls++; };
  for (const extra of [{disabledModels:["picker"]},{failedModels:["picker"]},{model:"ordinary"},
    {disabledModels:["legacypicker"]},{failedModels:["previous-picker"]},
    {isSubAgent:true},{mode:"view"},{prompt:"  "}]) {
    assert.equal(await classifyRequest(profile,{...features,...extra},{complete}),undefined);
  }
  const fixed={tier:"sketch",think:false};
  assert.equal(await classifyRequest(profile,{...features,classification:fixed},{complete}),fixed);
  profile.profiles[0].classifier.enabled=false;
  assert.equal(await classifyRequest(profile,features,{complete}),undefined);
  assert.equal(calls,0);
});

test("propagates caller cancellation and falls back on a utility-model timeout", async () => {
  const profile=normalizeProfile(rawProfile());
  profile.profiles[0].classifier.timeoutMs=5;
  const delayed=async ({signal}) => new Promise((resolve,reject) => {
    const timer=setTimeout(() => resolve({text:"late"}),100);
    signal.addEventListener("abort",() => {clearTimeout(timer);reject(signal.reason);},{once:true});
  });
  assert.equal(await classifyRequest(profile,features,{complete:delayed}),undefined);
  const caller=new AbortController();
  const request=classifyRequest(profile,features,{signal:caller.signal,complete:delayed});
  caller.abort(new Error("user canceled"));
  await assert.rejects(request,/user canceled/);
});

test("preserves zero rates and missing prices, and rejects broken profile metadata",() => {
  const profile=normalizeProfile(rawProfile());
  assert.equal(profile.models[0].pricing.inputPerMillion,0);
  assert.equal(profile.models[2].pricing,undefined);
  for (const apply of [
    raw => { raw.models[0].pricing.outputPerMillion=-1; },
    raw => { delete raw.models[0].pricing.outputPerMillion; },
    raw => { raw.models[0].pricing.cacheReadPerMillion="unknown"; },
    raw => { raw.models[1].reasoning.off={unknown:true}; },
    raw => { raw.profiles[0].classifier.model="missing"; },
    raw => { raw.profiles[0].classifier.categories={bogus:"Unknown category"}; },
  ]) {
    const raw=rawProfile(); apply(raw);
    assert.throws(() => normalizeProfile(raw),/Invalid profile/);
  }
});
