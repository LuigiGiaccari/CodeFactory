function subagentInspector(chat, countButton, load, fileReference) {
  const states = new WeakMap();
  function node(tag,className,text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  }
  function line(container,{role,text}) {
    const item = node("li");
    const body = node("pre");
    showConversationPrompt(body,text,fileReference);
    item.append(node("strong","",role),body);
    container.append(item);
  }
  function child(tree,agent,start,live) {
    let group = tree.groups.get(agent.callerModel);
    if (!group) {
      const parent = node("li");
      group = node("ul","subagent-children");
      parent.append(node("span","subagent-caller","Caller · "+agent.callerModel),group);
      tree.roots.append(parent);
      tree.groups.set(agent.callerModel,group);
    }
    const item = node("li"), panel = node("details","subagent");
    panel.dataset.subagentId = agent.id;
    const summary = node("summary"), title = node("strong","",agent.title || agent.kind);
    const caption = node("span","subagent-caption"), log = node("ol","subagent-exchange");
    summary.append(title,caption);
    panel.append(summary,log);
    item.append(panel);
    group.append(item);
    const state = {panel,log,caption,loaded:live};
    states.set(panel,state);
    panel.ontoggle = () => {
      if (!panel.open || state.loaded) return;
      log.textContent = "Loading conversation…";
      load(start,agent.id);
    };
    tree.children.set(agent.id,state);
    return state;
  }
  function show(article,agent,start,live=false) {
    let tree = states.get(article);
    if (!tree) {
      const panel = node("section","subagent-tree");
      panel.setAttribute("aria-label","Sub-agent conversation tree");
      const roots = node("ul","subagent-roots");
      const heading = node("strong","","Sub-agents");
      heading.tabIndex = -1;
      panel.append(heading,roots);
      article.append(panel);
      tree = {roots,heading,children:new Map(),groups:new Map()};
      states.set(article,tree);
    }
    const state = tree.children.get(agent.id) || child(tree,agent,start,live);
    const status = {running:"Running",completed:"Completed",failed:"Failed",cancelled:"Cancelled"}[agent.status];
    const time = new Date(agent.startedAt).toLocaleTimeString();
    const model = agent.model || (agent.status === "running" ? "Selecting model" : "No model selected");
    state.caption.textContent = [agent.kind,model,"Started "+time,status].join(" · ");
    state.panel.dataset.status = agent.status;
    if (agent.message) line(state.log,agent.message);
    if (live) {
      const count = [...tree.children.values()].filter(item=>item.panel.dataset.status === "running").length;
      countButton.hidden = !count;
      countButton.textContent = count+" sub-agent"+(count===1 ? "" : "s")+" running";
      countButton.onclick = () => tree.heading.focus();
    }
  }
  function receive({id,messages,error}) {
    const panel = [...chat.querySelectorAll(".subagent")].find(element=>element.dataset.subagentId === id);
    const state = states.get(panel);
    if (!state) return;
    state.log.replaceChildren();
    if (error) state.log.textContent = error;
    else {
      state.loaded = true;
      for (const message of messages) line(state.log,message);
    }
  }
  function reset() {
    countButton.hidden = true;
    countButton.onclick = null;
  }
  return {show,receive,reset};
}
