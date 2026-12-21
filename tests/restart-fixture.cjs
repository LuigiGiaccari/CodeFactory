const { afterFileChange } = require("./changed-file-fixture.cjs");
const first="Remember the first release decision.";
const prompt="Update the restart fixture.";
const firstReply="The first decision is recorded.";
const path="restart-target.txt";
const before="Initial workflow.\r\n";
const after="Revised workflow.\n";
const editedReply="Wrote "+path;
// The original conversation still remembers its edit after a fork restores the file.
const afterRestore = text => afterFileChange(text,path);
function reply(body) {
  const last=body.messages.at(-1), request=body.messages.findLast(m=>m.role==="user")?.content;
  if (request!==first && request!==afterRestore(first) && request!==prompt) return null;
  let message={role:"assistant",content:firstReply};
  if (request===prompt) {
    if (last.role==="tool") message.content=last.content;
    else message={role:"assistant",content:null,tool_calls:[{id:"fixture-restart-edit",type:"function",
      function:{name:"write_file",arguments:JSON.stringify({path,content:after})}}]};
  }
  return {choices:[{message,finish_reason:message.tool_calls?"tool_calls":"stop"}],usage:{prompt_tokens:4,completion_tokens:2}};
}
module.exports={first,prompt,firstReply,editedReply,path,before,after,afterRestore,reply};
