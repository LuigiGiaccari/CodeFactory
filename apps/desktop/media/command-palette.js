(() => {
  const by = id => document.getElementById(id);
  const dialog = by("commandPalette"), input = by("commandInput"), list = by("commandList");
  const conversation = "Open a saved conversation.";
  const workspace = "Choose a workspace.";
  const profile = "Choose a provider profile with editable settings.";
  // Dispatch to the original controls so their current locks and review flows apply.
  // Sections are presentation only. Keep the existing scope for matching,
  // dispatch and shortcut help, and keep each section in keyboard order.
  const groups = [
    ["Workspace","Workspace",[
      ["workspaceJump","Jump to chat or project","switch search archived conversations folders",undefined,"Control+K"],
      ["chooseWorkspace","Open folder","workspace directory browse"],
      ["newProject","New project","group folders"],
      ["workspaceSchedules","Manage scheduled follow-ups","workspace schedules overdue reminders reschedule cancel"],
    ]],
    ["Workspace","Files and tools",[
      ["sideFindFile","Quick Open","find file filename path",workspace],
      ["sideFindText","Search text","find in files search workspace contents",workspace],
      ["railDiffs","","git changes staged unstaged patch",workspace],
      ["railFiles","File browser","explorer folder tree open files on right",workspace],
      ["railBrowser","Web browser","address url open browser on right"],
      ["railTerminal","","console shell working directory",workspace],
    ]],
    ["Workspace","Repository",[
      ["trees","Worktrees","isolated workspace branch"],
      ["gitReview","Review Git changes","code review uncommitted changes branch commit compare patch",workspace],
      ["checkBranchPR","Check PR status","pull request checks CI branch",workspace],
      ["rules","Instructions","workspace rules agents.md"],
      ["memoryLessons","Project lessons","errors fixes remedies corrections",workspace],
    ]],
    ["Conversation","Conversation",[
      ["new","New conversation","chat draft"],
      ["draftsToggle","Find drafts","unsent messages attachments filenames search"],
      ["browsePrompts","Prompt history","sent prompts search recall reuse",conversation],
      ["sideFilterToggle","Search messages","find chat titles conversations",undefined,"Control+Shift+F"],
      ["findInConversation","Find in this conversation","search transcript current chat messages"],
      ["renameChat","Rename conversation…","edit chat title",conversation],
      ["copyPrompt","Copy original prompt","first request clipboard",conversation],
    ]],
    ["Conversation","Composer",[
      ["sideLabel","Side question","toggle read-only aside side question",conversation],
      ["expandPrompt","","expand collapse prompt composer editor"],
      ["attach","Attach files…","attachment upload text file document browse"],
      ["attachImage","Attach image…","attachment upload image picture photo screenshot"],
      ["attachSelection","Choose file and lines…","attach code excerpt browse source file picker range",workspace],
      ["attachHighlighted","Attach highlighted lines","attachment selected lines snippet excerpt file preview","Select lines in a file first."],
      ["queueWithFiles","","queue follow-up attachments","Available while a turn is running."],
      ["queueWithImage","","queue follow-up picture","Available while a turn is running."],
      ["queueWithLines","","queue follow-up excerpt","Available while a turn is running."],
      ["manageSchedule","Scheduled follow-up","schedule later reminder",conversation],
    ]],
    ["Conversation","Tabs and import",[
      ["newConversationTab","New conversation tab","open concurrent chat"],
      ["previousActiveChat","Previous active chat","last conversation tab","Visit another chat tab first.","Control+Shift+F6"],
      ["switchConversationTab","Search open tabs","switch conversation running approval draft ctrl+tab","Open a second conversation tab."],
      ["reopenConversationTab","Reopen closed chat","restore conversation tab","Close a saved chat in this window first."],
      ["importChat","Import conversation","chat history"],
    ]],
    ["Conversation","Writing tools",[
      ["models","Choose model","model picker"],
      ["writingTools","Writing tools","composer options writing tools"],
      ["customizations","Skills & agents","writing tools skills and agents customizations"],
      ["improve","","writing tools improve prompt rewrite instruction","Enter a prompt or accept a suggestion first."],
      ["improveWithPastes","","writing tools improve prompt rewrite including folded pasted text","Fold pasted text into the prompt first."],
      ["responseDetail","Response detail","writing tools response detail compact model default detailed"],
    ]],
    ["Conversation","Activity and context",[
      ["openInsights","Usage","writing tools cost tokens diagnostics"],
      ["memory","Memory","notes"],
      ["showPlan","View plan","saved plan","Save a plan in this conversation."],
      ["executePlan","Execute plan","run saved plan","Save a plan in this conversation."],
      ["showBookmarks","Bookmarks","saved passages saved messages favorites starred",conversation],
      ["jobs","Background jobs","command monitor workspace output",workspace],
      ["reviewActivity","Review activity · Open review queue","waiting approval running completed conversations"],
      ["mail","Conversation messages","inbox mail",conversation],
    ]],
    ["Conversation","Manage conversation",[
      ["restart","Restart or summarize from a message","fork undo turn summarize through",conversation],
      ["compact","Compact context","summarize",conversation],
      ["troubleshoot","Report a bug…","troubleshoot issue diagnostics problem report conversation"],
      ["exportChat","Save conversation as Markdown…","export transcript handoff",conversation],
      ["showReport","Open report file","open report","Create a conversation report."],
      ["openIssue","Open GitHub issue","report issue","Available after an automatic failure report."],
      ["toggleSuggestions","","inline follow-up suggestions"],
      ["deleteChat","Delete conversation…","remove chat",conversation],
    ]],
    ["Settings","Settings",[
      ["settingsToggle","Settings","preferences"],
      ["shortcutDialog","Keyboard shortcuts","help hotkeys key bindings reference"],
      ["routerSettings","Router settings","model priority routing profile",profile],
      ["mcpSettings","MCP servers","tools connections",profile],
      ["actPermissions","Act permissions","allow ask review","Select Act mode."],
      ["desktop-update","Check for updates","version release"],
    ]],
  ];
  const actions = groups.flatMap(([scope,section,items]) =>
    items.map(([id,label,aliases,requirement,shortcut]) => ({target:by(id), label, aliases, scope, section, requirement, shortcut})));
  const settings = [
    ["theme","Theme","appearance light dark colors","#theme input:checked"],
    ["filesPlacement","Files placement","appearance tool position panel left right both","#filesPlacement input:checked"],
    ["browserPlacement","Browser placement","appearance tool position panel left right both","#browserPlacement input:checked"],
    ["userMemory","User memory file","personal notes",'[data-settings-file="user"]'],
    ["projectMemory","Project memory file","notes all folders",'[data-settings-file="project"]',"Open a project."],
    ["folderMemory","Folder memory file","notes workspace repository",'[data-settings-file="workspace"]',workspace],
    ["providerFile","Provider profile file","configuration",'[data-settings-file="profile"]',profile],
    ["providers","Choose provider profile","setup models","#setup"],
    ["profiles","Routing profile","models presets","#presets"],
    ["azure","Azure DevOps","ado integrations","#adoSettings",profile],
    ["version","Installed version","desktop updates","#desktop-update"],
  ];
  for (const [id,label,aliases,setting,requirement] of settings)
    actions.push({id,label,aliases,setting,requirement,scope:"Settings",section:"Preferences",target:by("settingsToggle")});
  actions.push(
    {id:"startAct",label:"Switch to Act",aliases:"mode act",scope:"Conversation",section:"Composer",target:by("prompt")},
    {id:"startAsk",label:"Switch to Ask",aliases:"mode ask question",scope:"Conversation",section:"Composer",target:by("prompt")},
    {id:"toggleSidebar",label:"Sidebar",aliases:"sidebar navigation panel",scope:"Workspace",section:"Navigation",target:by("sideToggle")},
    {id:"quoteMatch",label:"Quote from conversation",aliases:"quote passage reply",scope:"Conversation",section:"Composer",target:by("prompt")},
    {id:"copyLatest",label:"Copy latest reply as Markdown",aliases:"copy reply response clipboard",scope:"Conversation",section:"Activity and context",target:by("prompt")},
    ...["light","dark","system"].map(theme=>({id:"theme-"+theme,theme,label:theme[0].toUpperCase()+theme.slice(1)+" theme",aliases:theme+" mode appearance",scope:"Settings",section:"Preferences",target:by("settingsToggle")})),
    {id:"startPlan",label:"Switch to Plan mode",aliases:"create write new plan",scope:"Conversation",section:"Composer",target:by("prompt")},
    {id:"searchProject",label:"Search this project",aliases:"find project chats messages",scope:"Workspace",section:"Navigation",target:by("sideConversations")},
    {id:"recallPrevious",label:"Previous prompt",aliases:"recall earlier prompt history Up arrow at first line",scope:"Conversation",section:"Composer",target:by("prompt")},
    {id:"findDraft",label:"Find in current draft",aliases:"search draft prompt composer",scope:"Conversation",section:"Composer",target:by("prompt")},
    {id:"filters",label:"Manage saved filters",aliases:"saved filter rules sidebar",scope:"Conversation",section:"Navigation",target:by("sideConversations")},
    {id:"pinCurrent",label:"Pin current chat",aliases:"pin unpin conversation",scope:"Conversation",section:"Navigation",target:by("sideConversations")},
    ...[
      ["shareChat","Share this conversation","send share chat transcript"],
      ["chatLink","Copy link to chat","copy conversation url address"],
      ["reviewCurrent","Mark as reviewed","return to review unreviewed current chat"]
    ].map(([id,label,aliases])=>({id,label,aliases,scope:"Conversation",section:"Navigation",target:by("sideConversations")})),
    ...[
      ["searchArchive","Search archived chats","find archived messages"],
      ["recentChats","Recent chats","show latest recent conversations"],
      ["unreadChats","Show unread chats","view unread conversations"]
    ].map(([id,label,aliases])=>({id,label,aliases,scope:"Workspace",section:"Navigation",target:by("sideConversations")})),
    {id:"callHistory",label:"Inference history",aliases:"call history model calls usage",scope:"Conversation",section:"Activity and context",target:by("openInsights")},
    {id:"failedCalls",label:"Review failed inference calls",aliases:"show failed calls model errors",scope:"Conversation",section:"Activity and context",target:by("openInsights")},
    {id:"browseArchive",label:"Browse archived chats",aliases:"archive unarchive restore historical conversations",scope:"Workspace",section:"Navigation",target:by("sideConversations")},
    {id:"browseProjects",label:"Projects",aliases:"project go to workspace groups",scope:"Workspace",section:"Navigation",target:by("sideConversations")},
    {id:"failedCommands",label:"Review failed commands",aliases:"errors logs command output",scope:"Conversation",section:"Activity and context",target:by("sideConversations")},
    {id:"filing",label:"Add chats to a section",aliases:"file chats move organize sections",scope:"Conversation",section:"Navigation",target:by("sideConversations")}
  );
  const actionId = action => action.id || action.target.id;
  const icons = {
    sideToggle:"sidebar", prompt:"search", sideConversations:"conversations",
    pinCurrent:"pin", browseArchive:"archive", filing:"layers", searchProject:"search",
    failedCommands:"terminal", browseProjects:"projects", filters:"settings",
    workspaceJump:"switch", chooseWorkspace:"folder", newProject:"projects", workspaceSchedules:"clock", sideFindFile:"search-file",
    sideFindText:"search", railDiffs:"diff", railFiles:"files-right", railBrowser:"browser-right",
    railTerminal:"terminal", trees:"branch", rules:"file", memoryLessons:"bookmark",
    new:"conversations", draftsToggle:"rename", sideFilterToggle:"search", findInConversation:"search", expandPrompt:"expand",
    attach:"file", attachImage:"image", attachSelection:"search-file", attachHighlighted:"copy",
    manageSchedule:"clock", newConversationTab:"conversations", previousActiveChat:"back", switchConversationTab:"search", reopenConversationTab:"restart", importChat:"share",
    models:"settings", writingTools:"settings", customizations:"layers", improve:"wand", browsePrompts:"clock",
    improveWithPastes:"rename", responseDetail:"settings", detailScope:"switch", clearChatDetail:"restart", openInsights:"usage", memory:"bookmark",
    showPlan:"file", executePlan:"play", jobs:"terminal", mail:"conversations", restart:"restart",
    compact:"compact", exportChat:"export", showReport:"file", openIssue:"bug",
    toggleSuggestions:"suggestion", settingsToggle:"settings", routerSettings:"branch", mcpSettings:"terminal",
    actPermissions:"reviewed", "desktop-update":"reload",
    showBookmarks:"bookmark", checkBranchPR:"branch", renameChat:"rename", copyPrompt:"copy", troubleshoot:"bug", deleteChat:"delete",
    openCommandPalette:"search", gitReview:"diff", queueWithFiles:"file", queueWithImage:"image",
    queueWithLines:"search-file", editorContext:"terminal", usageFromWritingTools:"usage",
    reviewActivity:"reviewed", sideLabel:"conversations", shortcutDialog:"search",
  };
  // Use the same symbols for commands in the palette and their menu entries.
  for (const row of document.querySelectorAll(":is(#toolsMenu, #attachMenu, #writingMenu) :is(button, label)")) {
    const icon = icons[row.htmlFor || row.id];
    if (icon) row.prepend(sidebarGlyph("icon-"+icon));
  }
  let runnable = [], selected = -1;

  const toolSections=by("toolSections");
  // Snap only the opening viewport to a whole row. Leave wheel and touch
  // scrolling continuous, including groups with multi-line prerequisites.
  function fitRows(box,selector) {
    box.style.removeProperty("max-height");
    const {top,bottom}=box.getBoundingClientRect();
    if (bottom<=top || box.scrollHeight<=box.clientHeight+1) return;
    let end=0;
    for (const row of box.querySelectorAll(selector)) {
      const rect=row.getBoundingClientRect();
      if (!rect.height) continue;
      const edge=rect.bottom+box.scrollTop;
      if (edge>bottom+.25) break;
      end=edge-top;
    }
    if (end>0) box.style.maxHeight=Math.ceil(end)+"px";
  }
  function showScrollEdges(box) {
    box.toggleAttribute("data-above",box.scrollTop>1);
    box.toggleAttribute("data-below",box.scrollTop+box.clientHeight<box.scrollHeight-1);
  }
  function updateTools() {
    if (!by("toolsMenu").matches(":popover-open")) return;
    const offset=Math.ceil(by("toolsToggle").getBoundingClientRect().bottom)+24;
    by("toolsMenu").style.setProperty("--tools-top",offset+"px");
    for (const section of toolSections.querySelectorAll("details")) {
      const count=String(section.querySelectorAll("button:not([hidden])").length);
      const badge=section.querySelector(".tool-count");
      if (badge.textContent!==count) badge.textContent=count;
    }
    toolSections.style.removeProperty("max-height");
    updateToolsCue();
    if (!toolSections.scrollTop) fitRows(toolSections,"button:not([hidden]), details:not([open]) summary");
    updateToolsCue();
  }
  const sectionPicker=by("toolSectionPicker");
  function updateToolsCue() {
    const cue=by("moreTools");
    // Discount the navigation row so it disappears when the menu fits again.
    cue.hidden=toolSections.scrollHeight<=toolSections.clientHeight+cue.offsetHeight+1;
    if (!cue.hidden) {
      const top=toolSections.getBoundingClientRect().top;
      // The final group can be too short to align with the top edge.
      const atEnd=toolSections.scrollTop+toolSections.clientHeight>=toolSections.scrollHeight-1;
      sectionPicker.selectedIndex=atEnd ? sectionPicker.length-1 :
        Math.max(0,Array.from(sectionPicker.options).findLastIndex(option=>
          by(option.value).closest("details").getBoundingClientRect().top<=top+1));
    }
    showScrollEdges(toolSections);
  }
  sectionPicker.onchange=()=>{
    const section=by(sectionPicker.value).closest("details");
    section.open=true;
    section.querySelector("summary").focus({preventScroll:true});
    toolSections.scrollTop+=section.getBoundingClientRect().top-toolSections.getBoundingClientRect().top;
  };
  toolSections.addEventListener("scroll",updateToolsCue,{passive:true});
  toolSections.addEventListener("toggle",updateTools,true);
  new ResizeObserver(updateToolsCue).observe(toolSections);
  new MutationObserver(updateTools).observe(toolSections,{subtree:true,attributeFilter:["hidden"]});
  by("toolsMenu").addEventListener("toggle",updateTools);
  window.addEventListener("resize",updateTools);
  list.addEventListener("scroll",()=>showScrollEdges(list),{passive:true});
  window.addEventListener("resize",()=>{
    if (dialog.open) {
      fitRows(list,'[role="option"]');
      list.querySelector('[aria-selected="true"]')?.scrollIntoView({block:"nearest"});
      showScrollEdges(list);
    }
  });

  const currentChat=()=>{
    const detail={};
    document.dispatchEvent(new CustomEvent("palette-current-chat",{detail}));
    return detail;
  };
  const failedCommands=()=>Array.from(by("chat").querySelectorAll(".work-failures"));
  let quoteSelection;
  const latestReply=()=>Array.from(by("chat").querySelectorAll(".reply-actions .transcript-copy")).at(-1);
  const wantsUnpin=()=>/\bunpin\b/i.test(input.value);
  function requestedAction() {
    const query=shortcutQuery(input.value);
    if (/^(?:review |show |view )?failed (?:model |inference )?calls?$/.test(query)) return "failedCalls";
    if (/^(?:review |show |view )?failed (?:terminal )?commands?$/.test(query)) return "failedCommands";
    if (/^(?:open |show |view )?(?:(?:model |inference )?calls? history|inference history|(?:model|inference) calls)$/.test(query)) return "callHistory";
    if (/^(?:mark (?:as )?reviewed|return to review)$/i.test(input.value.trim())) return "reviewCurrent";
    if (/^share (?:this |current )?(?:conversation|chat)$/.test(query)) return "shareChat";
    if (/^copy (?:link to (?:this |current )?(?:conversation|chat)|(?:conversation|chat) link)$/.test(query)) return "chatLink";
    if (/^(?:show |view |open )?unread (?:chats|conversations)$/.test(query)) return "unreadChats";
    if (/^(?:show |view |open )?recent (?:chats|conversations)$/.test(query)) return "recentChats";
    if (/^(?:search|find)(?: in)? archived (?:chats|messages|conversations)$/.test(query)) return "searchArchive";
    const panel=/^(?:open|view|show|go to) (?:the )?(settings|bookmarks|drafts|project|projects)$/.exec(query);
    if (panel) return {settings:"settingsToggle",bookmarks:"showBookmarks",drafts:"draftsToggle",project:"workspaceJump",projects:"workspaceJump"}[panel[1]];
    if (/^(?:go )?back$/.test(query)) return "previousActiveChat";
    if (/^(show|hide|toggle) (?:the )?sidebar$/.test(query)) return "toggleSidebar";
    const current=/^(rename|pin|unpin|save|export|delete|report) (?:this |current )?(?:conversation|chat)$/.exec(query);
    if (current) return {rename:"renameChat",pin:"pinCurrent",unpin:"pinCurrent",save:"exportChat",export:"exportChat",delete:"deleteChat",report:"troubleshoot"}[current[1]];
    if (query==="ctrl+f") return localContext==="Expanded prompt editor" ? "findDraft" :
      localContext==="Browser page" && !by("sidePageFindOpen").disabled ? "sidePageFindOpen" : "findInConversation";
  }
  function sidebarSatisfied() {
    const request=/^(show|hide) (?:the )?sidebar$/.exec(shortcutQuery(input.value));
    return request && (request[1]==="show")===(by("sideToggle").getAttribute("aria-expanded")==="true");
  }
  // Reply excerpts and current chat names are previews, never search terms.
  const searchLabel=action=>["copyLatest","searchProject","startAsk"].includes(action.id) ? action.label : actionName(action);
  function actionName({id,label,target,theme}) {
    if (id==="reviewCurrent") return currentChat().reviewed ? "Return to review · Reviewed" : label;
    if (id==="failedCalls") return label+" · "+(by("usageFailureLink").hidden ? "0" : by("usageFailureCount").textContent.match(/[\d,]+/)?.[0] || "0");
    if (id==="pinCurrent" && wantsUnpin() && !currentChat().pinned) return "Already unpinned · Browse pinned chats";
    if (id==="toggleSidebar") return sidebarSatisfied() ?
      (target.getAttribute("aria-expanded")==="true" ? "Sidebar already visible · Focus sidebar" : "Sidebar already hidden · Focus conversation") :
      target.getAttribute("aria-label");
    if (id==="pinCurrent" && currentChat().pinned && /^pin (?:this |current )?(?:chat|conversation)$/i.test(input.value.trim())) return "Already pinned · Browse pinned chats";
    if (theme) return label+(document.documentElement.dataset.themePreference===theme ? " · Active" : "");
    if (id==="startAsk") return label+" · "+(by("sessions").selectedOptions[0]?.textContent || "New chat");
    if (id==="copyLatest") {
      const article=latestReply()?.closest("article");
      if (article) {
        const index=Number(article.dataset.messageIndex);
        const turn=Array.from(by("chat").querySelectorAll('article[data-role="user"]')).filter(row=>Number(row.dataset.messageIndex)<index).length;
        const source=by("chat").querySelector(".history-gap") || !by("earlier").hidden ? "Message "+(index+1) : "Turn "+turn;
        return label+" · "+source+" · "+article.querySelector(".turn-body").textContent.trim().slice(0,68);
      }
    }
    if (id==="pinCurrent") return (currentChat().pinned ? "Unpin" : "Pin")+" current chat";
    if (id==="failedCommands") return label+" · "+failedCommands().reduce((n,node)=>n+parseInt(node.textContent,10),0);
    if (id==="searchProject") return label+" · "+(by("projectChatSearch").dataset.activeProject || "Choose a project");
    if (target.id==="sideLabel" && sideStateSatisfied()) return "Side question · Already "+(by("sideQuestion").checked ? "on" : "off");
    if (target.id==="sideLabel") return by("sideQuestion").checked ?
      "Return to "+by("mode").selectedOptions[0].textContent+" · Side question is on" : "Turn on side question · Currently off";
    const name=label || target.getAttribute("aria-label") || target.textContent;
    return target.id==="rules" || target.id==="memoryLessons" ? name+" · "+by("location").textContent : name;
  }
  function shortcutText({target,shortcut}) {
    return (shortcut || target.getAttribute("aria-keyshortcuts") || "").replace(/\bControl\b/g,"Ctrl");
  }

  const shortcutSearch = by("shortcutSearch");
  function normalizeArrows(text) {
    return text.toLowerCase().replace(/\barrow(up|down|left|right)\b/g,"$1")
      .replace(/[↑↓←→]/g,key=>({"↑":"up","↓":"down","←":"left","→":"right"})[key]);
  }
  const isArrow=term=>["up","down","left","right"].includes(term);
  function matchesChord(term,keys) {
    if (!/^(?:ctrl|shift|alt|meta)\+/.test(term)) return true;
    const partial=term.split("+").every(key=>/^(ctrl|shift|alt|meta)?$/.test(key));
    return shortcutQuery(keys).split(/[\s/]+/).some(chord=>
      partial ? chord.startsWith(term.replace(/\+?$/,"+")) : chord===term);
  }
  function matchesBinding(terms,name,keys,where) {
    const aliases=/\b(?:next|previous)\b.*\bmatch\b/i.test(name) ? " find result" : "";
    const binding=normalizeArrows(name+" "+shortcutQuery(keys.replace(/\s+\/\s+/g," "))+" "+where+aliases).replace(/\breturn\b/g,"enter");
    return terms.every(term=>isArrow(term) ? normalizeArrows(keys).split(/\W+/).includes(term) : binding.includes(term) && matchesChord(term,keys));
  }
  function shortcutQuery(text) {
    return normalizeArrows(text).replace(/\bescape\b/g,"esc").replace(/\breturn\b/g,"enter")
      .replace(/\bdel\b/g,"delete").replace(/\bcontrol\b/g,"ctrl").replace(/\s*\+\s*/g,"+")
      .replace(/\b(ctrl|shift|alt|meta)\s+(?=\w)/g,"$1+").trim()
      .replace(/\b(?:(?:ctrl|shift|alt|meta)\+){2,}(?=\w)/g,prefix=>{
        const parts=prefix.split("+");
        return ["ctrl","alt","shift","meta"].filter(key=>parts.includes(key)).join("+")+"+";
      });
  }
  function shortcutRows() {
    return [
      ["Find an action",shortcutText({target:by("openCommandPalette")}),"Main window"],
      ["Send prompt",shortcutText({target:by("send")}),"Prompt editor"],
      ["Use suggested follow-up","Tab","Prompt editor with a suggestion"],
      ["Find and replace","Ctrl+H","Prompt editor · compact or expanded"],
      ["Filter bookmarks","Ctrl+F","Bookmarks"],
      ["Undo typing or inserted passages","Ctrl+Z","Prompt editor · includes bookmark inserts. To restore a removed bookmark use Undo in Bookmarks."],
      ["Copy selection","Ctrl+C","Selected text only"],
      ["Copy reply","Tab → Enter","Focus Copy reply with Tab to copy the full original Markdown"],
      ["Find in draft","Ctrl+F","Expanded prompt editor"],
      ["Edit this match","Alt+Enter","Find in draft · search field"],
      ["Next or previous match","F3 / Shift+F3","Conversation, draft or attachment preview"],
      ["Replace current match","Enter","Draft replacement field"],
      ["Next or previous match","Enter / Shift+Enter","Transcript or table search field"],
      ["Find in table","Ctrl+F","Expanded table dialog"],
      ["Find on page","Ctrl+F","Browser page"],
      ["Find in archive","Ctrl+F","Archived conversation"],
      ["Next archive match","F3","Archived conversation"],
      ["Previous archive match","Shift+F3","Archived conversation"],
      ["Return to reading position","Esc","Archived conversation · Find"],
      ["Preview result","Space","Review queue · focused conversation"],
      ["Previous or next result","← / →","Review preview with multiple results"],
      ["Jump to change","Alt+J","Git diff review"],
      ["Previous or next change","Alt+Up / Alt+Down","Git diff review or file comparison"],
      ["Next conversation tab","Ctrl+Tab","Main window"], ["Previous conversation tab","Ctrl+Shift+Tab","Main window"],
      ["Close selected tab","Ctrl+Shift+Delete","Search open tabs"],
      ...actions.filter(action => shortcutText(action)).map(action => [actionName(action),shortcutText(action),
        action.target.id==="findInConversation" ? "Transcript · prompt editor collapsed" : action.scope]),
    ];
  }
  let localContext;
  function showShortcuts() {
    const query=shortcutQuery(shortcutSearch.value).split(/\s+/);
    const here=row=>row[2]===localContext;
    const named=row=>query.every(term=>normalizeArrows(row[0]).includes(term));
    const rows=shortcutRows().sort((x,y)=>Number(here(y))-Number(here(x)) ||
      Number(named(y))-Number(named(x)) || x[2].localeCompare(y[2]));
    const highlights=query.filter(Boolean).map(RegExp.escape);
    const pattern=highlights.length ? new RegExp(highlights.join("|"),"giu") : undefined;
    const list = by("shortcutList");
    list.replaceChildren();
    let previousContext;
    for (const [label,keys,context] of rows) {
      if (!matchesBinding(query,label,keys,context)) continue;
      const item = document.createElement("li"), shortcut = document.createElement("kbd");
      const name=document.createElement("span"), detail=document.createElement("small");
      appendSearchHighlights(name,label,pattern);
      if (previousContext && previousContext!==context) item.className="new-scope";
      previousContext=context;
      if (context===localContext) {
        const marker=document.createElement("b");
        marker.className="shortcut-here";
        marker.textContent="Here";
        detail.append(marker," · ");
      }
      appendSearchHighlights(detail,(context===localContext ? "" : "In ")+context,pattern);
      shortcut.textContent = keys;
      item.append(name,shortcut,detail);
      list.append(item);
    }
    by("shortcutEmpty").hidden = !!list.childElementCount;
  }
  shortcutSearch.oninput = showShortcuts;
  function sideStateSatisfied() {
    const wanted=shortcutQuery(input.value).match(/^(?:turn|switch) (on|off)(?: side question)?$|^(?:turn |switch )?side question (on|off)$/);
    return !!wanted && by("sideQuestion").checked===((wanted[1] || wanted[2])==="on");
  }
  function unavailable({target,requirement,setting,id}) {
    if (["shareChat","chatLink","reviewCurrent"].includes(id) && !currentChat()[id])
      return id==="reviewCurrent" ? "No finished result to review." : conversation;
    if (id==="failedCalls" && by("usageFailureLink").hidden) return "No failed inference calls recorded.";
    if (target.id==="sideLabel" && sideStateSatisfied()) return "No change needed.";
    if (id==="pinCurrent" && !currentChat().toggle) return conversation;
    if (id==="browseArchive" && by("sideArchive").hidden) return "No archived chats.";
    if (id==="failedCommands" && !failedCommands().length) return "No failed commands in the loaded conversation.";
    if (id==="copyLatest" && !latestReply()) return "No completed reply in this chat.";
    if ((id==="startPlan" || id==="startAsk" || id==="startAct") && by("mode").disabled) return "Wait for mode switching to become available.";
    if (setting) {
      const control = document.querySelector(setting);
      if (!control || control.hidden || control.disabled) return requirement || "Currently unavailable.";
    }
    if (target.id==="sideLabel" && by("sideQuestion").disabled) return "Wait for the current turn to finish.";
    if (!by("promptRecall").hidden && ["attach","attachImage","attachSelection","attachHighlighted"].includes(target.id))
      return "Return to your draft to attach files.";
    if (target.hidden) return requirement || "Unavailable in this view.";
    if (target.disabled && target.closest("#projectToolRail")) return requirement || "Currently unavailable.";
    if (target.disabled && !by("cancel").disabled) return "Wait for the current turn to finish.";
    return target.disabled ? target.dataset.unavailableReason || requirement || "Currently unavailable." : "";
  }
  function select(index) {
    list.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected","false");
    selected = index;
    const option = runnable[index] && by("command-" + actionId(runnable[index]));
    if (!option) { input.removeAttribute("aria-activedescendant"); return; }
    option.setAttribute("aria-selected","true");
    input.setAttribute("aria-activedescendant",option.id);
    option.scrollIntoView({block:"nearest"});
  }
  function choose(index) {
    const action = runnable[index];
    if (!action || unavailable(action)) return;
    dialog.close();
    if (action.target.id === "shortcutDialog") {
      shortcutSearch.value = action.lookup || "";
      showShortcuts();
      action.target.showModal();
      if (action.lookup) shortcutSearch.select();
      return;
    }
    if (action.setting) {
      action.target.click();
      const control = document.querySelector(action.setting), category = by("settingsCategory");
      category.value = control.closest(".settings-group").id;
      category.dispatchEvent(new Event("change"));
      control.scrollIntoView({block:"nearest"});
      control.focus();
      return;
    }
    const reader = by("fileReader");
    if (action.scope === "Conversation" && action.target.id !== "attachHighlighted" && !reader.contains(action.target))
      window.dispatchEvent(new CustomEvent("codefactory:show-conversation"));
    if (action.id==="toggleSidebar") {
      if (sidebarSatisfied()) by(action.target.getAttribute("aria-expanded")==="true" ? "workspaceJump" : "prompt").focus();
      else action.target.click();
      return;
    }
    if (action.theme) { by("theme").querySelector('[value="'+action.theme+'"]').click();return; }
    if (action.id==="copyLatest") { latestReply()?.click();return; }
    if (action.id==="quoteMatch") {
      by("findInConversation").click();
      const query=by("transcriptQuery");
      if (quoteSelection) {
        query.value=quoteSelection.slice(0,query.maxLength);
        query.dispatchEvent(new Event("input"));
      }
      query.focus();
      return;
    }
    if (["shareChat","chatLink","reviewCurrent"].includes(action.id)) {currentChat()[action.id]?.();return;}
    if (action.id==="callHistory" || action.id==="failedCalls") {
      by("openInsights").click();
      if (action.id==="failedCalls") by("usageFailureLink").click();
      else {
        const panel=by("usageInferenceDetails");
        panel.open=true;
        panel.querySelector("summary").focus();
        panel.scrollIntoView({block:"start"});
      }
      return;
    }
    if (["searchArchive","unreadChats","recentChats"].includes(action.id)) {
      document.dispatchEvent(new CustomEvent("palette-library",{detail:action.id}));
      return;
    }
    if (action.id==="pinCurrent") {
      const current=currentChat();
      if (wantsUnpin() && !current.pinned || current.pinned && /^pin (?:this |current )?(?:chat|conversation)$/i.test(input.value.trim())) document.dispatchEvent(new CustomEvent("palette-library",{detail:"pinned"}));
      else current.toggle?.();
      return;
    }
    if (action.id==="browseProjects" || action.id==="browseArchive") {
      document.dispatchEvent(new CustomEvent("palette-library",{detail:action.id==="browseArchive" ? "archive" : "projects"}));
      return;
    }
    if (action.id==="failedCommands") {failedCommands().at(-1)?.click();return;}
    if (action.id==="searchProject") {
      document.dispatchEvent(new Event("search-current-project"));return;
    }
    if (action.id==="startPlan" || action.id==="startAsk" || action.id==="startAct") {
      by("mode").value=action.id.slice(5).toLowerCase();
      by("mode").dispatchEvent(new Event("change",{bubbles:true}));
      by("prompt").focus();return;
    }
    if (action.id==="recallPrevious") {
      by("prompt").dispatchEvent(new CustomEvent("recall-previous-prompt",{detail:cursor}));
      return;
    }
    if (action.id==="findDraft") {
      by("prompt").dispatchEvent(new Event("find-current-draft"));
      return;
    }
    if (action.id==="filing" || action.id==="filters") {
      document.dispatchEvent(new CustomEvent("open-chat-organization",{detail:action.id}));
      return;
    }
    if (action.target.id === "sideFilterToggle") {
      action.target.dispatchEvent(new Event("open-conversation-search"));
      return;
    }
    if (action.target.id === "sideFindText") {
      if (by("sideToggle").getAttribute("aria-expanded") === "false") by("sideToggle").click();
      by("sideFiles").click();
    }
    if (action.target.closest("#projectToolRail") && action.target.getAttribute("aria-expanded") === "true") {
      (action.target.id === "railBrowser" ? by("sideAddress") : by("closeProjectTool")).focus();
      return;
    }
    if (action.target.id === "writingTools" || action.target.id === "responseDetail") {
      by("writingTools").focus();
      by("writingMenu").showPopover({source:by("writingTools")});
      const first = by("writingMenu").querySelector("button:not(:disabled):not([hidden]), select:not(:disabled)");
      (action.target.id === "responseDetail" ? action.target : first)?.focus();
    } else action.target.click();
  }
  function commandOption(action, terms, reasonId) {
    const row = document.createElement("div"), name = document.createElement("span");
    row.id = "command-" + actionId(action);
    row.setAttribute("role","option");
    row.setAttribute("aria-selected","false");
    name.id = row.id + "-name";
    const label = actionName(action);
    name.textContent = label;
    row.setAttribute("aria-labelledby",name.id);
    row.append(sidebarGlyph("icon-"+(icons[action.id] || icons[action.target.id])),name);
    // Highlight the original text node so matching part of a word never splits its accessible name.
    const text = label.toLowerCase();
    for (const term of terms) {
      const word=/[\p{L}\p{N}_]/u;
      const whole=at=>!word.test(text[at-1] || "") && !word.test(text[at+term.length] || "");
      const matches=[];
      for (let at=text.indexOf(term); at!==-1; at=text.indexOf(term,at+term.length)) matches.push(at);
      const wholeOnly=/^(?:in|to|a|an|the|of|as|on|or|at|by)$/.test(term) || matches.some(whole);
      for (const at of wholeOnly ? matches.filter(whole) : matches) {
        const range = new Range();
        range.setStart(name.firstChild,at);
        range.setEnd(name.firstChild,at+term.length);
        CSS.highlights.get("action-match").add(range);
      }
    }

    const descriptions = [];
    const title=by("sessions").selectedOptions[0]?.textContent || "New chat";
    const scopeHint={
      ...(terms.some(term=>!text.includes(term) && /^(?:file|files|filename|path)$/.test(term)) &&
        {sideFindFile:"Find a file",sideFindText:"Search inside files"}),
      reviewCurrent:title+" · "+(currentChat().reviewed ? "Reviewed" : currentChat().reviewCurrent ? "Awaiting review" : "No result"),
      shareChat:title,chatLink:title,searchArchive:"Search message text and titles · All projects",
      ...(["pinCurrent","renameChat","deleteChat","troubleshoot","exportChat"].includes(requestedAction()) && {[requestedAction()]:"This chat · "+title}),
      startAsk:"Ask mode for this chat · Read only until you switch modes",
      startAct:"Act in this chat · "+by("actPermissions").textContent.trim(),
      sideLabel:"Read only for one question · Keeps your current mode",
      actPermissions:"Change what Act can do in this chat",
      startPlan:"Write a request, then send it to create a plan.",
      sideFilterToggle:"Chat history · All chats",
      mail:"Inbox · "+by("location").textContent,
      findInConversation:"Current transcript · "+by("sessions").selectedOptions[0]?.textContent,
      searchProject:"Project conversations",
      browseArchive:"All projects · Current "+(by("projectChatSearch").dataset.activeProject || "workspace"),
      restart:"Current chat · Restart or summarize"
    }[actionId(action)];
    if (scopeHint) {
      const hint=document.createElement("small");
      hint.id=row.id+"-scope";hint.textContent=scopeHint;
      descriptions.push(hint.id);row.append(hint);
    }
    const shortcut = shortcutText(action);
    if (shortcut) {
      const keys = document.createElement("kbd");
      keys.id = row.id + "-keys";
      for (const key of shortcut.split("+")) {
        const keycap = document.createElement("span");
        keycap.textContent = key;
        if (keys.childElementCount) keys.append("+");
        keys.append(keycap);
      }
      descriptions.push(keys.id);
      row.append(keys);
    }
    if (reasonId) {
      row.setAttribute("aria-disabled","true");
      descriptions.push(reasonId);
    } else if (action.target.dataset.selectionLabel) {
      const detail = document.createElement("small");
      detail.id = row.id + "-reason";
      detail.textContent = action.target.dataset.selectionLabel;
      descriptions.push(detail.id);
      row.append(detail);
    }
    if (descriptions.length) row.setAttribute("aria-describedby",descriptions.join(" "));
    if (!reasonId) row.onclick = () => {
      const index = runnable.indexOf(action);
      select(index);
      choose(index);
    };
    return row;
  }
  function section(scope) {
    const group = document.createElement("div"), heading = document.createElement("h3");
    heading.id = "command-group-" + scope.toLowerCase().replaceAll(" ","-");
    heading.textContent = scope;
    group.setAttribute("role","group");
    group.setAttribute("aria-labelledby",heading.id);
    group.append(heading);
    return group;
  }
  const commandsOnly=by("commandsOnly"), shortcutCount=by("shortcutCount");
  commandsOnly.onclick=()=>{
    commandsOnly.setAttribute("aria-pressed",String(commandsOnly.getAttribute("aria-pressed")!=="true"));
    render();
    input.focus();
  };
  function render(keepSelection = false) {
    const previous = keepSelection && runnable[selected];
    // Resolve previous command names before matching aliases shared with Jump or other reports.
    const entered=shortcutQuery(input.value).replace(/(?:…|\.{3})$/,"");
    const phrase = entered
      .replace(/^report\s+conversation$/,"report a bug")
      .replace(/^search\s+(?:all\s+)?(?:conversations|chats)$/,"search messages")
      .replace(/^search (?:this )?(?:conversation|chat)$/,"find in this conversation")
      .replace(/^switch to (light|dark|system)$/,"$1 theme")
      .replace(/^show archived(?: chats)?$/,"browse archived chats")
      .replace(/^move (?:the )?files panel$/,"files placement")
      .replace(/^files$/,"file browser");
    const chatSearch=entered.startsWith("search ") && (phrase==="search messages" || phrase==="find in this conversation");
    const ambiguousFailure=phrase==="failed";
    const scopeChoice=/^read[ -]only$/.test(phrase);
    const terms = phrase ? phrase.split(/\s+/) : [];
    CSS.highlights.set("action-match",new Highlight());
    const blocked = new Map();
    const direct = [], related = [];
    const request=requestedAction();
    if (request==="sidePageFindOpen") direct.push({target:by("sidePageFindOpen"),label:"Find on page",shortcut:"Ctrl+F",section:"Files and tools"});
    for (const action of actions) {
      // Only index static command names. Preview text may contain unrelated instructions.
      const label = searchLabel(action).toLowerCase();
      if (request) {
        if (actionId(action)!==request) continue;
        const reason=unavailable(action);
        if (reason) blocked.set(reason,[action]);
        else direct.push(action);
        continue;
      }
      if (ambiguousFailure && !["failedCommands","failedCalls"].includes(action.id)) continue;
      if (ambiguousFailure || scopeChoice || chatSearch && ["sideFilterToggle","findInConversation"].includes(actionId(action))) {
        if (scopeChoice && !["startAsk","sideLabel","actPermissions"].includes(actionId(action))) continue;
        const reason=unavailable(action);
        if (!reason) direct.push(action);
        else {
          if (!blocked.has(reason)) blocked.set(reason,[]);
          blocked.get(reason).push(action);
        }
        continue;
      }
      const visible = label + " " + shortcutQuery(shortcutText(action))+
        (action.target.id==="sideLabel" ? " turn on turn off switch on switch off side question" : "");
      // Include the menu wording when the palette adds context to a short label.
      const menuText = action.target.matches(".workbench-menu button") ?
        (action.target.querySelector(".action-label") || action.target).textContent : "";
      const text = visible + " " + action.aliases + " " + action.scope.toLowerCase() + " " +
        (menuText+" "+(action.target.getAttribute("aria-label") || "")).toLowerCase();
      const matches=(target,term)=>target.includes(term) || /^(projects|folders|files|chats|messages|commands|tabs)$/.test(term) && target.includes(term.slice(0,-1));
      if (!terms.every(term => matches(text,term) && matchesChord(term,shortcutText(action))) || terms.length===1 && isArrow(terms[0]) &&
          !text.split(/\W+/).includes(terms[0])) continue;
      const reason = unavailable(action);
      if (reason) {
        if (!blocked.has(reason)) blocked.set(reason,[]);
        blocked.get(reason).push(action);
      } else if (terms.every(term => matches(visible,term)) ||
          action.id==="failedCommands" && /^(errors?|logs?)$/.test(phrase)) direct.push(action);
      else related.push(action);
    }
    if (phrase && (!request || phrase==="ctrl+f")) {
      const shortcutTerms=terms.filter(term=>!["shortcut","shortcuts","hotkey"].includes(term));
      for (const [i,[name,keys,where]] of shortcutRows().entries()) {
        if (!matchesBinding(shortcutTerms.length ? shortcutTerms : terms,name,keys,where)) continue;
        const existing=actions.find(action=>actionName(action)===name && shortcutText(action)===keys);
        if (existing && (direct.includes(existing) || related.includes(existing) || unavailable(existing))) continue;
        direct.push({id:"binding-"+i,target:by("shortcutDialog"),label:name+" · "+where+" · View shortcut",shortcut:keys,lookup:name+" "+where});
      }
    }
    function rank(action) {
      const label = actionName(action).toLowerCase();
      if (request && actionId(action)===request) return -3;
      if (chatSearch && ["sideFilterToggle","findInConversation"].includes(actionId(action))) return label===phrase ? -2 : -1;
      if (action.id==="toggleSidebar" && /^(sidebar|navigation panel)$/.test(phrase)) return -1;
      if (action.id==="copyLatest" && phrase==="copy reply") return -1;
      if (action.id==="failedCommands" && /^(errors?|logs?)$/.test(phrase)) return -1;
      if (action.id==="browseArchive" && /^archived?$/.test(phrase)) return -1;
      if (action.id==="browseProjects" && /^projects?$/.test(phrase)) return -1;
      if (action.id==="pinCurrent" && /^(un)?pin$/.test(phrase)) return -1;
      if (action.id==="findDraft" && phrase==="find in draft") return -1;
      if (actionId(action)==="sideFilterToggle" && phrase==="search") return -1;
      if (action.id==="startAct" && /^(?:switch to )?act$/.test(phrase)) return -1;
      if (action.lookup) {
        if (isArrow(phrase)) return 0;
        const heading=label.split(" · ")[0].split(/\W+/);
        const explicit=/[+]|shortcut|hotkey/.test(phrase);
        const title=terms.every(term=>heading.includes(term) || /^(shortcuts?|hotkey)$/.test(term));
        return (explicit ? -1 : 4)+(title ? 0 : 1);
      }
      return label === phrase ? 0 : label.startsWith(phrase) ? 1 : 2;
    }
    // Flatten in display order so arrow keys and Enter always follow the visible results.
    const shortcuts=direct.filter(item=>item.lookup).length;
    const executable=direct.length+related.length-shortcuts;
    commandsOnly.hidden=!shortcuts || !executable;
    const hideHelp=!commandsOnly.hidden && commandsOnly.getAttribute("aria-pressed")==="true";
    commandsOnly.textContent=hideHelp ? "Show shortcuts" : "Actions only";
    shortcutCount.hidden=!shortcuts;
    shortcutCount.textContent=shortcuts+(shortcuts===1 ? " shortcut" : " shortcuts")+(hideHelp ? " hidden" : "");
    const ranked = direct.filter(action=>!hideHelp || !action.lookup).sort((a,b)=>rank(a)-rank(b)).concat(related);
    const destination = action => action.setting ? "Settings" : action.section==="Files and tools" ? "Panel" :
      action.section || "Keyboard shortcuts";
    const combined=phrase && ranked.length>1 && destination(ranked[0])===destination(ranked[1]);
    const sections = combined ? Object.groupBy(ranked,destination) :
      phrase ? {"Best match":ranked.slice(0,1), ...Object.groupBy(ranked.slice(1),destination)}
                            : Object.groupBy(direct, action => action.section);
    runnable = Object.values(sections).flat();
    list.replaceChildren(...Object.entries(sections).filter(([,items])=>items.length).map(([scope,items]) => {
      const group = section(scope);
      if (phrase) group.firstElementChild.append(" · "+(scope==="Best match" ? destination(items[0]) : items.length));
      group.append(...items.map(action => commandOption(action,terms)));
      if (combined && items[0]===ranked[0]) {
        const first=group.querySelector('[role="option"]');
        first.dataset.best="Best match";
        first.setAttribute("aria-description",first.dataset.best);
        const best=document.createElement("span");
        best.className="command-best";
        best.setAttribute("aria-hidden","true");
        best.textContent=first.dataset.best;
        first.querySelector("span[id]").append(best);
      }
      return group;
    }));
    const reasons = [];
    if (blocked.size) {
      const group = section("Unavailable");
      for (const [reason,items] of blocked) {
        const detail = document.createElement("p");
        detail.className = "command-prerequisite";
        detail.id = "command-requirement-" + actionId(items[0]);
        detail.textContent = reason;
        reasons.push(detail.id);
        group.append(detail,...items.map(action => commandOption(action,terms,detail.id)));
      }
      list.append(group);
    }
    if (!runnable.length && reasons.length) input.setAttribute("aria-describedby",reasons.join(" "));
    else input.removeAttribute("aria-describedby");
    if (!keepSelection) list.scrollTop = 0;
    const empty=!runnable.length && !blocked.size;
    by("commandStatus").textContent=ambiguousFailure ? "Choose inference calls or terminal commands." : scopeChoice ? "Choose how long read-only access should last." : empty ? "No matching actions." : "";
    by("actionCount").textContent=runnable.length ? executable+(executable===1 ? " action" : " actions") : "";
    const jump=by("jumpFromActions"), term=input.value.trim();
    jump.hidden=!term || !empty;
    if (!jump.hidden) {
      jump.replaceChildren(sidebarGlyph("icon-search"),"Find “"+term+"” in chats and projects");
      jump.onclick=()=>{
        by("commandPalette").close();
        by("workspaceJump").click();
        const field=by("workspaceJumpInput");
        field.value=term;
        field.dispatchEvent(new Event("input"));
      };
    }
    if (!runnable.length && !blocked.size && terms.length && terms.every(term=>/^[a-z]{1,24}$/.test(term))) {
      // Only offer a single insertion, deletion, substitution or transposition.
      const close=(phrase,word)=>{
        const i=[...phrase].findIndex((c,j)=>word[j]!==c);
        if (i<0) return word.length===phrase.length+1;
        const a=phrase.slice(i), b=word.slice(i);
        return a.slice(1)===b || b.slice(1)===a || a.slice(1)===b.slice(1) ||
          a[0]===b[1] && a[1]===b[0] && a.slice(2)===b.slice(2);
      };
      const suggest=action=>{
        const words=searchLabel(action).toLowerCase().split(/\W+/);
        const missing=terms.filter(term=>!words.includes(term));
        return missing.length===1 && missing[0].length>=4 && words.some(word=>close(missing[0],word) ||
          word.endsWith("s") && close(missing[0],word.slice(0,-1)));
      };
      for (const action of actions.filter(suggest).slice(0,3)) {
        const button=document.createElement("button");
        button.type="button";
        button.textContent=actionName(action);
        button.onclick=()=>{input.value=searchLabel(action);render();input.focus();};
        by("commandStatus").append(" ",button);
      }
    }
    if (!keepSelection) list.scrollTop=0;
    fitRows(list,'[role="option"]');
    select(runnable.includes(previous) ? runnable.indexOf(previous) : runnable.length && !scopeChoice && !ambiguousFailure ? 0 : -1);
    showScrollEdges(list);
  }
  const observer = new MutationObserver(() => { if (dialog.open) render(true); });
  for (const {target} of actions) observer.observe(target,{attributes:true,attributeFilter:["hidden","disabled","data-unavailable-reason","data-selection-label"]});
  observer.observe(by("cancel"),{attributes:true,attributeFilter:["disabled"]});
  input.oninput = () => render();
  input.onkeydown = event => {
    if (event.isComposing || !runnable.length) return;
    if (event.key === "ArrowDown") select(Math.min(runnable.length-1,selected+1));
    else if (event.key === "ArrowUp") select(Math.max(0,selected-1));
    else if (event.key === "Enter") choose(selected);
    else return;
    event.preventDefault();
  };
  let cursor;
  function open() {
    if (document.querySelector("dialog[open]")) return;
    const selection=getSelection();
    quoteSelection=by("chat").contains(selection.anchorNode) && by("chat").contains(selection.focusNode) ? selection.toString().trim() : "";
    cursor={from:by("prompt").selectionStart,to:by("prompt").selectionEnd};
    commandsOnly.setAttribute("aria-pressed","false");
    input.value = "";
    localContext=document.activeElement.closest("#sideBrowserPane") ? "Browser page" :
      by("expandPrompt").getAttribute("aria-expanded")==="true" ? "Expanded prompt editor" : "Transcript · prompt editor collapsed";
    dialog.showModal();
    render();
    input.focus();
  }
  by("openCommandPalette").onclick = open;
  document.addEventListener("keydown",event => {
    if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey || event.isComposing ||
        event.key.toLowerCase() !== "p") return;
    event.preventDefault();
    open();
  });
})();
