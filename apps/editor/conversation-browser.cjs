async function openConversationLink(vscode, destination, choose = false) {
  if (typeof destination !== "string" || destination.length > 8192 ||
      !/^https?:\/\//i.test(destination) || /[\\\s\p{Cc}]/u.test(destination)) return;
  let url;
  try { url = new URL(destination); } catch { return; }
  if (!url.hostname || url.username || url.password) return;
  const choice = choose ? await vscode.window.showInformationMessage("Where would you like to open this link?",
    {modal:true,detail:url.href}, "Built-in browser", "Default browser") : "Default browser";
  if (choice === "Built-in browser") await vscode.commands.executeCommand("simpleBrowser.show",url.href);
  if (choice === "Default browser" && !await vscode.env.openExternal(vscode.Uri.parse(url.href)))
    throw Error("The default browser could not open this link.");
}

module.exports = {openConversationLink};
