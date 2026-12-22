// Playwright evaluates this function in the renderer so the reply listener is in
// place before the click, even when the dialog is dismissed in the same turn.
module.exports = function observeWorkflowAction({action,close,type,notice,watchWorktree}, view=window) {
  const {document,codefactory}=view;
  return new Promise(resolve=>{
    const started=Date.now();
    const elapsed=()=>(Date.now()-started) + " ms";
    const treeId=watchWorktree && document.querySelector("#treeList").value;
    const phases=new Set();
    const deadline=started+(treeId ? 120000 : 30000);
    let timer,finished=false,lastPhase;
    function finish(message,error) {
      finished=true;
      clearTimeout(timer);
      resolve({message,error,started,ended:Date.now(),lastPhase});
    }
    function armTimeout() {
      clearTimeout(timer);
      timer=setTimeout(()=>{
        const status=document.querySelector("dialog[open] [role=status]")?.textContent ?? "dialog closed";
        const phase=treeId ? " Last phase: "+(lastPhase || "none")+". "+
          (Date.now()>=deadline ? "Reached total deadline." : "No new phase for 30 s.") : "";
        finish(undefined,"Missing " + type + " after " + action + " (" + elapsed() + "): " + status+phase);
      },Math.min(30000,deadline-Date.now()));
    }
    armTimeout();
    codefactory.onMessage(message => {
      if (finished) return;
      if (treeId && message.type==="worktreeProgress" && message.id===treeId) {
        const phase=typeof message.text==="string" && message.text.trim();
        if (phase && !phases.has(phase)) {
          phases.add(phase);
          lastPhase=phase;
          armTimeout();
        }
      } else if (message.type === "error" && !message.background) {
        finish(undefined,action + " failed after " + elapsed() + ": " + message.message);
      } else if (message.type === type && (!notice || message.notice === notice) && (!treeId || message.notice)) {
        finish(message);
      }
    });
    document.querySelector(action).click();
    if (close) document.querySelector(close).click();
  });
};
