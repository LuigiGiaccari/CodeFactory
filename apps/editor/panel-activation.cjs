const pending=new WeakMap();

exports.revealPanel = function(panel) {
  const existing=pending.get(panel);
  if (existing) return existing;
  if (panel.active) return panel.reveal();
  let view,disposal,timer;
  const activation=new Promise((resolve,reject)=>{
    view=panel.onDidChangeViewState(({webviewPanel})=>{if (webviewPanel.active) resolve();});
    disposal=panel.onDidDispose(()=>reject(Error("The conversation was closed before VS Code activated it.")));
    timer=setTimeout(()=>reject(Error("Timed out waiting for VS Code to activate the conversation.")),10000);
    panel.reveal();
  }).finally(()=>{
    clearTimeout(timer);
    view?.dispose();
    disposal?.dispose();
    pending.delete(panel);
  });
  pending.set(panel,activation);
  return activation;
};
