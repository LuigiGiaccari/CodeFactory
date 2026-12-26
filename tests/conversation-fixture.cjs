// Synthetic scripted responses shared across the installed client tests.
const prompts = {
  ask: "Try to change the workflow fixture.",
  plan: "Plan the workflow fixture change.",
  remember: "Which fixture notes are available?",
  openChats: "How many conversations are now open into CodeFactory? Can you list the tile of each one of them?",
  decision: "We chose SQLite for the offline cache.",
  preference: "I prefer grouping release notes by component.",
  continue: "Continue the imported fixture.",
  write: "Write the worktree fixture.",
};
const plan = "# Workflow plan\n\n1. Write workflow.txt.\n2. Verify its contents.\n";
const contents = "Workflow verified.\n";
const userNote = "Use metric units.";
const workspaceNote = "Prefer blue widgets.";
const importFile = () => ({messages: [
  {role:"user", content:"Choose a fixture color."},
  {role:"assistant", content:"Previously chose amber."},
]});

function profile(port) {
  return {version:1,connection:{baseURL:"http://127.0.0.1:"+port+"/v1",stream:false},
    defaultProfile:"standard",profiles:[{id:"standard",pool:["sample"],rules:[]}],
    models:[{id:"sample",pricing:{currency:"USD",inputPerMillion:1,outputPerMillion:2}}],
    compaction:{strategy:"basic",inputTokens:2048,threshold:0.9}};
}

function reply(body) {
  const last = body.messages.at(-1);
  const prompt = body.messages.findLast(m=>m.role==="user")?.content || "";
  const tool = (name, args) => ({role:"assistant",content:null,tool_calls:[{id:"workflow-"+body.messages.length,
    type:"function",function:{name,arguments:JSON.stringify(args)}}]});
  let answer;
  if (prompt === prompts.ask || prompt === prompts.plan || prompt === prompts.write || prompt.startsWith("Execute the following reviewed plan.")) {
    if (last.role === "tool") answer = last.content;
    else if (prompt === prompts.plan) answer = tool("write_file",{path:"PLAN.md",content:plan});
    else answer = tool("write_file",{path:"workflow.txt",content:contents});
  } else if (prompt === prompts.openChats) {
    if (last.role === "tool") {
      const {scope,count,titles}=JSON.parse(last.content);
      answer=scope+" — "+count+" open "+(count===1 ? "chat" : "chats")+": "+titles.join(", ")+".";
    } else if (body.tools?.some(entry=>entry.function.name==="load_app_skill" && entry.function.parameters.properties.name.enum.includes("open-conversations")))
      answer=tool("load_app_skill",{name:"open-conversations"});
    else return null;
  } else if (prompt === prompts.decision || prompt === prompts.preference) {
    answer = "Understood.";
  } else if (prompt === prompts.remember) {
    const context = body.messages.filter(m=>m.role==="system").map(m=>m.content).join("\n");
    answer = [userNote,workspaceNote].filter(note=>context.includes(note)).join(" ") || "No fixture notes.";
  } else if (prompt === prompts.continue) {
    answer = body.messages.some(m=>m.role==="assistant" && m.content==="Previously chose amber.") ? "Amber confirmed." : "Missing imported history.";
  } else return null;
  const message = typeof answer === "string" ? {role:"assistant",content:answer} : answer;
  return {choices:[{message,finish_reason:message.tool_calls?"tool_calls":"stop"}],usage:{prompt_tokens:4,completion_tokens:2}};
}
module.exports = {prompts,plan,contents,userNote,workspaceNote,profile,reply,importFile};
