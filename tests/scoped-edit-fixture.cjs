const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

const prompt = "Review the catalog entry and correct its display label.";
const accepted = "The catalog label was corrected.";
const declined = "The original catalog label was kept.";
const userNote = "Use the fixture glossary.";
const rootNote = "Keep the catalog order stable.";
const nestedNote = "Use the display label from the catalog.";
const unrelated = "Use the unrelated fixture convention.";
const target = "catalog/labels.txt";
const reference = "widget=the blue";
const lineCount = 8192;
const before = "\uFEFFheader\r\nwidget=teh blue\r\n"+("z".repeat(72)+"\n").repeat(lineCount-2)+reference;
const after = before.replace("teh blue","the blue");

async function seed(root, userFile) {
  for (const dir of ["catalog","unrelated"]) await fs.mkdir(path.join(root,dir),{recursive:true});
  await Promise.all([
    fs.writeFile(userFile,userNote), fs.writeFile(path.join(root,"AGENTS.md"),rootNote),
    fs.writeFile(path.join(root,"catalog/AGENTS.md"),nestedNote),
    fs.writeFile(path.join(root,"unrelated/AGENTS.md"),unrelated),
    fs.writeFile(path.join(root,target),before),
  ]);
}
function reply(body) {
  const start = body.messages.findLastIndex(m=>m.role==="user");
  if (body.messages[start]?.content!==prompt) return;
  const rules = body.messages.filter(m=>m.role==="system").map(m=>m.content).join("\n");
  assert.ok(rules.includes(userNote) && rules.includes(rootNote));
  assert.ok(!rules.includes(unrelated));
  const last = body.messages.at(-1);
  const call = (id,name,args) => ({role:"assistant",content:null,tool_calls:[{id,
    type:"function",function:{name,arguments:JSON.stringify(args)}}]});
  let message;
  if (last.role==="user") {
    message = call("catalog-reference","read_file",{path:target,startLine:lineCount+1,endLine:lineCount+1});
  } else {
    assert.equal(last.role,"tool");
    assert.ok(rules.includes(nestedNote));
    if (last.tool_call_id==="catalog-reference") {
      assert.equal(last.content.trim(),reference);
      message=call("catalog-label","read_file",{path:target,startLine:2,endLine:2});
    } else if (last.tool_call_id==="catalog-label") {
      assert.equal(last.content.trim(),"widget=teh blue");
      message=call("catalog-edit","replace_text",{path:target,oldText:"teh blue",newText:"the blue"});
    } else {
      assert.equal(last.tool_call_id,"catalog-edit");
      if (last.content.includes("did not approve")) message={role:"assistant",content:declined};
      else {
        assert.match(last.content,/Replaced text.*line 2/i);
        message={role:"assistant",content:accepted};
      }
    }
  }
  return {choices:[{message,finish_reason:message.tool_calls?"tool_calls":"stop"}],usage:{prompt_tokens:11,completion_tokens:3}};
}

async function verifyFile(root,expected) {
  const contents = await fs.readFile(path.join(root,target));
  assert.ok(contents.equals(Buffer.from(expected,"utf8")),"Unexpected bytes in the catalog after review");
}
module.exports={prompt,accepted,declined,userNote,nestedNote,target,before,after,seed,reply,verifyFile};
