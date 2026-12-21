const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const {locateComment,revisionReviews} = require("../review-revisions.cjs");
const engine = import("../../../packages/engine/review-diff.js");

test("comment positions distinguish shifted, edited, removed and unmatchable lines", async () => {
  const {replacementDiff} = await engine;
  const compare = (oldText,newText,start,count) => locateComment({start,count},replacementDiff(oldText,newText));
  assert.deepEqual(compare("b\nc\n","a\nb\nc\n",1,1),{status:"Unchanged",line:3,last:3,changeIndex:undefined});
  assert.deepEqual(compare("a\nb\nc\n","a\nB\nC\nc\n",1,1),{status:"Edited",line:2,last:3,changeIndex:0});
  assert.deepEqual(compare("a\nb\nc\n","a\nc\n",1,1),{status:"Removed",changeIndex:0});
  assert.deepEqual(compare("a\nb\nc\n","x\ny\nz\n",1,1),{status:"Location uncertain",changeIndex:0});
  assert.deepEqual(compare("a\nc\n","a\nb\nc\n",1,0),{status:"Added at previous deletion",line:2,changeIndex:0});
  assert.deepEqual(compare("a\nc\n","a\nc\n",1,0),{status:"Deletion retained",line:2});
  assert.deepEqual(locateComment({start:0,count:1},{notice:"Too many lines"}),{status:"Location unavailable"});
});

test("a fresh review reads the last rejected proposal for only the same file and running conversation",async () => {
  const {replacementDiff} = await engine;
  const review = revisionReviews(replacementDiff);
  const run = new AbortController().signal, other = new AbortController().signal;
  const workspace = path.resolve("ledger");
  const file = (name,content) => ({workspace,path:name,content,exists:true,comparison:replacementDiff("initial\n",content)});
  const reject = () => ({revision:"General feedback",changeNotes:"Forwarded to the model",comments:[{index:0,text:"Use the account default."}]});
  assert.deepEqual(await review(file("src/main.js","first\n"),run,reject),
    {revision:"General feedback",changeNotes:"Forwarded to the model"});
  const noPrevious = previous => {assert.equal(previous,undefined);return false;};
  await review(file("src/test.js","test\n"),run,noPrevious);
  await review(file("src/main.js","other chat\n"),other,noPrevious);
  await review({...file("src/main.js","other folder\n"),workspace:path.resolve("other")},run,noPrevious);
  await review(file("src/./main.js","updated\n"),run,prior => {
    assert.equal(prior.content,"first\n");
    assert.equal(prior.general,"General feedback");
    assert.equal(prior.comments[0].status,"Edited");
    assert.equal(prior.comments[0].text,"Use the account default.");
    assert.equal(prior.comments[0].excerpt,"- initial\n+ first");
    return {revision:"Check again"};
  });
  await review(file("src/main.js","updated again\n"),run,prior => {
    assert.equal(prior.content,"updated\n");
    assert.equal(prior.general,"Check again");
    assert.deepEqual(prior.comments,[]);
    return true;
  });
  await review(file("src/main.js","another edit\n"),run,noPrevious);
});
