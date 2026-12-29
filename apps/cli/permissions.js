const categories = ["read", "edit", "commands", "mcp", "web", "conversations"];
const labels = {read:"Read", edit:"Edit", commands:"Commands", mcp:"MCP", web:"Web search", conversations:"Read other conversations"};

function parseSelection(values) {
  const [selection] = values;
  const enabled = selection === "all" ? categories : selection === "none" ? [] : selection.split(",");
  if (values.length !== 1 || enabled.some(key => !categories.includes(key)) || new Set(enabled).size !== enabled.length) {
    throw new Error("Choose all, none, or a comma-separated list of read, edit, commands, mcp, web and conversations with --auto-approve.");
  }
  return Object.fromEntries(categories.map(key => [key, enabled.includes(key)]));
}

export async function permissionCommand(engine, values) {
  if (Object.keys(values).some(key => !["workspace", "config", "session", "auto-approve", "json"].includes(key))) {
    throw new Error("Use permissions with --workspace, --config, --session, --auto-approve or --json.");
  }
  if (values.session !== undefined && !values.session.trim()) throw new Error("Choose a conversation ID with --session.");
  const context = {workspace:values.workspace, sessionId:values.session};
  const state = values["auto-approve"] === undefined
    ? await engine.actPermissions(context)
    : await engine.setActPermissions({...context, scope:values.session ? "conversation" : "defaults", permissions:parseSelection(values["auto-approve"])});
  const permissions = values.session ? state.current : state.defaults;
  if (values.json) return JSON.stringify(permissions);
  const heading = values.session ? "Act permissions for this conversation" : "Default Act permissions for new conversations";
  return [heading, ...categories.map(key => labels[key] + "  " + (permissions[key] ? "Auto-approve" : "Ask"))].join("\n");
}

// JSON preserves argument boundaries. Escape terminal controls and bidi/format characters
// that JSON allows literally so a tool cannot overwrite or reorder a review prompt.
export function terminalValue(value) {
  return JSON.stringify(value).replace(/[\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}]/gu,
    letter => "\\u{" + letter.codePointAt(0).toString(16) + "}");
}

export function reviewAccess(reader, questionOptions) {
  const ask = async lines => !!reader && (await reader.question(lines.join("\n") + "\nAllow once [y/N] ", questionOptions)).toLowerCase() === "y";
  return {
    approveAdo: proposal => ask(["Azure DevOps operation: " + terminalValue(proposal)]),
    approveWeb: ({query, provider}) => ask([
      "Search provider: " + terminalValue(provider), "Query to send: " + terminalValue(query),
    ]),
    approveRead: ({workspace, tool, arguments:args}) => ask([
      "Workspace: " + terminalValue(workspace), "Read tool: " + terminalValue(tool), "Arguments: " + terminalValue(args),
    ]),
    approveMcp: proposal => {
      const {server, workspace} = proposal;
      const lines = ["Workspace: " + terminalValue(workspace), "MCP server: " + terminalValue(server)];
      if (proposal.kind === "connect") lines.push("Start server: " + terminalValue([proposal.command, ...proposal.args]));
      else if (proposal.kind === "call") lines.push("Call tool: " + terminalValue(proposal.tool), "Arguments: " + terminalValue(proposal.arguments));
      else return false;
      return ask(lines);
    },
  };
}
