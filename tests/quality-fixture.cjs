const assert = require("node:assert/strict");
const {createHash,randomUUID} = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const title = "Catalog compatibility investigation";
const constraint = "Preserve the comet manifest format.";
const draft = "Finish the pending catalog check.";
const summary = "Keep the comet manifest format [m1]. Validate catalog.csv against the sample rows before declaring completion.";
const suggestion = "Validate catalog.csv against the sample rows while preserving the comet manifest format. Report any incompatible rows and the exact check used.";
const idea = "Which sample rows should we check against catalog.csv next?";
const progress = "Summarize the remaining catalog check.";
const pendingCheck = "Two sample rows still need validation.";
const followup = "Validate the two remaining sample rows in catalog.csv.";
const count = 1400;
const messages = () => Array.from({length:count},(_,index) => ({
  role:index%2 ? "assistant" : "user",
  content:index===0 ? constraint : index===1 ? "Decision: validate catalog.csv against the sample rows." :
    index===count-1 ? "Pending: validate catalog.csv against the sample rows." :
    "Catalog observation "+index+" recorded for comparison.",
}));
function reply(body) {
  const first = body.messages[0], last = body.messages.at(-1);
  let text;
  if (first.role==="system" && first.content.startsWith("Summarize earlier")) {
    text = "Continue with the recorded task.";
    if (last.content.includes(constraint)) {
      assert.match(last.content,/\[m1\]/);
      assert.ok(last.content.length<16000,"The summarizer received the full transcript");
      text = summary;
    }
  } else if (first.role==="system" && first.content.startsWith("Rewrite the draft")) {
    const data = JSON.parse(last.content);
    if (data.draft!==draft) return null;
    assert.match(data.summary,/comet manifest/);
    assert.ok(data.history.some(entry=>entry.text.includes("validate catalog.csv")));
    assert.ok(!body.tools?.length);
    text = suggestion;
  } else if (first.role==="system" && first.content.startsWith("Propose one concise prompt")) {
    const data = JSON.parse(last.content);
    assert.equal(data.draft,"");
    assert.ok(data.history.some(entry=>entry.text.includes("validate catalog.csv")));
    assert.ok(!body.tools?.length);
    text = idea;
  } else if (last.role==="user" && last.content===progress) {
    text=pendingCheck;
  } else if (first.role==="system" && first.content.startsWith("Suggest a single short next message")) {
    const data=JSON.parse(last.content);
    if (!data.history.some(row=>row.text===pendingCheck)) return null;
    assert.ok(data.history.some(row=>row.text===progress));
    assert.equal(data.draft,"");
    assert.ok(!body.tools?.length);
    text=[
      'One possible next message is "Rebuild the entire catalog."',
      'The conversation asks about the two outstanding rows. Use the narrower suggestion.',
      "Final answer: "+JSON.stringify({suggestion:followup}),
    ].join("\n");
  } else return null;
  return {choices:[{message:{role:"assistant",content:text},finish_reason:"stop"}],usage:{prompt_tokens:190,completion_tokens:28}};
}

async function seed(home,workspace) {
  const root = await fs.realpath(workspace);
  const key = createHash("sha256").update(process.platform==="win32"?root.toLowerCase():root).digest("hex");
  const id = randomUUID(), dir = path.join(home,"sessions",key), file = path.join(dir,id+".json");
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(file,JSON.stringify({sessionId:id,title,messages:messages(),ledger:[],mode:"act",outcome:"complete",
    updatedAt:new Date().toISOString()}),{flag:"wx",mode:0o600});
  return {id,file};
}
module.exports = {title,constraint,draft,summary,suggestion,idea,progress,followup,count,messages,reply,seed};
