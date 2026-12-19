const test = require("node:test");
const assert = require("node:assert/strict");
const {webAddress, viewportBounds} = require("../browser.cjs");

test("the address bar defaults to HTTPS and accepts explicit HTTP and HTTPS sites", () => {
  for (const [typed, expected] of [
    [" example.org/articles#a ", "https://example.org/articles#a"],
    ["localhost:3000/docs", "https://localhost:3000/docs"],
    ["[::1]:4500", "https://[::1]:4500/"],
    ["http://localhost:3000", "http://localhost:3000/"],
    ["HTTPS://Example.org/search?q=two+words", "https://example.org/search?q=two+words"],
  ]) assert.equal(webAddress(typed, true), expected);
  assert.equal(webAddress("example.org"), undefined);
  assert.equal(webAddress("https://example.org/somewhere"), "https://example.org/somewhere");
});

test("only web page addresses without credentials can enter browser navigation", () => {
  for (const input of ["file:///tmp/sample", "about:blank", "data:text/plain,sample", "C:\\sample",
    "https://user:pass@example.org", "user@example.org", "//example.org", "https://",
    "http://example.org\n/file", "https://example.org/" + "a".repeat(8192), {}, null]) {
    assert.equal(webAddress(input, true), undefined);
    assert.equal(webAddress(input), undefined);
  }
});

test("browser bounds account for chrome zoom and clip to the window", () => {
  const window = {getContentSize: () => [800, 600], webContents: {getZoomFactor: () => 1.25}};
  assert.deepEqual(viewportBounds({x:20, y:80, width:200, height:300}, window),
    {x:25, y:100, width:250, height:375});
  assert.deepEqual(viewportBounds({x:-10, y:400, width:210, height:150}, window),
    {x:0, y:500, width:250, height:100});
  for (const rect of [null, {x:0, y:0, width:NaN, height:20},
    {x:800, y:0, width:50, height:20}, {x:0, y:0, width:50, height:0}]) {
    assert.equal(viewportBounds(rect, window), undefined);
  }
});
