import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProfile, normalizeProfile, listModels, modelCatalog } from "../packages/engine/profile.js";
import { selectRoute, withRouterPriorities } from "../packages/engine/router.js";

function example() {
  return {
    version:1,
    connection:{baseURL:"https://service.example.invalid/prefix",headers:{"X-Example":"fixture"}},
    models:[{id:"sample-text",contextWindow:1000,maxOutputTokens:100},
      {id:"sample-image",contextWindow:1600,maxInputTokens:1400,images:true}],
    defaultProfile:"standard",
    profiles:[{id:"standard",modelId:"automatic",pool:["sample-text","sample-image"],sticky:true,
      categoryFallbacks:{expansive:{"*":["illustration"]}}, classifiedEffort:{true:"deliberate",false:"brief"},
      rules:[
        {name:"long", category:"expansive",match:{minTokens:1200},prefer:["sample-image"]},
        {name:"illustrate",category:"illustration",match:{mode:"sketch",pattern:"draw"},prefer:["sample-image"]},
        {name:"general",prefer:["sample-text"]},
      ]}],
    aliases:{exact:{previous:"automatic"},prefixes:[{from:"legacy-",to:"sample-"}]},
  };
}

test("loads a file, resolves an environment override, and keeps a relative API path",async t => {
  const dir = await mkdtemp(join(tmpdir(),"routing-example-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const file = join(dir,"profile.json");
  await writeFile(file,"\uFEFF"+JSON.stringify(example()));
  const fromFile = await loadProfile(file);
  assert.deepEqual(listModels(fromFile),["sample-text","sample-image"]);
  assert.equal(fromFile.connection.baseURL,"https://service.example.invalid/prefix");
  assert.equal(fromFile.connection.chatPath,"chat/completions");
  assert.equal(fromFile.connection.authScheme,"Bearer");
  const previous = process.env.CODEFACTORY_PROFILE;
  try {
    process.env.CODEFACTORY_PROFILE=file;
    assert.deepEqual(await loadProfile(),fromFile);
  } finally {
    if(previous === undefined) delete process.env.CODEFACTORY_PROFILE;
    else process.env.CODEFACTORY_PROFILE = previous;
  }
  await writeFile(file,"malformed");
  await assert.rejects(loadProfile(file),/malformed JSON/);
});

test("rejects unknown policy inputs and ambiguous or unsafe connection configuration",() => {
  for (const invalid of ["http://service.example.invalid", "https://user@example.invalid", "file:///example"]) {
    const raw=example(); raw.connection.baseURL=invalid;
    assert.throws(() => normalizeProfile(raw),/Invalid profile/);
  }
  for (const mutate of [
    raw => {raw.connection.chatPath="//outside.invalid/api";},
    raw => {raw.connection.headers={X:"first\r\nsecond"};},
    raw => {raw.profiles[0].rules[0].match.pattern="[";},
    raw => {raw.profiles[0].rules[0].match.mispelled=true;},
    raw => {raw.models.push(raw.models[0]);},
    raw => {raw.models[0].priceTier="maybe";},
    raw => {raw.profiles[0].modelId="sample-text";},
    raw => {raw.profiles[0].pool=["unlisted"];},
    raw => {raw.profiles[0].automaticInputLimits={"unknown":100};},
    raw => {raw.profiles[0].automaticInputLimits={"sample-text":-1};},
    raw => {raw.defaultProfile="unlisted";},
  ]) {
    const raw=example(); mutate(raw);
    assert.throws(() => normalizeProfile(raw),/Invalid profile/);
  }
});

test("builds picker metadata for priced, unpriced and legacy models from the external profile", () => {
  const raw = example();
  const zeroRates = {currency:"USD", inputPerMillion:0, outputPerMillion:0};
  Object.assign(raw.models[0], {
    displayName:"Writer", description:"Drafts and edits text.", pricing:{...zeroRates,internal:"private"}, internal:"private"
  });
  Object.assign(raw.models[1], {capabilities:["tools", "reasoning"]});
  raw.models.push({id:"cache-fee", pricing:{...zeroRates, cacheReadPerMillion:1}},
    {id:"included", priceTier:"free"}, {id:"metered", priceTier:"paid"});
  const catalog = modelCatalog(normalizeProfile(raw));
  assert.deepEqual(catalog[0], {id:"sample-text", displayName:"Writer", description:"Drafts and edits text.", priceTier:"free",pricing:zeroRates,maxOutputTokens:100,contextWindow:1000,inputCapacity:900});
  assert.deepEqual(catalog[1], {id:"sample-image", displayName:"sample-image", priceTier:"unknown",
    description:"Text and image input · tool use · reasoning · 1,600-token context",
    capabilitiesText:"Text and image input · tool use · reasoning",capabilities:["tools","reasoning","images"],contextWindow:1600,inputCapacity:1400});
  assert.deepEqual(catalog.slice(2).map(model => model.priceTier), ["paid", "free", "paid"]);
  assert.equal(catalog[2].description, "Text input");
  assert.ok(!Object.hasOwn(catalog[2],"maxOutputTokens"));
  assert.deepEqual(catalog[2].pricing,zeroRates);
});

test("uses rule order and configured classification fallbacks, with explicit model or profile overrides",() => {
  const profile=normalizeProfile(example());
  assert.equal(selectRoute(profile,{mode:"sketch",prompt:"Please DRAW."}).model,"sample-image");
  assert.equal(selectRoute(profile,{mode:"other",prompt:"draw"}).route,"general");
  const route=selectRoute(profile,{classification:{tier:"expansive",think:true},mode:"other"});
  assert.deepEqual(route.candidates,["sample-image","sample-text"]);
  assert.equal(route.route,"illustrate"); assert.equal(route.effort,"deliberate");
  assert.deepEqual(selectRoute(profile,{model:"legacy-image"}).candidates,["sample-image"]);
  assert.equal(selectRoute(profile,{model:"previous",stickyModelId:"sample-image"}).model,"sample-image");
  assert.throws(() => selectRoute(profile,{profile:"missing"}),/Unknown routing profile/);
  assert.throws(() => selectRoute(profile,{model:"missing"}),/Unknown model/);
});

test("filters failed, disabled, oversized and image-ineligible models before attempting",() => {
  const raw=example();
  const profile=normalizeProfile(raw);
  assert.deepEqual(selectRoute(profile,{estimatedTokens:901}).excluded.context,["sample-text"]);
  assert.deepEqual(selectRoute(profile,{failedModels:["sample-text"]}).candidates,["sample-image"]);
  assert.deepEqual(selectRoute(profile,{disabledModels:["sample-image"]}).candidates,["sample-text"]);
  assert.deepEqual(selectRoute(profile,{hasImages:true}).excluded.images,["sample-text"]);
  assert.equal(selectRoute(profile,{estimatedTokens:2000,diagnostic:true}).model,null);
  assert.throws(() => selectRoute(profile,{model:"sample-text",hasImages:true}),/No eligible/);
  raw.profiles[0].allowContextOverflow=true;
  const overflow=normalizeProfile(raw);
  const decision=selectRoute(overflow,{estimatedTokens:2000,disabledModels:["sample-image"]});
  assert.deepEqual(decision.candidates,["sample-text"]);
  assert.deepEqual(decision.excluded.context,["sample-text"]);
  assert.throws(() => selectRoute(overflow,{estimatedTokens:2000,hasImages:true,failedModels:["sample-image"]}),/No eligible/);
  assert.throws(() => selectRoute(overflow,{estimatedTokens:-1}),/Invalid input token/);
});

test("enforces an inclusive automatic input limit across priority, sticky and overflow fallbacks", () => {
  const raw = example();
  raw.profiles[0].automaticInputLimits = {"sample-text":100};
  raw.profiles[0].contextMultiplier = 1.15;
  raw.profiles[0].allowContextOverflow = true;
  const config = withRouterPriorities(normalizeProfile(raw),{standard:["sample-text"]});
  const request = {model:"automatic", stickyModelId:"sample-text"};
  assert.equal(selectRoute(config,{...request,estimatedTokens:100}).model,"sample-text");
  const larger = selectRoute(config,{...request,estimatedTokens:101});
  assert.deepEqual(larger.candidates,["sample-image"]);
  assert.deepEqual(larger.excluded.automaticInputLimit,["sample-text"]);
  assert.throws(() => selectRoute(config,{...request,estimatedTokens:101,failedModels:["sample-image"]}),/No eligible/);
  assert.deepEqual(selectRoute(config,{model:"sample-text",estimatedTokens:101}).candidates,["sample-text"]);
});

test("short model aliases ignore case when they have an unambiguous target", () => {
  const raw = example();
  raw.aliases.exact = {Writer:"sample-text","SAMPLE-TEXT":"sample-image",Mix:"sample-image",MIX:"sample-text"};
  const profile = normalizeProfile(raw);
  assert.deepEqual(selectRoute(profile,{model:"writer"}).candidates,["sample-text"]);
  assert.deepEqual(selectRoute(profile,{model:"sample-text"}).candidates,["sample-text"]);
  assert.deepEqual(selectRoute(profile,{model:"Mix"}).candidates,["sample-image"]);
  assert.throws(() => selectRoute(profile,{model:"mix"}),/Ambiguous model alias/);
});
