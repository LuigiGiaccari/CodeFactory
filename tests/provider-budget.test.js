import test from "node:test";
import assert from "node:assert/strict";
import { accountBudgetReader } from "../packages/engine/provider-budget.js";

test("the configured Pliny gateway supplies the account balance separately from chat accounting",async t=>{
  const connection = {baseURL:"http://localhost:5000/v1",budgetProvider:"pliny",headers:{"X-Provider":"fixture"}};
  let requests=0;
  const perMonth = {limit:200,used:12.34};
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    requests++;
    assert.equal(url.href,"http://localhost:5000/api/svc/v1/llm-gateway/budgets/my-usage");
    assert.equal(options.method,"GET");
    assert.equal(options.redirect,"error");
    assert.equal(options.headers.get("X-Provider"),"fixture");
    return Response.json({matched:[{entities:[{entity:"private-account",periods:{
      tokens_per_day:{limit:100,used:100},cost_per_month:perMonth,cost_per_year:{limit:5000,used:100}}}]}]});
  });
  const read=accountBudgetReader(connection);
  const [snapshot,concurrent]=await Promise.all([read(),read()]);
  assert.deepEqual(concurrent,snapshot);
  assert.equal(snapshot.remaining,187.66);
  assert.equal(snapshot.period,"month");
  assert.doesNotMatch(JSON.stringify(snapshot),/private-account/);
  assert.equal((await read()).remaining,187.66);
  assert.equal(requests,1);
  perMonth.used=210;
  perMonth.is_blocked=true;
  const updated=await read({force:true});
  assert.equal(updated.remaining,0);
  assert.equal(updated.blocked,true);
  assert.equal(requests,2);
});

test("unrelated profiles make no budget request and missing budgets remain distinct from service errors",async t=>{
  const connection={baseURL:"http://localhost:9876/api"};
  assert.equal(accountBudgetReader(connection),undefined);
  assert.equal(accountBudgetReader({...connection,budgetProvider:"none",apiKeyEnv:"PLINY_API_KEY"}),undefined);
  assert.equal(typeof accountBudgetReader({...connection,apiKeyEnv:"PLINY_API_KEY"}),"function");
  const read=accountBudgetReader({...connection,budgetProvider:"pliny"});
  const fetch=t.mock.method(globalThis,"fetch",async()=>Response.json({matched:[]}));
  assert.equal((await read()).state,"none");
  fetch.mock.mockImplementation(async()=>new Response("private response",{status:403}));
  const error=await read({force:true});
  assert.equal(error.state,"unavailable");
  assert.match(error.message,/403/);
  assert.doesNotMatch(JSON.stringify(error),/private response/);
});
