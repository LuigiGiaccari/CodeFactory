import { test } from "node:test";
import assert from "node:assert/strict";
import { accountCall, accumulateCosts, formatCostSummary, readProviderUsage, summarizeCosts } from "./accounting.js";

const pricing = {currency: "USD", inputPerMillion: 5, outputPerMillion: 12, cacheReadPerMillion: 1, cacheWritePerMillion: 8};
const call = (usage, options = {}) => accountCall({model: "test-model", usage, pricing, ...options});

test("normalizes inclusive and additive cache counters without counting cache tokens twice", () => {
  const expected = {inputTokens: 1100, outputTokens: 100, cachedInputTokens: 300, cacheWriteTokens: 200};
  const openai = readProviderUsage({prompt_tokens:1100, completion_tokens:100, prompt_tokens_details:{cached_tokens:300,cache_write_tokens:200}});
  const additive = readProviderUsage({input_tokens:600, output_tokens:100, cache_read_input_tokens:300,cache_creation_input_tokens:200});
  assert.deepEqual(openai, expected);
  assert.deepEqual(readProviderUsage({prompt_tokens:1100, completion_tokens:100,
    prompt_tokens_details:{cached_tokens:300,cache_creation_tokens:200}, cache_creation_input_tokens:200}), expected);
  assert.deepEqual(additive, expected);
  const entry = call(openai);
  assert.equal(entry.cost.source, "estimated");
  assert.ok(Math.abs(entry.cost.amount - .0061) < 1e-14);
  // The advertised single input rate covers cache classes when there are no overrides.
  const singleInput = call(openai, {pricing: {currency:"EUR",inputPerMillion:5,outputPerMillion:12}});
  assert.ok(Math.abs(singleInput.cost.amount - .0067) < 1e-14);
  assert.equal(singleInput.cost.currency, "EUR");
});

test("a reported zero charge is authoritative and billed currency needs a declared unit", () => {
  const actual = call(readProviderUsage({cost:{amount:"0.0",currency:"jpy"}, prompt_tokens:100,completion_tokens:10}));
  assert.deepEqual(actual.cost, {source:"measured",amount:0,currency:"JPY"});
  const bare = call(readProviderUsage({cost:12}), {pricing:undefined});
  assert.equal(bare.usage.actualCost, 12);
  assert.equal(bare.cost.source, "unknown");
  assert.deepEqual(call(readProviderUsage({cost:"0.012"}, "EUR")).cost, {source:"measured",amount:.012,currency:"EUR"});
  assert.deepEqual(readProviderUsage({cost_usd:.02,currency:"EUR"}), {actualCost:.02,currency:"USD"});
});

test("distinguishes free pricing, missing rates, missing usage and inconsistent cache counts", () => {
  const used = {inputTokens:100,outputTokens:20};
  const free = {currency:"USD",inputPerMillion:0,outputPerMillion:0};
  assert.deepEqual(call(used, {pricing:free}).cost, {source:"estimated",amount:0,currency:"USD"});
  for (const [usage, price] of [
    [undefined, free], [used, undefined], [used, {currency:"USD",outputPerMillion:0}],
    [{...used,cachedInputTokens:101}, pricing], [{inputTokens:100}, pricing],
    [used,{inputPerMillion:0,outputPerMillion:0}]
  ]) {
    assert.deepEqual(call(usage,{pricing:price}).cost, {source:"unknown",amount:null,currency:null});
  }
  assert.equal(call({inputTokens:0,outputTokens:20},{pricing:{currency:"USD",outputPerMillion:12}}).cost.source, "estimated");
  assert.equal(readProviderUsage({prompt_tokens:-1, total_tokens:Infinity, cost:"0 expense",meta:"discard"}), undefined);
});

test("summarizes classifier, tool turns, fallback and currencies with visible partial coverage", () => {
  const entries = [
    call({inputTokens:100, outputTokens:1, actualCost:0, currency:"USD"}, {kind:"classifier"}),
    call({inputTokens:100, outputTokens:10, cachedInputTokens:0}, {kind:"completion"}),
    call(undefined, {kind:"completion",status:"failed"}),
    call({totalTokens:6,actualCost:.03,currency:"EUR"}, {kind:"completion"})
  ];
  const frozen = JSON.stringify(entries);
  const summary = summarizeCosts(entries);
  assert.equal(summary.calls, 4);
  assert.equal(summary.unknownCalls, 1);
  assert.equal(summary.missingUsageCalls, 1);
  assert.equal(summary.incompleteTokenCalls, 2);
  assert.deepEqual(summary.cacheSample,{calls:1,input:100,hits:0});
  assert.equal(summary.measuredCalls, 2);
  assert.equal(summary.estimatedCalls, 1);
  assert.deepEqual(summary.tokens,{inputTokens:200,outputTokens:11,cachedInputTokens:0,cacheWriteTokens:null,totalTokens:217});
  assert.deepEqual(summary.tokenCoverage,{inputTokens:2,outputTokens:2,cachedInputTokens:1,cacheWriteTokens:0,totalTokens:3});
  assert.deepEqual(summary.currencies, [
    {currency:"EUR",measured:.03,estimated:0,total:.03,measuredCalls:1,estimatedCalls:0},
    {currency:"USD",measured:0,estimated:.00062,total:.00062,measuredCalls:1,estimatedCalls:1}
  ]);
  assert.equal(formatCostSummary(summary), "EUR 0.03 reported, USD 0 reported, USD 0.00062 estimated, cost unknown for 1 call");
  assert.equal(JSON.stringify(entries), frozen);
  assert.deepEqual(summarizeCosts().currencies, []);
});

test("per-model totals retain cache hits, coverage, currency and cost source across journal checkpoints", () => {
  const first = [
    call({inputTokens:100,outputTokens:20,cachedInputTokens:60,cacheWriteTokens:12}),
    call({inputTokens:10,outputTokens:2,cachedInputTokens:0,actualCost:0,currency:"EUR"},{model:"second"}),
  ];
  const tail = [
    call(undefined,{model:"second"}),
    {kind:"import-total",usage:{totalTokens:900},cost:{source:"measured",amount:.01,currency:"USD"}},
  ];
  const saved = accumulateCosts(first);
  const result = summarizeCosts(tail,saved);
  assert.deepEqual(result,summarizeCosts([...first,...tail]));
  assert.equal(result.calls,3);
  assert.equal(result.cacheHitCalls,1);
  assert.equal(result.tokenCoverage.cachedInputTokens,2);
  assert.equal(result.tokens.totalTokens,1032);
  assert.deepEqual(result.models.map(row=>row.model),["test-model","second",null]);
  const [firstModel,secondModel,unattributed] = result.models;
  assert.equal(firstModel.tokens.inputTokens,100);
  assert.equal(firstModel.tokens.cacheWriteTokens,12);
  assert.deepEqual(firstModel.tokenMix,{read:60,write:12,input:28,output:20,unclassified:0,incompleteCalls:0,inputReported:true});
  assert.equal(firstModel.cacheHitCalls,1);
  assert.equal(firstModel.currencies[0].estimatedCalls,1);
  assert.equal(secondModel.cacheHitCalls,0);
  assert.equal(secondModel.unknownCalls,1);
  assert.equal(secondModel.currencies[0].measured,0);
  assert.equal(secondModel.tokens.cacheWriteTokens,null);
  assert.equal(secondModel.tokenCoverage.totalTokens,1);
  assert.equal(unattributed.calls,0);
  assert.equal(unattributed.tokens.totalTokens,900);
  assert.deepEqual(result.tokenMix,{read:60,write:12,input:28,output:22,unclassified:910,incompleteCalls:1,inputReported:true});
});

test("the token mix separates missing and inconsistent cache counts on individual requests", () => {
  const result=summarizeCosts([
    call({inputTokens:40,outputTokens:20,cachedInputTokens:10}),
    call({inputTokens:40,outputTokens:20,cacheWriteTokens:10}),
    call({inputTokens:5,outputTokens:1,cachedInputTokens:30,cacheWriteTokens:10}),
    call({totalTokens:24,inputTokens:10,outputTokens:20}),
  ]);
  assert.deepEqual(result.tokenMix,{read:10,write:10,input:0,output:41,unclassified:89,incompleteCalls:0,inputReported:false});
  assert.equal(result.tokens.totalTokens,150);
});

test("imported measured and estimated totals retain their source without counting as calls", () => {
  const total=(source,amount,currency)=>({kind:"import-total",cost:{source,amount,currency}});
  const rows=[total("estimated",0,"EUR"), total("estimated",2.5,"USD"), total("measured",0,"USD")];
  const summary=summarizeCosts(rows.slice(2),accumulateCosts(rows.slice(0,2)));
  assert.deepEqual(summary,summarizeCosts(rows));
  assert.equal(formatCostSummary(summary),"EUR 0 estimated, USD 0 reported, USD 2.5 estimated");
  assert.equal(formatCostSummary(summary.models[0]),formatCostSummary(summary));
  assert.equal(summary.calls,0);
  assert.equal(summary.measuredCalls,0);
  assert.equal(summary.estimatedCalls,0);
});
