import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {setup} from "./package-fixture.js";

const digest = value => createHash("sha256").update(value).digest("hex");

test("packaged artifact runs emit a terminal result for invalid command-line arguments", async t => {
  const {run,requests}=await setup(t);
  for (const flags of [
    ["--artifacts-dir","reports","--unknown-option"],
    ["--unknown-option","--artifacts-dir=reports"],
    ["--artifacts-dir"],
    ["--model","--artifacts-dir=reports"],
    ["--artifacts-dir","reports","--clear-customizations","--skill","foo"],
    ["--agent=","--artifacts-dir=reports"],
    ["--all","--artifacts-dir","reports"],
  ]) {
    const result=await run(["run",...flags]);
    assert.equal(result.code,1);
    assert.ok(result.out.trim(),`Expected a terminal result for ${flags.join(" ")}`);
    const terminal=JSON.parse(result.out);
    assert.equal(terminal.type,"result");
    assert.equal(terminal.status,"failed");
    assert.equal(terminal.exitCode,result.code);
    assert.ok(terminal.error);
    assert.ok(result.err.includes(terminal.error));
  }
  for (const args of [
    ["run","--all"],
    ["chat","--artifacts-dir","reports"],
  ]) {
    const result=await run(args);
    assert.equal(result.code,1);
    assert.equal(result.out,"");
    assert.match(result.err,/Use --/);
  }
  assert.equal(requests.length,0);
});

test("packaged run reports new and changed files once, with exact paths, sizes and digests", async t => {
  const {workspace,run,stream} = await setup(t);
  const root = await workspace("selected checkout"), outside = await workspace("other checkout");
  const reports = path.join(root,"reports");
  await fs.mkdir(reports);
  await fs.writeFile(path.join(reports,"retained.txt"),"untouched");
  await fs.writeFile(path.join(reports,"changed.txt"),"old");
  await fs.writeFile(path.join(reports,"deleted.txt"),"removed");
  await fs.symlink(outside,path.join(reports,"linked"),process.platform === "win32" ? "junction" : "dir");
  stream.reply = async body => {
    if (body.messages.at(-1).role === "tool") return;
    await fs.writeFile(path.join(outside,"omit.txt"),"outside");
    await fs.unlink(path.join(reports,"deleted.txt"));
    return {choices:[{finish_reason:"tool_calls",message:{role:"assistant",tool_calls:
      [["changed.txt","new"],["fresh file.txt","report\n"]].map(([file,content],i)=>({
        id:"file-"+i,type:"function",function:{name:"write_file",arguments:JSON.stringify({path:"reports/"+file,content})}
      }))}}]};
  };
  const args = ["run","--workspace",root,"--artifacts-dir","reports"];
  const result = await run([...args,"--prompt","Generate reports","--stream","--approve-edits"]);
  assert.equal(result.code,0,result.err);
  const rows = result.out.trimEnd().split("\n").map(line=>JSON.parse(line));
  assert.deepEqual(rows.filter(row=>row.type==="result"),[rows.at(-1)]);
  assert.deepEqual(rows.at(-1).artifacts,[
    {path:"reports/changed.txt",size:3,sha256:digest("new")},
    {path:"reports/fresh file.txt",size:7,sha256:digest("report\n")}
  ]);
  stream.reply = undefined;
  const repeat = await run([...args,"--prompt","Describe the reports"]);
  assert.equal(repeat.code,0,repeat.err);
  assert.deepEqual(JSON.parse(repeat.out).artifacts,[]);
});

test("a failed run reports partial artifacts and a linked artifact root cannot reach the provider", async t => {
  const {workspace,run,stream,requests} = await setup(t);
  const root = await workspace("failed run"), outside = await workspace("external");
  const reports = path.join(root,"new directory");
  stream.reply = async () => {
    await fs.mkdir(reports,{recursive:true});
    await fs.writeFile(path.join(reports,"partial"),"data");
  };
  const args = ["run","--workspace",root,"--stream","--prompt","provider failure","--artifacts-dir"];
  const failed = await run([...args,"new directory"]);
  assert.equal(failed.code,1,failed.err);
  const terminal = failed.out.trimEnd().split("\n").map(line=>JSON.parse(line)).filter(row=>row.type==="result");
  assert.equal(terminal.length,1);
  assert.equal(terminal[0].status,"failed");
  assert.deepEqual(terminal[0].artifacts,[{path:"new directory/partial",size:4,sha256:digest("data")}]);
  await fs.symlink(outside,path.join(root,"external-link"),process.platform === "win32" ? "junction" : "dir");
  const before = requests.length;
  for (const dir of ["external-link/reports","../external",".git"]) {
    const invalid = await run([...args,dir]);
    assert.equal(invalid.code,1);
    assert.equal(JSON.parse(invalid.out).status,"failed");
  }
  assert.equal(requests.length,before);
});
