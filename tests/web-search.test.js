import assert from "node:assert/strict";
import test from "node:test";
import {searchWeb, webSearchProposal, webSearchTool} from "../packages/engine/web-search.js";

const proposal = webSearchProposal({query:"trees & leaves"}, "private-workspace");
const hit = (href, title, snippet = "", extra = "") => `<div class="web-result result ${extra}"><h2>
  <a rel="nofollow" class="result__a" href="${href}">${title}</a></h2>
  <a class="result__snippet">${snippet}</a></div>`;
const lookup = html => searchWeb(proposal,{fetchImpl:async () => new Response(html)});

test("web search reviews the exact bounded outbound query", async () => {
  assert.equal(webSearchTool.function.name,"web_search");
  assert.deepEqual(proposal,{query:"trees & leaves",workspace:"private-workspace",provider:"DuckDuckGo"});
  for (const bad of [null, [], {query:" "}, {query:"secret\u202edirection"}, {query:"one\ntwo"},
    {query:"abc",url:"https://other.invalid"}, {query:"q".repeat(513)}]) {
    assert.throws(() => webSearchProposal(bad,"workspace"), /Provide a web search query/);
  }
  const result = await searchWeb(proposal,{fetchImpl:async (url,options) => {
    assert.equal(url.origin + url.pathname,"https://html.duckduckgo.com/html/");
    assert.deepEqual([...url.searchParams],[["q","trees & leaves"]]);
    assert.equal(options.credentials,"omit");
    assert.equal(options.redirect,"error");
    assert.equal(options.method,"GET");
    assert.ok(!JSON.stringify(options.headers).includes("private-workspace"));
    return new Response('<div class="no-results">No results</div>');
  }});
  assert.deepEqual(JSON.parse(result),{results:[]});
});

test("organic titles, links and snippets are decoded, deduplicated and bounded", async () => {
  const html = [hit("https://example.test/paid","ad","","result--ad"),
    hit("//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.test%2Fleaf%3Fa%3D1%26b%3D2&amp;rut=tracker",
      "Tree &amp; <b>leaf</b>", "Leaf &#x2014; canopy &#38; <b>seed</b>."),
    hit("https://example.test/leaf?a=1&amp;b=2","duplicate"),
    hit("javascript:alert(1)","bad URL"),hit("https://user:pw@example.test/a","userinfo"),
    hit("//duckduckgo.com/y.js?ad=1","another ad link"),hit("https://example.test/second","Second"),
    ...Array.from({length:10},(_,i) => hit("https://example.test/" + i,"t".repeat(500),"s".repeat(1000)))].join("");
  const {results} = JSON.parse(await lookup(html));
  assert.equal(results.length,8);
  assert.deepEqual(results.slice(0,2),[
    {title:"Tree & leaf",url:"https://example.test/leaf?a=1&b=2",snippet:"Leaf — canopy & seed."},
    {title:"Second",url:"https://example.test/second",snippet:""},
  ]);
  assert.equal(results.at(-1).title.length,300);
  assert.equal(results.at(-1).snippet.length,800);
});

test("provider failures, challenges, changed markup, and empty results stay distinct",async () => {
  await assert.rejects(lookup('<form id="challenge-form"><p>Try again</p></form>'),/browser challenge/);
  await assert.rejects(lookup("<html>sign in</html>"),/recognizable search results/);
  assert.deepEqual(JSON.parse(await lookup('<div class="no-results"/>')),{results:[]});
  await assert.rejects(searchWeb(proposal,{fetchImpl:async () => new Response("private response",{status:429})}),
    error=>/HTTP 429/.test(error.message) && !error.message.includes("private response"));
  await assert.rejects(lookup("x".repeat(1024*1024+1)),/exceeded/);
  await assert.rejects(searchWeb(proposal,{fetchImpl:async () => { throw Error("untrusted network detail"); }}),/Check your connection/);
});

test("aborting before fetch, during fetch, and timing out terminate a query", async () => {
  await assert.rejects(searchWeb(proposal,{signal:AbortSignal.abort(Error("Stopped")),fetchImpl:()=>assert.fail()}),/Stopped/);
  const controller = new AbortController();
  const pending = searchWeb(proposal,{signal:controller.signal,fetchImpl:(_url,{signal}) => new Promise((_resolve,reject) => {
    signal.addEventListener("abort",()=>reject(signal.reason),{once:true});
  })});
  controller.abort(Error("User cancelled"));
  await assert.rejects(pending,/User cancelled/);
  await assert.rejects(searchWeb(proposal,{timeoutMs:5,fetchImpl:(_url,{signal}) => new Promise((resolve,reject) => {
    const timer=setTimeout(()=>resolve(new Response("late")),1000);
    signal.addEventListener("abort",()=>{clearTimeout(timer);reject(signal.reason);},{once:true});
  })}),/timed out/);
});
