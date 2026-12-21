exports.afterFileChange = (prompt,path) =>
  prompt+"\n\nWorkspace changes (quoted data):\n"+JSON.stringify([{path,status:"changed"}]);
