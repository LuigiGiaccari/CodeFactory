import { callsCsv, usageMarkdown } from "./usage-summary.mjs";
import { contextPanel, queuedAttachmentPanels } from "./context-panel.mjs";
import { basename, relative } from "node:path";
import { createHash, randomUUID } from "node:crypto";

export function createChatHost(api) {
  let engine, engineScope;
  let workspace;
  let busy;
  let sessionId, activeJobSession, activeUsageSession;
  let firstDraft=false;
  const gitReviewEvidence=new Map();
  let gitReviewPlan;
  const reviewedHunks=new Map();
  // Improving a New draft can create a metered session before its first turn.
  // Keep that draft reachable when another conversation becomes selected.
  let promptDrafts = {...api.promptDrafts};
  let draftPermissions, displayedDraftPermissions;
  let responseDetail = "compact";
  const detailFor=message=>["compact","default","detailed"].includes(message.detailOverride) ? message.detailOverride : responseDetail;
  let draftCustomizations;
  let followups = true, eligibleTurn, suggestionRequest;
  let connectionTest;
  let removalTicket;
  const removedNotes=new Map();
  let conversationKey=randomUUID();
  let checkPreview;
  let baseWorkspace, tree, mode = "act", importFile;
  const reportsByChat=new Map();
  let reportPath, reportId, issuePreview, issueUrl, draftIssueRepository, uncertainSubmission;
  let pending = Promise.resolve();
  let treePreviewRevision = 0;
  let runRequested = false;
  let steering = [], settledOutcome, acceptsSteering = false;
  let cleanupTimer;
  let scheduleTimer, offeredSchedule, scheduleRead = 0;
  const scheduledTrigger = Symbol("scheduled occurrence");
  const desktopContinuation = Symbol("desktop continuation");
  let runningTurn;
  let restartReview, restartOrigin, restartTrail = [];
  const lifetime=new AbortController();
  const usageReads=new Set(["copyUsageSummary","saveUsageSummary","getRequestInsights","exportInferenceCalls"]);
  const concurrentActions=new Set(["jobList","jobCancel","inbox","sendMessage","getSchedule","cancelSchedule","createSchedule","editSchedule","runDueFollowup",
    "memory","memoryPreview","memoryOpenFile","memoryRemove","memoryRestore","memorySource","memorySave","memorySetting","lessonList","lessonCorrect","lessonForget"]);
  const post = (type, data = {}) => api.post({ type, ...data });
  const openQueueFiles=queuedAttachmentPanels(api,getEngine);
  const pendingQueueFiles=new Map();
  function queuePanel(id,scope) {
    const prefix=locationKey()+".";
    if (!scope || scope!==prefix+(sessionId || activeUsageSession))
      throw Error("The conversation changed. Reopen its follow-up queue.");
    return openQueueFiles(scope,workspace,id);
  }
  const contextQueryError = (message,error) => post("contextResults",{request:message.request,items:[],error});
  function onUsageChanged({sessionId:owner,cost}) {
    if (lifetime.signal.aborted) return;
    activeUsageSession=owner;
    if (cost) post("cost",{cost});
    post("usageChanged",{conversationKey,queueFileScope:locationKey()+"."+owner});
  }
  const approveBudget = pause => api.confirmAction("Raise the conversation budget and continue?",
    pause.display+"\n\nCurrent threshold: "+pause.currency+" "+pause.amount+
    "\nNew threshold: "+pause.currency+" "+pause.next+"\nConfirm to resume this request.");
  function armSchedule(item, retryDelay=0) {
    clearTimeout(scheduleTimer);
    offeredSchedule = undefined;
    if (!item || item.heldForReview || item.paused || lifetime.signal.aborted) return;
    const key = conversationKey;
    const tick = () => {
      if (key !== conversationKey || lifetime.signal.aborted) return;
      if (runRequested || Date.now() < item.nextAt) return armSchedule(item,1000);
      // Only the renderer can see a foreground submission in transit to this
      // host. Let it reserve its composer before starting a scheduled turn.
      armSchedule(item,5000);
      offeredSchedule = {key,item};
      post("scheduleDue",{conversationKey:key,id:item.id});
    };
    scheduleTimer = setTimeout(tick,Math.min(2147483647,Math.max(retryDelay,item.nextAt-Date.now())));
    scheduleTimer.unref?.();
  }
  async function showSchedule(instance,retryDelay=0) {
    const key = conversationKey;
    const request = ++scheduleRead;
    const item = sessionId ? await instance.scheduledFollowup?.({workspace,sessionId}) : null;
    if (request !== scheduleRead || key !== conversationKey || lifetime.signal.aborted) return;
    armSchedule(item,retryDelay);
    post("scheduleState",{conversationKey:key,item:item ?? null});
  }
  async function refreshProviderBudget(instance,force=false) {
    if (!instance?.providerBudget) return;
    const budget = await instance.providerBudget({force,signal:lifetime.signal});
    if (!lifetime.signal.aborted && engine === instance) post("providerBudget",{budget});
  }
  async function showIssuePreview(instance,attachmentMode=false) {
    if (api.manualReportIssues === false) return;
    issuePreview = {...await instance.prepareIssue({reportId,attachmentMode}),conversationKey};
    const {repository,title,body,previewId,attachments=[]} = issuePreview;
    post("issuePreview",{repository,title,body,previewId,conversationKey,uncertain:uncertainSubmission,
      attachments:attachments.map(({name,bytes})=>({name,bytes})),attachmentAction:api.issueAttachmentAction});
  }
  async function reportFailedTurn(instance, error, id, key) {
    try {
      const failure = {type:error.name === "ProviderError" ? "provider" : "failed", httpStatus:error.status};
      const result = await instance.fileTurnFailure?.({workspace,sessionId:id,failure});
      if (result && !lifetime.signal.aborted && conversationKey === key) {
        issueUrl = result.url;
        post("automaticIssue",{url:issueUrl});
      }
    } catch (problem) {
      if (!lifetime.signal.aborted && conversationKey === key) post("automaticIssue",{error:problem.message});
    }
  }
  const context=contextPanel(api,getEngine,post);
  let routingEngine, imageRoutes;
  let estimation;
  async function estimateDraft(message) {
    estimation?.abort();
    const controller = new AbortController();
    estimation = controller;
    const key = conversationKey;
    try {
      if (!workspace || typeof message.prompt !== "string" || message.prompt.length > 200000 ||
          (!message.contextOnly && !message.prompt.trim() && !context.hasImage(message.retryAttachments))) return;
      const instance = await getEngine();
      const refs = message.recalled ? [] : context.references(message.retryAttachments);
      const estimate = await instance.estimateContext({workspace,sessionId,mode,prompt:message.prompt.trim(),
        responseDetail:detailFor(message),customizations:draftCustomizations,sideQuestion:message.sideQuestion === true,contextOnly:message.contextOnly === true,
        model:message.model || undefined,profile:message.profile || undefined,attachments:message.recalled ? [] : context.values(message.retryAttachments),
        editorTools:api.editorContext?.tools,listOpenConversations:api.listOpenConversations,signal:controller.signal});
      if (key === conversationKey && !controller.signal.aborted) {
        // Keep local display paths and preview handles out of model requests.
        const breakdown = estimate.breakdown?.map(row=>{
          const ref=refs[row.attachmentIndex];
          return ref ? {...row,attachmentId:ref.id,label:"Attachment "+(row.attachmentIndex+1)+" · "+ref.label} : row;
        });
        post("contextEstimate",{ticket:message.ticket,...estimate,breakdown});
      }
    } catch (error) {
      if (key === conversationKey && !controller.signal.aborted) post("contextEstimate",{ticket:message.ticket,unavailable:true,
        ...(error.modelDirectiveRange && {modelDirectiveRange:error.modelDirectiveRange})});
    }
  }
  function changeConversation(id) {
    removalTicket=undefined;
    draftCustomizations=undefined;
    gitReviewEvidence.clear();
    gitReviewPlan=undefined;
    reviewedHunks.clear();
    clearTimeout(scheduleTimer);
    estimation?.abort();
    suggestionRequest?.controller.abort();
    connectionTest?.controller.abort();
    eligibleTurn = undefined;
    followups = true;
    sessionId = id;
    firstDraft=false;
    draftPermissions = undefined;
    displayedDraftPermissions = undefined;
    conversationKey = randomUUID();
    mode = "act";
    importFile = undefined;
    restartReview = undefined;
    restartOrigin = undefined;
    restartTrail = [];
    context.invalidateSelection();
    reportPath = reportId = issuePreview = issueUrl = draftIssueRepository = uncertainSubmission = undefined;
    post("clear");
  }
  async function getEngine() {
    const scope = api.getEngineScope?.();
    if (!engine || scope !== engineScope) {
      try {
        const instance = await api.createEngine({profilePath:(await api.getProfile()) || undefined, scope});
        if (scope === api.getEngineScope?.()) {
          engine = instance;
          engineScope = scope;
        }
        return instance;
      } catch (error) {
        if (error.code === "ENOENT")
          throw Error("Choose a provider profile (.json) to start a conversation.");
        throw error;
      }
    }
    return engine;
  }
  async function permissionsFor(instance) {
    const saved=!sessionId && !workspace && !draftPermissions ? api.getSetupPermissions?.(locationKey()) : undefined;
    const state = await instance.actPermissions({workspace,sessionId,draftPermissions:saved ?? undefined});
    if (sessionId) return state;
    if (saved) draftPermissions=state.current;
    displayedDraftPermissions = draftPermissions ?? state.current;
    return {...state,current:displayedDraftPermissions,inheritsDefaults:!draftPermissions};
  }
  async function permissionsForNewTurn(instance) {
    if (sessionId || draftPermissions || !displayedDraftPermissions) return draftPermissions;
    const {defaults} = await instance.actPermissions({workspace});
    // Honor revocations by another window without granting extra access that
    // this draft has never shown. Saved conversations have their own snapshot.
    return Object.fromEntries(Object.entries(displayedDraftPermissions).map(([key,on])=>[key,on && defaults[key]]));
  }
  function locationKey() {
    return createHash("sha256").update(api.getWorkspaceIdentity?.(workspace) || workspace || "").digest("hex");
  }
  async function rememberPromptDraft(id) {
    const key = locationKey();
    if (promptDrafts[key] === id) return;
    const next = {...promptDrafts};
    if (id) next[key] = id;
    else delete next[key];
    await api.savePromptDrafts?.(next);
    promptDrafts = next;
  }
  async function showLocation(adoptNewDraft,firstWorkspace) {
    baseWorkspace = await api.getWorkspace();
    workspace = tree?.workspace || baseWorkspace;
    const workspaceKey = locationKey();
    const draftKey=workspaceKey+"."+(sessionId || "new");
    const adoptFrom=adoptNewDraft ? workspaceKey+".new" : undefined;
    if (!sessionId && api.getNewDraftMode) {
      const saved = api.getNewDraftMode(workspace);
      const setup = firstWorkspace && api.getNewDraftMode(undefined);
      mode = ["ask","plan"].includes(saved || setup) ? saved || setup : "act";
      if (setup) {
        if (!saved) await api.setNewDraftMode(workspace,mode);
        await api.setNewDraftMode(undefined,undefined);
      }
    }
    const savedComposer=await context.selectDraft(draftKey,adoptFrom,firstWorkspace,workspace);
    post("location", { workspace: workspace ? basename(workspace) : "No workspace", workspaceKey, draftKey, conversationKey, adoptFrom, firstWorkspace, savedComposer });
    context.report();
  }
  async function refresh(adoptNewDraft=false, firstWorkspace=false, resumed) {
    await showLocation(adoptNewDraft,firstWorkspace);
    const instance = await getEngine();
    // History renders before ready. Give it the saved detail without making
    // a preference read error hide the conversation.
    try { responseDetail = await instance.responseDetail?.({workspace}) ?? "compact"; }
    finally { if (resumed) post("resumed",{...resumed,responseDetail}); }
    const records = workspace ? await instance.sessions(workspace,sessionId) : [];
    firstDraft=records.some(record=>record.sessionId===sessionId && record.firstDraft);
    const sessions = records.filter(record=>!record.promptDraft);
    const hidden = records.some(record=>record.promptDraft && record.sessionId===sessionId);
    if (hidden) await rememberPromptDraft(sessionId);
    else if (sessionId && promptDrafts[locationKey()] === sessionId) await rememberPromptDraft(undefined);
    const newDraftSessionId = promptDrafts[locationKey()];
    const models = instance.models(), presets = instance.presets?.() || [];
    if (routingEngine !== instance) {
      // Route locally so aliases, virtual models and profile pools match the actual send.
      const admitsImages = selection => instance.canRouteImages?.(selection);
      imageRoutes = {models:models.filter(model => admitsImages({model})),
        profiles:["",...presets].filter(profile => admitsImages({profile:profile || undefined}))};
      routingEngine = instance;
    }
    if (sessionId) followups = await instance.followupPreference?.({workspace,sessionId}) !== false;
    const savedTabTextDrafts=[];
    post("ready", {
      canEditConversationBudget:Boolean(workspace),
      hasProviderBudget: Boolean(instance.providerBudget),
      models, imageRoutes, responseDetail,
      conversationModel:sessionId ? await instance.conversationModel?.({workspace,sessionId}) : undefined,
      customizations:draftCustomizations ?? await instance.customizationSelection?.({workspace,sessionId}),
      canChooseCustomizations:Boolean(workspace && instance.customizationCatalog),
      selectedPreset:await instance.routingPreset?.({workspace}) ?? "",
      attachmentDrafts: await context.attachmentDrafts(sessions,id=>savedTabTextDrafts.push(id)),
      savedTabTextDrafts,
      newDraftSessionId,
      modelCatalog: instance.modelCatalog(),
      favoriteModels: await instance.favoriteModels({workspace}).catch(() => []),
      actPermissions: await permissionsFor(instance),
      presets,
      defaultRoutingProfile:instance.defaultRoutingProfile,
      presetLabels: instance.presetLabels?.(),
      sessions,
      sessionId:hidden ? undefined : sessionId,
      hasJobSession:!!sessionId,
      conversationKey,
      followups,
      suggestionReplyIndex:eligibleTurn,
      savedFollowup:sessionId && Number.isSafeInteger(eligibleTurn)
        ? await instance.savedFollowup?.({workspace,sessionId,replyIndex:eligibleTurn}) : undefined,
      editorContext:!!api.editorContext,
    });
    void refreshProviderBudget(instance);
    await postState(instance);
    await showSchedule(instance);
    if (instance.conversationCost)
      post("cost", { cost: await instance.conversationCost({ workspace, sessionId, includeModels:true }) });
  }
  async function refreshSession(id) {
    const adoptNewDraft=!sessionId && !!id;
    if (adoptNewDraft && draftCustomizations) {
      const instance=await getEngine();
      if (!await instance.customizationSelection({workspace,sessionId:id}))
        await instance.setCustomizations({workspace,sessionId:id,selection:draftCustomizations});
      draftCustomizations=undefined;
    }
    if (adoptNewDraft) await api.setNewDraftMode?.(workspace,undefined);
    if (adoptNewDraft && !followups) await (await getEngine()).followupPreference({workspace,sessionId:id,enabled:false});
    sessionId=id;
    if (id) draftPermissions=undefined;
    await api.setSelectedSession?.(workspace,id);
    await refresh(adoptNewDraft);
  }
  async function postState(instance,state) {
    state ??= sessionId && instance.sessionState ? await instance.sessionState({workspace,sessionId}) :
      {...(workspace && await instance.draftProjectState?.(workspace)),mode,planPath:null,compactionCount:0};
    mode = state.mode;
    restartOrigin = state.forkedFrom;
    post("workflowState",{conversationKey,sessionId,state,tree:tree?.branch,returnToRestart:restartTrail.at(-1)});
  }
  async function resume(instance,id,focusIndex,focusText,lineage) {
    const page=instance.conversationPage ? await instance.conversationPage({workspace,sessionId:id})
      : {entries:await instance.conversationHistory({workspace,sessionId:id}),before:null};
    let gapBefore;
    if (focusIndex !== undefined) {
      if (!Number.isSafeInteger(focusIndex) || focusIndex < 0) throw Error("Choose a valid message.");
      if (!page.entries.some(entry => entry.index === focusIndex)) {
        const older = await instance.conversationPage({workspace,sessionId:id,before:focusIndex+1,limit:12});
        if (older.entries.at(-1)?.index !== focusIndex || focusIndex >= page.entries[0]?.index)
          throw Error("This message is unavailable. Search again.");
        if (page.before > focusIndex + 1) gapBefore = page.before;
        page.entries = older.entries.concat(page.entries);
        page.before = older.before;
      }
    }
    if (lineage?.sourceTurn && !page.entries.some(entry => entry.index === focusIndex && entry.role === "user"))
      throw Error("The original prompt is unavailable.");
    changeConversation(id);
    restartTrail = lineage?.trail ?? [];
    const latest=page.entries.at(-1);
    if (latest?.role==="assistant" && !latest.sideQuestion) eligibleTurn=latest.index;
    await api.setSelectedSession?.(workspace,id);
    await refresh(false,false,{sessionId:id,history:page.entries,before:page.before,focusIndex,gapBefore,focusText,
      sourceTurn:lineage?.sourceTurn,returnedToRestart:lineage?.returned});
  }
  async function activateWorkspace(firstWorkspace=false, searchHit) {
    const root=await api.getWorkspace();
    const previousWorkspace=workspace;
    workspace=tree?.workspace || root;
    const treeId=!tree && root && await api.getTree?.(root);
    // VS Code keeps the open selection in this host for the panel's lifetime.
    const selectedSession=()=>{
      if (!workspace) return;
      if (api.getSelectedSession) return api.getSelectedSession(workspace);
      if (workspace===previousWorkspace) return sessionId;
    };
    let instance;
    if (treeId || selectedSession() || (workspace && promptDrafts[locationKey()])) {
      try { instance=await getEngine(); }
      catch (error) {
        // Keep the draft and profile picker available while the provider is offline or missing.
        changeConversation(selectedSession() || (workspace && promptDrafts[locationKey()]));
        await showLocation(false,firstWorkspace);
        throw error;
      }
    }
    if (treeId) {
      tree=(await instance.worktrees({workspace:root})).find(item=>item.id===treeId);
      if (!tree) await api.setTree(root,null);
    }
    workspace=tree?.workspace || root;
    const selected=selectedSession();
    const draftId = workspace && promptDrafts[locationKey()];
    for (const candidate of new Set([selected,draftId])) {
      if (!candidate) continue;
      const record=(await instance.sessions(workspace,candidate)).find(item=>item.sessionId===candidate);
      if (record?.promptDraft) {
        changeConversation(candidate);
        if (selected !== candidate) await api.setSelectedSession?.(workspace,candidate);
        return refresh(false,firstWorkspace);
      }
      if (candidate===draftId) await rememberPromptDraft(undefined);
      if (record && candidate===selected) return resume(instance,selected,searchHit?.focusIndex,searchHit?.focusText,
        selected===sessionId ? {trail:restartTrail} : undefined);
    }
    if (selected) await api.setSelectedSession?.(workspace,undefined);
    if (sessionId) changeConversation(undefined);
    await refresh(false,firstWorkspace);
  }
  async function selectTree(next) {
    await api.setTree?.(baseWorkspace,next?.id || null);
    tree=next;
    changeConversation(undefined);
    await activateWorkspace();
  }
  async function dispatch(message) {
    try {
      if (message.type==="adoptSavedTabComposer") return await context.finishRestore(message.draftKey,message.id);
      if (message.type==="firstDraftVisibility") {
        if (firstDraft && message.conversationKey===conversationKey && typeof message.visible==="boolean")
          await api.setFirstDraftVisibility?.(workspace,sessionId,message.visible);
        return;
      }
      if (await context.handle(message,workspace)) return;
      if (message.type === "setup") {
        const selected = await api.chooseProfile();
        if (!selected) return;
        engine = selected.engine;
        engineScope = api.getEngineScope?.();
        changeConversation(undefined);
        await activateWorkspace();
      } else if (message.type === "addProjectFolder") {
        await api.addProjectFolder?.(message.id);
      } else if (["chooseWorkspace","openProject","openSidebarConversation","createProject","reconnectProjectFolder","removeProjectFolder","undoProjectFolderRemoval"].includes(message.type)) {
        const firstWorkspace = !baseWorkspace;
        const setupKey = firstWorkspace && locationKey();
        if (message.workspaceKey && message.workspaceKey !== locationKey()) return;
        const changed = message.type === "chooseWorkspace" ? await api.chooseWorkspace(message.recent,message.standaloneProjectId) :
          await api.chooseProject?.(message);
        if (!changed) return;
        const adoptedPermissions = firstWorkspace && await api.getWorkspace() ? draftPermissions : undefined;
        tree=undefined;
        changeConversation(undefined);
        draftPermissions=adoptedPermissions;
        await activateWorkspace(firstWorkspace,message.sessionId && ["openProject","openSidebarConversation"].includes(message.type) ? message : undefined);
        if (workspace && !sessionId && draftPermissions) {
          const result = await (await getEngine()).setActPermissions({workspace,scope:"conversation",permissions:draftPermissions,draftMode:mode});
          await refreshSession(result.draftSessionId);
        }
        if (adoptedPermissions) await api.setSetupPermissions?.(setupKey,undefined);
      } else if (message.type === "ready") {
        await activateWorkspace(false,message);
        if (!cleanupTimer) {
          const collect=async ()=>{
            cleanupTimer=setTimeout(collect,24*60*60*1000);
            cleanupTimer.unref?.();
            try {
              const openWorkspaces=[baseWorkspace,workspace,...(api.openWorkspaces?.() || [])].filter(Boolean);
              await engine?.cleanupWorktrees?.({openWorkspaces});
            } catch { /* Maintenance can retry when a repository or Git becomes available. */ }
          };
          cleanupTimer=setTimeout(collect,5*60*1000);
          cleanupTimer.unref?.();
        }
      } else if (message.type === "setRoutingPreset") {
        if (message.conversationKey !== conversationKey) return;
        const instance = await getEngine();
        let preset = message.previousPreset, error;
        try {
          if (api.canManageProfile && !api.canManageProfile()) throw Error("Open a trusted CodeFactory window to change routing presets.");
          if (typeof message.preset !== "string") throw Error("Choose a routing preset.");
          preset = await instance.routingPreset({workspace,preset:message.preset,previousPreset:message.previousPreset});
        } catch (problem) {
          error = problem.message;
          preset = await instance.routingPreset({workspace}).catch(()=>preset);
        }
        post("routingPreset",{conversationKey,preset,presets:instance.presets(),error});
      } else if (["getAdoSettings","saveAdoSettings","removeAdoConnection","testAdoConnection"].includes(message.type)) {
        if (message.conversationKey !== conversationKey || api.canManageProfile?.() !== true || lifetime.signal.aborted)
          throw Error("Open Azure DevOps settings in the current trusted conversation.");
        const instance = await getEngine();
        const {ticket,entry,name}=message;
        const saved = message.type === "saveAdoSettings" || message.type === "removeAdoConnection";
        const rows = saved ? await instance.saveAdoConnection({workspace,entry,remove:message.type==="removeAdoConnection"}) :
          await instance.adoConnections({workspace});
        const test = message.type === "testAdoConnection" && await instance.testAdoConnection({workspace,name,signal:lifetime.signal});
        post("adoSettings",{conversationKey,ticket,rows,test,saved});
      } else if (["getRouterSettings","saveRouterSettings","setSuggestionModel"].includes(message.type)) {
        if (message.conversationKey !== conversationKey) throw Error("Reopen router settings in the current conversation.");
        const instance = await getEngine();
        if (lifetime.signal.aborted || api.canManageProfile?.() !== true) throw Error("Open a trusted CodeFactory window to manage router settings.");
        const {profile,priority,previousPriority,ticket} = message;
        if (message.type === "setSuggestionModel")
          await instance.suggestionModel({workspace,model:message.model,previousModel:message.previousModel});
        const settings = message.type === "saveRouterSettings" ? await instance.saveRouterPriority({workspace,profile,priority,previousPriority,
          ...(message.subagentPriority !== undefined && {subagentPriority:message.subagentPriority,previousSubagentPriority:message.previousSubagentPriority})}) :
          await instance.routerSettings({workspace});
        post("routerSettings",{conversationKey,ticket,...settings,
          ...(instance.suggestionModel && {suggestionModel:await instance.suggestionModel({workspace}),
            profileSuggestionModel:instance.profileSuggestionModel?.()})});
      } else if (["getMcpSettings","saveMcpServer","setMcpServerEnabled"].includes(message.type)) {
        if (message.conversationKey !== conversationKey) throw Error("Reopen MCP servers in the current conversation.");
        const instance = await getEngine();
        if (lifetime.signal.aborted || api.canManageProfile?.() !== true) throw Error("Open a trusted CodeFactory window to manage MCP servers.");
        const {revision, originalName, server, name, enabled} = message;
        let settings;
        if (message.type === "saveMcpServer") settings = await instance.saveMcpServer({revision, originalName, server});
        else if (message.type === "setMcpServerEnabled") settings = await instance.setMcpServerEnabled({revision, name, enabled});
        else settings = await instance.mcpSettings();
        post("mcpSettings",{conversationKey,ticket:message.ticket,...settings});
      } else if (message.type === "getActPermissions" || message.type === "setActPermissions") {
        if (message.conversationKey !== conversationKey) throw Error("Reopen permissions in the current conversation.");
        const instance = await getEngine();
        if (message.type === "setActPermissions") {
          let {scope, permissions, previousPermissions} = message;
          if (scope === "defaults" && api.canManageProfile && !api.canManageProfile())
            throw Error("Open a trusted CodeFactory window to change default permissions.");
          const unsaved = !sessionId && scope === "conversation";
          const current = unsaved && (draftPermissions ?? (await instance.actPermissions({workspace})).current);
          // Legacy draft controls omit actions they cannot display. Carry the
          // draft's values forward and still check any explicit prior values.
          if (current && permissions) for (const key of ["web","conversations"]) {
            if (Object.hasOwn(permissions,key)) continue;
            permissions = {...permissions,[key]:current[key]};
            if (previousPermissions) previousPermissions = {[key]:current[key],...previousPermissions};
          }
          if (current && previousPermissions &&
              Object.keys(current).some(key => current[key] !== previousPermissions[key]))
            throw Error("Conversation permissions changed. Reopen permissions to see the current settings.");
          const result = await instance.setActPermissions({workspace,sessionId,scope,permissions,
            previousPermissions:unsaved && draftPermissions ? undefined : previousPermissions,
            draftMode:unsaved && workspace ? mode : undefined,draftModel:message.draftModel});
          if (result.draftSessionId) await refreshSession(result.draftSessionId);
          else if (unsaved) {
            if (!workspace) await api.setSetupPermissions?.(locationKey(),result.current);
            draftPermissions = result.current;
          }
        }
        post("actPermissions",{conversationKey,ticket:message.ticket,...await permissionsFor(instance)});
      } else if (message.type === "setConversationModel") {
        if (!sessionId || message.conversationKey !== conversationKey) return;
        const instance = await getEngine();
        let model, error;
        try {
          model = await instance.conversationModel({workspace,sessionId,model:message.model,onlyIfUnset:message.onlyIfUnset === true});
        } catch (problem) {
          error = problem.message;
          model = await instance.conversationModel({workspace,sessionId});
        }
        post("conversationModel",{conversationKey,model,ticket:message.ticket,error});
      } else if (message.type === "getModelFavorites" || message.type === "setModelFavorite") {
        const instance = await getEngine();
        const favoriteModels = message.type === "getModelFavorites" ? await instance.favoriteModels({workspace}) :
          await instance.setModelFavorite({workspace, id:message.id, favorite:message.favorite});
        post("modelFavorites", {favoriteModels});
      } else if (message.type === "subagentConversation") {
        const key = message.conversationKey, owner = sessionId, root = workspace;
        if (key !== conversationKey || !owner) return;
        try {
          const messages = await (await getEngine()).subagentConversation({workspace:root,sessionId:owner,start:message.start,id:message.id});
          post("subagentConversation",{conversationKey:key,id:message.id,messages});
        } catch {
          post("subagentConversation",{conversationKey:key,id:message.id,error:"Could not load this conversation. Reopen it to try again."});
        }
      } else if (message.type === "promptHistory" || message.type === "promptExchange") {
        const key=conversationKey, scope={workspace,sessionId,before:message.before,index:message.index,replyQuery:message.replyQuery,
          ...(message.across===true && {across:true}),
          ...(message.wholeWord===true && {wholeWord:true}),...(message.allWords===true && {allWords:true}),...(message.includeIndex===true && {includeIndex:true})};
        if (!sessionId || message.conversationKey!==key) return;
        const result={conversationKey:key,ticket:message.ticket};
        try {
          Object.assign(result,await (await getEngine())[message.type](scope));
        } catch (error) {
          result.error=(message.type==="promptExchange" ? "Could not load the exchange. " : "Could not load previous prompts. ")+error.message;
        }
        if (key===conversationKey) post(message.type,result);
      } else if (message.type === "historyPage") {
        const key=conversationKey, scope={workspace,sessionId,before:message.before};
        if (message.conversationKey!==undefined && message.conversationKey!==key) return;
        try {
          const instance=await getEngine();
          let page=await instance.conversationPage(scope);
          // A single large message can hit the byte limit before the reading
          // position. End the bounded page at that message in this case.
          const index=message.readingIndex;
          if (Number.isSafeInteger(index) && index>=0 && page.before!=null && page.before>index)
            page=await instance.conversationPage({...scope,before:index+1});
          if (key===conversationKey) post("historyPage",{...page,conversationKey:key,prepend:message.before!=null,gapAfter:message.gapAfter,
            ...(Number.isSafeInteger(index) && {readingIndex:index})});
        } catch (error) {
          if (key===conversationKey) post("historyPageError",{conversationKey:key,message:"Could not load earlier messages. "+error.message});
        }
      } else if (message.type === "openRestartOrigin" || message.type === "returnToRestart") {
        if (!sessionId || message.conversationKey !== conversationKey || message.workspaceKey !== locationKey()) return;
        const instance = await getEngine();
        const isOrigin = message.type === "openRestartOrigin";
        const target = isOrigin ? restartOrigin?.sessionId : restartTrail.at(-1);
        const sessions = await instance.sessions(workspace);
        if (!target || target === sessionId || !sessions.some(item => item.sessionId === target)) {
          post("sidebarSessions",{workspaceKey:locationKey(),sessions});
          post("notice",{text:isOrigin ? "The original conversation is unavailable." : "The restarted conversation is unavailable."});
          return;
        }
        if (isOrigin) {
          const {turn} = restartOrigin;
          // Earlier forks recorded the turn number before they stored its raw journal index.
          const index = restartOrigin.index ?? (await instance.restartPoints({workspace,sessionId:target,includeIndices:true}))
            .find(point => point.turn === turn)?.index;
          if (!Number.isSafeInteger(index) || !Number.isSafeInteger(turn) || turn < 1) {
            post("notice",{text:"The original prompt is unavailable."});
            return;
          }
          await resume(instance,target,index,undefined,{sourceTurn:turn,trail:[...restartTrail,sessionId]});
        } else {
          await resume(instance,target,undefined,undefined,{returned:true,trail:restartTrail.slice(0,-1)});
        }
      } else if (message.type === "restartPoints") {
        if (message.conversationKey !== conversationKey) return;
        restartReview=undefined;
        post("restartPoints",{sessionId,restartTicket:message.restartTicket,
          points:await (await getEngine()).restartPoints({workspace,sessionId,includeIndices:true,includeMessages:true})});
      } else if (message.type === "exportRestartLink") {
        if (!sessionId || message.conversationKey !== conversationKey || !api.saveTranscriptLink) return;
        if (!Number.isSafeInteger(message.index) || message.index<0) throw Error("Choose a saved message to export.");
        const markdown=await (await getEngine()).exportConversation({workspace,sessionId,throughIndex:message.index,includeSource:true});
        const link=await api.saveTranscriptLink(markdown);
        post("restartExported",{conversationKey,restartTicket:message.restartTicket,copied:!!link});
      } else if (message.type === "forkLatest") {
        if (!sessionId || message.conversationKey !== conversationKey) return;
        const instance = await getEngine();
        const fork = await instance.forkLatest({workspace,sessionId});
        await resume(instance,fork.sessionId);
      } else if (message.type === "previewRestart") {
        if (message.conversationKey !== conversationKey) return;
        restartReview=undefined;
        const review=await (await getEngine()).previewRestart({workspace,sessionId,turn:message.turn});
        restartReview=review;
        post("restartReview",{...review,restartTicket:message.restartTicket});
      } else if (message.type === "fork") {
        if (message.conversationKey !== conversationKey) return;
        const instance=await getEngine();
        const review=restartReview;
        if (!review || review.turn!==message.turn) throw Error("Review the selected turn first.");
        const selectedPaths=message.selectedPaths;
        if (message.restore) {
          if (message.revision!==review.revision || selectedPaths===undefined && !review.canRestore)
            throw Error("Review the current file changes before restoring.");
          const files=selectedPaths===undefined ? review.files : instance.selectedRestoreFiles(review,selectedPaths);
          await api.checkRestore?.(workspace,files);
        }
        const result=await instance.restart({workspace,sessionId,turn:review.turn,restore:message.restore===true,revision:review.revision,selectedPaths});
        await resume(instance,result.sessionId);
        post("restartDraft",{prompt:result.prompt});
      } else if (["getSchedule","createSchedule","editSchedule","cancelSchedule","runDueFollowup"].includes(message.type)) {
        const key = conversationKey;
        if (!sessionId || message.conversationKey !== key) return;
        const scope = {workspace,sessionId};
        const draftKey=locationKey()+"."+sessionId;
        const home = api.getEngineScope?.();
        let instance;
        try {
          instance = await getEngine();
          if (message.type === "createSchedule") {
            const {prompt,nextAt,remaining,intervalMinutes,model,profile} = message;
            await instance.scheduleFollowup({...scope,prompt,nextAt,remaining,intervalMinutes,model,profile,...(message.cron && {cron:message.cron})});
          } else if (message.type === "editSchedule") {
            const {prompt,nextAt,remaining,intervalMinutes,expected} = message;
            const item=await instance.editScheduledFollowup({...scope,prompt,nextAt,remaining,intervalMinutes,expected,changeRecurringTime:message.changeRecurringTime===true});
            if (key===conversationKey) post("scheduleEdited",{conversationKey:key,expected,item});
          } else if (message.type === "cancelSchedule") {
            await instance.cancelScheduledFollowup({...scope,id:message.id});
          } else if (message.type === "runDueFollowup") {
            await instance.releaseDueFollowup({...scope,expected:message.expected});
          }
          if (message.type!=="getSchedule") api.scheduleChanged?.(home,scope.workspace,scope.sessionId);
          if (message.type==="createSchedule" || message.type==="editSchedule")
            post("scheduleCommitted",{conversationKey:key,draftKey,edit:message.type==="editSchedule",draftRevision:message.draftRevision});
        } catch (error) {
          if (key === conversationKey) post("scheduleError",{conversationKey:key,message:error.message,expected:message.expected});
        }
        if (instance && key === conversationKey) await showSchedule(instance);
      } else if (message.type === "dismissFollowup") {
        if (message.conversationKey!==conversationKey || !sessionId || !Number.isSafeInteger(eligibleTurn) ||
            message.replyIndex!==eligibleTurn) return;
        await (await getEngine()).dismissFollowup({workspace,sessionId,replyIndex:eligibleTurn});
      } else if (message.type === "setFollowups") {
        if (message.conversationKey !== conversationKey || typeof message.enabled !== "boolean") return;
        try {
          if (sessionId) await (await getEngine()).followupPreference({workspace,sessionId,enabled:message.enabled});
          followups = message.enabled;
        } finally {
          post("followupSetting",{conversationKey,enabled:followups});
        }
      } else if (["inbox","sendMessage"].includes(message.type)) {
        const sent=message.type==="sendMessage";
        const key=sent ? message.conversationKey : message.conversationKey ?? conversationKey;
        const scope={workspace,sessionId};
        if (key!==conversationKey || !scope.sessionId) return;
        const instance=await getEngine();
        if (key!==conversationKey || lifetime.signal.aborted) return;
        if (sent) {
          const draftKey=locationKey()+"."+scope.sessionId;
          const delivered=await instance.sendMessage({...scope,to:message.to,text:message.text,replyId:message.replyId});
          post("mailDelivered",{draftKey,delivered,to:message.to,replyId:message.replyId,text:message.text,ticket:message.ticket});
        }
        let result;
        try {
          const page=await instance.inbox({...scope,before:message.before});
          const recipients=(await instance.sessions(scope.workspace)).filter(s=>s.sessionId!==scope.sessionId);
          result={...page,older:!!message.before,recipients};
        } catch (error) {
          if (!sent) throw error;
          // Delivery is committed independently of refreshing the sender's view.
          result={refreshFailed:true};
        }
        if (key===conversationKey) post("inbox",{...result,ticket:message.ticket,sent});
      } else if (message.type==="previewWorkspaceCheck") {
        const key=conversationKey;
        if(key!==message.conversationKey || sessionId) return;
        try {
          const info=await (await getEngine()).workspaceCheckSources(workspace,{preview:true,guide:message.guide,line:message.line});
          if(key!==conversationKey) return;
          const token=randomUUID();
          checkPreview={key,token,workspace,excerpts:info.excerpts};
          post("workspaceCheckPreview",{...info,token,scan:message.scan});
        } catch(error) {
          if(key===conversationKey) post("workspaceCheckPreview",{error:error.message,nearest:error.nearest,scan:message.scan});
        }
      } else if (message.type==="jobEvidence") {
        const key=conversationKey;
        try {
          const result=await (await getEngine()).jobEvidence({workspace,sessionId,id:message.id,compare:message.compare===true});
          if (key===conversationKey) post("jobEvidence",{id:message.id,ticket:message.ticket,...result});
        } catch (error) {if (key===conversationKey) post("jobEvidence",{id:message.id,ticket:message.ticket,error:error.message});}
      } else if (message.type==="checkJobFolder") {
      const root=workspace;
      if (!root || message.conversationKey!==conversationKey) return;
      const check=await (await getEngine()).checkJobFolder({workspace:root,folder:message.folder});
      if (workspace===root && message.conversationKey===conversationKey) post("jobFolderCheck",{...check,ticket:message.ticket});
    } else if (["jobList","jobStart","jobCancel"].includes(message.type)) {
        const monitor=message.monitorTicket!==undefined && message.type!=="jobStart";
        const scope={workspace,sessionId:sessionId || (monitor && activeJobSession)};
        if (monitor && (!scope.sessionId || message.sessionId!==scope.sessionId ||
            message.workspaceKey!==locationKey())) {
          post("jobMonitor",{ticket:message.monitorTicket,stale:true});
          return;
        }
        const instance=await getEngine();
        let id=message.id;
        if (message.type==="jobStart") {
          const job=await instance.startJob({...scope,command:message.command,args:message.args,folder:message.folder,snapshotPath:message.snapshotPath,signal:lifetime.signal,
            approveCommand:proposal=>api.approveCommand?.(proposal,lifetime.signal)});
          id=job.id;
        }
        if (message.type==="jobCancel") await instance.cancelJob({...scope,id});
        const items=await instance.jobs(scope);
        const latestActive=monitor && items.find(item=>["running","starting"].includes(item.state));
        id=items.some(item=>item.id===id)?id:monitor && message.exactJob ? undefined : latestActive?.id || items[0]?.id;
        const output=id && (!monitor || message.includeOutput) ? await instance.jobOutput({...scope,id,
          includeRetainedLog:monitor && message.includeRetainedLog === true}) : null;
        post(monitor?"jobMonitor":"jobs",{ticket:monitor?message.monitorTicket:message.ticket,
          ...scope,items,id,output});
      } else if (message.type === "rules") {
        if (!workspace) throw Error("Choose a workspace to inspect its instructions.");
        const instance = await getEngine();
        const paths = message.path ? [message.path] : undefined;
        const folder=workspace;
        const reply={folder,inspectedPath:message.path || "",rulesTicket:message.rulesTicket};
        try {
          const rules=await instance.effectiveRules({workspace:folder,sessionId,paths,inspect:true});
          if (workspace===folder) post("ruleSources",{...rules,...reply});
        } catch(error) {
          if (workspace===folder) post("ruleSources",{...reply,sources:[],error:error.message});
        }
      } else if (message.type === "setMode") {
        if (message.conversationKey && message.conversationKey !== conversationKey) return;
        if (!["act","ask","plan"].includes(message.mode)) throw Error("Choose a conversation mode.");
        const instance = await getEngine();
        let saved;
        if (sessionId) saved=await instance.setMode({workspace,sessionId,mode:message.mode});
        else await api.setNewDraftMode?.(workspace,message.mode);
        mode=message.mode;
        await postState(instance,saved);
      } else if (message.type === "readPlan" || message.type === "savePlan") {
        if (message.conversationKey!==conversationKey) throw Error("Reopen the plan in its conversation.");
        const instance = await getEngine();
        const text = message.type === "readPlan" ? await instance.readPlan({workspace,sessionId,companion:message.companion})
          : await instance.savePlan({workspace,sessionId,text:message.text,previousText:message.previousText});
        let companions;
        if(!message.companion && text.includes("](plan/") && instance.planCompanions && message.conversationKey===conversationKey) {
          // A failed availability check must never turn a completed plan save into an error.
          companions=await instance.planCompanions({workspace,sessionId}).catch(()=>undefined);
        }
        post("plan",{ticket:message.ticket,text,companions});
      } else if (message.type==="exportInferenceCalls" && api.saveCallReport) {
        const key=message.conversationKey;
        if (!workspace || key!==conversationKey) return;
        const filter={model:message.model,failures:message.failures===true,order:message.order,...(message.cause && {cause:message.cause})};
        if (message.markedCalls!==undefined) {
          const ids=message.markedCalls;
          if (!Array.isArray(ids) || !ids.length || new Set(ids).size!==ids.length ||
              !ids.every(n=>Number.isSafeInteger(n) && n>0)) return;
          filter.markedCalls=ids;
        } else if (message.comparedCalls!==undefined) {
          const pair=message.comparedCalls;
          if (!Array.isArray(pair) || pair.length!==2 || pair[0]===pair[1] ||
              !pair.every(n=>Number.isSafeInteger(n) && n>0)) return;
          filter.comparedCalls=pair;
        } else if (message.callIndex!==undefined) {
          if (!Number.isSafeInteger(message.callIndex) || message.callIndex<1) return;
          filter.callIndex=message.callIndex;
        }
        let text="";
        try {
          const instance=await getEngine();
          const snapshot=await instance.conversationUsageSummary({workspace,sessionId:activeUsageSession || sessionId,filter});
          if (key!==conversationKey || lifetime.signal.aborted) return;
          if (filter.markedCalls && snapshot.inferences.length!==filter.markedCalls.length) throw Error("Some marked calls are no longer available.");
          if (filter.comparedCalls && snapshot.inferences.length!==2) throw Error("A compared call is no longer available.");
          if (filter.callIndex && snapshot.inferences.length!==1) throw Error("The selected call is no longer available.");
          const csv=message.format==="csv";
          const report=csv ? callsCsv(snapshot,filter) : usageMarkdown(snapshot,message.context,filter);
          const file=await api.saveCallReport(report,csv);
          if (file) text="Saved "+snapshot.inferences.length+(snapshot.inferences.length===1 ? " call to " : " calls to ")+file+".";
        } catch (error) {text=error.message;}
        if (key===conversationKey) post("callExportStatus",{conversationKey:key,text});
      } else if (message.type==="copyUsageSummary" || message.type==="saveUsageSummary") {
        const key=message.conversationKey;
        if (!workspace || key!==conversationKey) return;
        try {
          const instance=await getEngine();
          const filter=message.matching && {model:message.model,failures:message.failures===true,order:message.order,cause:message.cause};
          const snapshot=await instance.conversationUsageSummary({workspace,sessionId:activeUsageSession || sessionId,...(filter && {filter})});
          if (key!==conversationKey || lifetime.signal.aborted) return;
          const text=usageMarkdown(snapshot,message.context,filter);
          let status;
          if (message.type==="copyUsageSummary") {
            await api.copyUsageSummary(text);
            status=filter ? "Copied "+snapshot.inferences.length+" matching calls." : "Summary copied.";
          } else {
            const file=await api.saveUsageSummary(text);
            status=file ? "Summary saved to "+file+"." : "";
          }
          if (key===conversationKey) post("usageSummaryStatus",{conversationKey:key,text:status});
        } catch (error) {
          if (key===conversationKey) post("usageSummaryStatus",{conversationKey:key,text:error.message});
        }
      } else if (message.type==="getRequestInsights" || message.type==="setConversationBudget") {
        const key=message.conversationKey;
        if (key!==conversationKey || !workspace) return;
        const instance=await getEngine();
        try {
          if (message.type==="setConversationBudget") {
            const result=await instance.setConversationBudget({workspace,sessionId,budget:message.budget,previousBudget:message.previousBudget,
              ...(!sessionId && {mode,actPermissions:await permissionsForNewTurn(instance)})});
            if (!sessionId) await refreshSession(result.sessionId);
          }
          const state=await instance.requestInsights({workspace,sessionId:activeUsageSession || sessionId,
            before:message.before,failures:message.failures,model:message.model,order:message.order,...(message.cause && {cause:message.cause}),
            includeTotals:!!api.saveCallReport && (message.before==null || message.restore===true)});
          if (key===conversationKey) post("requestInsights",{conversationKey:key,requestedBefore:message.before,ticket:message.ticket,...state});
        } catch (error) {
          if (key===conversationKey) post("requestInsightsError",{conversationKey:key,ticket:message.ticket,message:error.message});
        }
      } else if (message.type==="gitReview" || message.type==="gitReviewPreview") {
        const key=conversationKey;
        if (key!==message.conversationKey) return;
        const preview=message.type==="gitReviewPreview";
        const parentPlan=gitReviewPlan;
        const plan=!preview && parentPlan?.visible && parentPlan.visible.ticket===message.previewTicket ?
          parentPlan.visible : parentPlan;
        const estimateOnly=preview && message.estimateOnly===true;
        if (!estimateOnly) gitReviewPlan=undefined;
        try {
          if (!workspace) throw Error("Choose a Git workspace before reviewing changes.");
          const instance=await getEngine();
          if (api.canAutoAct && !api.canAutoAct({workspace},lifetime.signal)) throw Error("Open a trusted workspace to review its Git changes.");
          if (!preview && (!plan || plan.key!==key || plan.ticket!==message.previewTicket || plan.instance!==instance ||
              plan.target!==message.target || plan.ref!==message.ref || !plan.selection.length))
            throw Error("Refresh the Git preview before running a review.");
          const remaining=preview ? message.remaining===true : plan.remaining;
          const hunkSelection=preview ? message.hunkSelection : plan.hunkSelection;
          const priorityId=preview ? message.priorityId : plan.priorityId;
          const snapshotIds=preview ? gitReviewEvidence.get(message.checkBatch)?.ids : undefined;
          const result=await instance.reviewGit({workspace,sessionId,target:message.target,ref:message.ref,
            hunkSelection,snapshotIds,priorityId,expandFile:preview && message.expandFile,inspectLine:preview && message.inspectLine,listRevisions:preview && message.listRevisions===true,
            preview,selection:preview ? message.selection : plan.selection,revision:preview ? undefined : plan.revision,
            remaining,reviewedHunks:remaining ? reviewedHunks : undefined,
            mode,actPermissions:await permissionsForNewTurn(instance),model:message.model || undefined,profile:message.profile || undefined,
            approveRead:proposal=>api.confirmAction("Allow reading this Git change set?",[workspace,proposal.arguments.target,proposal.arguments.ref].filter(Boolean).join("\n")),
            approveBudget,onUsageChanged,signal:lifetime.signal});
          if (key!==conversationKey) return;
          if (preview) {
            if (result.revisions) {
              post("gitReviewPreviewResult",{ticket:message.ticket,revisions:result.revisions});
              return;
            }
            const {revision,...view}=result;
            const selection=result.files.filter(file=>file.selected).map(file=>file.id);
            const included=result.files.filter(file=>file.includedParts).map(({id,stamp,includedParts})=>({id,stamp,includedParts}));
            if (result.coverage.hunks && !result.files.some(file=>file.resetHunks)) {
              const next={key,instance,revision,selection,remaining,included,hunkSelection,priorityId,target:message.target,ref:message.ref,ticket:message.ticket};
              if (!estimateOnly) gitReviewPlan=next;
              // A confirmation can choose either preview. Both tickets expire
              // together on a new selection, a chat switch or the first run.
              else if (parentPlan && parentPlan===gitReviewPlan && parentPlan.ticket===message.confirmFor &&
                  selection.every(id=>parentPlan.selection.includes(id))) parentPlan.visible=next;
            }
            post("gitReviewPreviewResult",{ticket:message.ticket,...view});
            return;
          }
          for (const file of plan.included) {
            const prior=reviewedHunks.get(file.id);
            const indexes=prior?.stamp===file.stamp ? prior.indexes : new Set();
            for (const part of file.includedParts) indexes.add(part);
            reviewedHunks.set(file.id,{stamp:file.stamp,indexes});
            if (reviewedHunks.size>2000) reviewedHunks.delete(reviewedHunks.keys().next().value);
          }
          if (!sessionId) await refreshSession(result.sessionId);
          gitReviewEvidence.set(message.ticket,{key:conversationKey,findings:result.findings,ids:new Set(plan.included.map(file=>file.id))});
          if (gitReviewEvidence.size>20) gitReviewEvidence.delete(gitReviewEvidence.keys().next().value);
          post("gitReviewResult",{ticket:message.ticket,...result});
        } catch (error) {
          if (!sessionId && error.sessionId) await refreshSession(error.sessionId);
          post(preview ? "gitReviewPreviewResult" : "gitReviewResult",{ticket:message.ticket,error:error.message});
        } finally { activeUsageSession=undefined; }
      } else if (message.type==="openGitReviewLine") {
        const evidence=gitReviewEvidence.get(message.batch ?? message.ticket);
        if (!evidence || evidence.key!==conversationKey || !Number.isSafeInteger(message.index)) return;
        const finding=evidence.findings[message.index];
        if (!finding) return;
        try {
          if (api.canAutoAct && !api.canAutoAct({workspace},lifetime.signal)) throw Error();
          const {text}=await (await getEngine()).readSelection(workspace,finding.path,finding.line,finding.line);
          if (text.replace(/(?:\r\n|\n|\r)$/,"")!==finding.sourceLine) throw Error();
          if (api.openGitReviewLine) await api.openGitReviewLine(workspace,finding.path,finding.line,finding.sourceLine);
          post("gitReviewLocation",{ticket:message.ticket,workspaceKey:locationKey(),path:finding.path,line:finding.line,native:!!api.openGitReviewLine});
        } catch { post("gitReviewLocation",{ticket:message.ticket,index:message.index,error:"This line is unavailable or has changed in the working file. The reviewed excerpt is shown."}); }
      } else if (["getCustomizations","setCustomizations","setCustomizationEnabled","previewCustomization"].includes(message.type)) {
        if (message.conversationKey!==conversationKey || !workspace) return;
        try {
          const instance=await getEngine();
          if (message.type==="previewCustomization") {
            const text=await instance.customizationPreview({workspace,id:message.id,kind:message.kind,revision:message.revision});
            post("customizationPreview",{conversationKey:message.conversationKey,scan:message.scan,id:message.id,text});
          } else if (message.type==="setCustomizations") {
            const selection=await instance.setCustomizations({workspace,sessionId,selection:message.selection});
            if (!sessionId) draftCustomizations=selection;
            post("customizationsSaved",{conversationKey,selection});
          } else {
            const availabilityChanged=message.type==="setCustomizationEnabled";
            if (availabilityChanged) {
              await instance.setCustomizationEnabled({workspace,kind:message.kind,id:message.id,ids:message.ids,enabled:message.enabled,expectedEnabled:message.expectedEnabled});
            }
            const items=await instance.customizationCatalog({workspace,sessionId,mode,model:message.model || undefined,
              includeSummary:message.includeSummary===true,includeInstructions:message.includeInstructions===true,
              profile:message.profile || undefined,editorTools:api.editorContext?.tools,listOpenConversations:api.listOpenConversations,
              sideQuestion:message.sideQuestion===true});
            const selection=draftCustomizations ?? await instance.customizationSelection({workspace,sessionId});
            post("customizations",{conversationKey:message.conversationKey,scan:message.scan,items,selection,availabilityChanged});
          }
        } catch (error) { post("customizationsError",{conversationKey:message.conversationKey,scan:message.scan,error:error.message}); }
      } else if (message.type === "setResponseDetail") {
        const instance = await getEngine();
        try { responseDetail = await instance.responseDetail({workspace,value:message.value}); }
        finally { post("responseDetail",{value:responseDetail}); }
      } else if (message.type === "compact") {
        if (message.throughTurn!==undefined && (!sessionId || message.conversationKey!==conversationKey)) return;
        const instance=await getEngine();
        let result;
        try {
          result=await instance.compact({workspace,sessionId,profile:message.profile || undefined,
            model:message.model || undefined,includeModels:true,approveBudget,onUsageChanged,throughTurn:message.throughTurn});
        } finally { activeUsageSession=undefined; }
        await refresh();
        post("notice",{text:result.compacted ? (message.throughTurn ? "Summarized through turn "+message.throughTurn+"." : "Context compacted.") : "No earlier turns to compact."});
      } else if (message.type === "listWorkflowChoices") {
        if (!workspace || message.conversationKey!==conversationKey) return;
        const reply={conversationKey,ticket:message.ticket};
        try {
          const instance=await getEngine();
          post("workflowChoices",{...reply,names:await instance.listWorkflows({workspace})});
        } catch (error) { post("workflowChoices",{...reply,error:error.message}); }
      } else if (message.type === "expandWorkflow" || message.type === "previewWorkflow") {
        if (!workspace || message.conversationKey!==conversationKey) return;
        const reply={conversationKey,ticket:message.ticket};
        const preview=message.type==="previewWorkflow";
        const response=preview ? "workflowPreview" : "workflowDraft";
        try {
          const instance=await getEngine();
          const result=!preview && message.prompt==="/workflows" ? {names:await instance.listWorkflows({workspace})} :
            await instance.expandWorkflow({workspace,prompt:message.prompt});
          if (preview) post(response,{...reply,line:result?.draft.trimStart().split(/\r?\n/,1)[0].slice(0,300)});
          else post(response,{...reply,result});
        } catch (error) { post(response,{...reply,error:error.message}); }
      } else if (["memory","memoryPreview","memoryOpenFile","memorySave","memoryRemove","memoryRestore","memorySource","memorySetting","lessonList","lessonCorrect","lessonForget"].includes(message.type)) {
        if (message.conversationKey!==conversationKey) throw Error("The conversation changed. Reopen Memory.");
        const owner=conversationKey, folder=workspace;
        const instance=await getEngine();
        if (owner!==conversationKey || lifetime.signal.aborted) throw Error("The conversation changed. Reopen Memory.");
        if (!["memory","lessonList"].includes(message.type) && api.canManageProfile && !api.canManageProfile())
          throw Error("Open a trusted CodeFactory window to change memory.");
        for (const [id,note] of removedNotes) if (note.owner!==owner || note.folder!==folder) removedNotes.delete(id);
        if (message.type==="memoryPreview") {
          if(!folder) throw Error("Choose a workspace to preview notes.");
          const ids=await instance.previewMemory({workspace:folder,prompt:String(message.prompt || "").slice(0,2000),model:message.model});
          if(owner===conversationKey) post("memoryPreview",{ids,ticket:message.ticket,conversationKey});
          return;
        }
        if (message.type==="memorySource") {
          if (!api.openMemorySource || !folder) throw Error("Open this note in its original folder.");
          const notes=await instance.listMemory({workspace:folder});
          const note=notes.find(n=>n.id===message.id && n.scope===message.scope);
          if (!note?.origin || note.origin.location!==message.location)
            throw Error("The note’s source changed. Reopen Memory to check the latest note.");
          if (owner===conversationKey && !lifetime.signal.aborted) await api.openMemorySource(note.origin);
          if (owner===conversationKey) post("memorySourceOpened",{ticket:message.ticket});
          return;
        }
        if (message.type==="memoryOpenFile") {
          if (!folder && message.scope!=="user") throw Error("Choose a workspace for project memory.");
          const file=await instance.memoryFilePath({workspace:folder,scope:message.scope,create:true});
          if (owner===conversationKey && !lifetime.signal.aborted) await api.openMemoryFile(file);
        }
        if (message.type.startsWith("lesson")) {
          if (!folder) throw Error("Choose a workspace to manage project lessons.");
          const fields={workspace:folder,id:message.id,previousUpdatedAt:message.previousUpdatedAt};
          let selected=message.id;
          if (message.type==="lessonCorrect") {
            const lesson=await instance.correctProjectLesson({...fields,createOnly:!message.id,target:message.target,symptom:message.symptom,remedy:message.remedy,confirmed:true});
            selected=lesson.id;
          }
          if (message.type==="lessonForget") await instance.forgetProjectLesson(fields);
          const entries=await instance.listProjectLessons({workspace:folder});
          if (owner===conversationKey) post("projectLessons",{ticket:message.ticket,selected,entries,folder});
          return;
        }
        const fields={workspace:folder,scope:message.scope,id:message.id,text:message.text,applyMode:message.applyMode,
          previousText:message.previousText,previousApplyMode:message.previousApplyMode};
        if (!folder && ["memorySave","memoryRemove"].includes(message.type) && fields.scope!=="user")
          throw Error("Choose a workspace for project memory.");
        let saved=message.type==="memorySave" ? await (message.id?instance.updateMemory:instance.addMemory)(fields) : undefined;
        if (message.type==="memoryRemove") await instance.removeMemory({...fields,offerUndo:undo=>{
          if (owner!==conversationKey) return;
          removedNotes.set(fields.id,{owner,folder,undo,scope:fields.scope,preview:fields.previousText?.slice(0,64)});
          if (removedNotes.size>5) removedNotes.delete(removedNotes.keys().next().value);
        }});
        if (message.type==="memoryRestore") {
          const receipt=removedNotes.get(message.id);
          if (!receipt || receipt.owner!==owner || receipt.folder!==folder)
            throw Error("This removal is no longer available to undo.");
          saved=await receipt.undo();
          if (removedNotes.get(message.id)===receipt) removedNotes.delete(message.id);
        }
        if (message.type==="memorySetting") await instance.memorySettings({workspace:folder,enabled:message.enabled,
          learnFromProjectErrors:message.learnFromProjectErrors,learnFromTurns:message.learnFromTurns});
        const [entries,settings]=await Promise.all([instance.listMemory({workspace:folder,scope:folder?undefined:"user"}),
          instance.memorySettings({workspace:folder})]);
        if (owner===conversationKey) post("memories",{ticket:message.ticket,savedId:saved?.id,scopes:folder?instance.memoryScopes:["user"],
          guide:instance.appMemoryGuide,folder:folder && basename(folder),entries,settings,
          removals:Array.from(removedNotes,([id,{scope,preview}])=>({id,scope,preview})).reverse(),
          project:api.memoryProjectName?.(),location:folder && instance.memoryLocation(folder)});
      } else if (message.type === "reloadConversationList" && workspace) {
        const sessions = (await (await getEngine()).sessions(workspace)).filter(item=>!item.promptDraft);
        post("conversationList",{sessions,sessionId,conversationKey});
      } else if (["copyPrompt","renameChat","exportChat","deleteChat","resolveChatRemoval"].includes(message.type)) {
        if (!workspace || !sessionId || message.conversationKey!==conversationKey || lifetime.signal.aborted) return;
        if (message.type === "resolveChatRemoval") {
          if (!removalTicket || message.ticket !== removalTicket.id) return;
          const expected = removalTicket.choice;
          removalTicket=undefined;
          if (!["archive","delete"].includes(message.choice) || (expected && message.choice !== expected)) return;
        }
        const instance = await getEngine();
        const target = {workspace,sessionId};
        if (message.type === "copyPrompt") {
          await api.copyPrompt(await instance.originalPrompt(target));
          post("notice",{text:"Copied the original prompt.",transient:true});
        } else if (message.type === "renameChat") {
          await instance.renameConversation({...target,title:message.title});
          api.conversationListChanged?.(workspace);
          await refresh();
          post("notice",{text:"Conversation renamed.",transient:true});
        } else if (message.type === "exportChat") {
          const markdown = await instance.exportConversation({...target,title:message.title});
          const name = await api.saveTranscript(markdown);
          if (name) post("notice",{text:"Saved conversation as "+name+"."});
        } else {
          const action = message.type === "resolveChatRemoval" ? message.choice : "delete";
          if (message.type === "deleteChat") {
            const record = (await instance.sessions(workspace)).find(item=>item.sessionId===sessionId);
            if (!record) throw Error("This conversation is unavailable in the current workspace.");
            if (api.themedChatRemoval) {
              if (runRequested) return;
              const choice = ["archive","delete"].includes(message.removalChoice) ? message.removalChoice : undefined;
              removalTicket={id:randomUUID(),choice};
              post("chooseChatRemoval",{conversationKey,removalDecision:message.removalDecision,ticket:removalTicket.id,title:record.title || sessionId,choice});
              return;
            }
            const detail = (record.title || sessionId)+"\n\nThis permanently removes the saved conversation and its draft.";
            if (!await api.confirmAction("Delete this conversation?",detail)) return;
          }
          if (lifetime.signal.aborted) return;
          if (runRequested) {
            post("notice",{text:"Finish the turn that is starting in this conversation first."});
            return;
          }
          api.checkDeleteConversation?.(target,action);
          if (action === "archive") await instance.archiveConversation(target);
          else await instance.deleteConversation(target);
          api.conversationListChanged?.(workspace);
          try {
            if (action === "delete") {
              const draftKey=locationKey()+"."+sessionId;
              post("deletedChatDraft",{draftKey});
              await api.deleteConversationDraft?.(draftKey,workspace,sessionId);
              await context.reset();
            }
            await api.setSelectedSession?.(workspace,undefined);
          } finally {
            changeConversation(undefined);
            await activateWorkspace();
          }
          post("notice",{text:action === "archive" ? "Conversation archived." : "Conversation deleted.",transient:true});
        }
      } else if (message.type === "importChat" || message.type==="importChoice") {
        if (!workspace) throw Error("Choose a workspace for the imported conversation.");
        const instance=await getEngine();
        if (message.type === "importChat") {
          importFile=await api.chooseTranscript();
          if (!importFile) return;
          const {choices,possibleSpeakers}=await instance.importConversation({workspace,file:importFile,preview:true});
          if (choices.length>1 || possibleSpeakers.length) { post("importChoices",{choices,possibleSpeakers}); return; }
        }
        if (!importFile) throw Error("Choose a transcript file first.");
        const result=await instance.importConversation({workspace,file:importFile,task:message.task,speaker:message.speaker});
        if (!result.imported && !(await instance.sessions(workspace)).some(row=>row.sessionId===result.sessionId)) {
          post("notice",{text:"To reopen this import, restore it from Archived chats in CodeFactory Desktop."});
          return;
        }
        await resume(instance,result.sessionId);
        post("notice",{text:(result.imported?"Imported ":"Opened existing import with ")+result.messageCount+" messages."});
      } else if (message.type==="startProjectAction") {
        if (!workspace || workspace!==message.workspace || conversationKey!==message.conversationKey) {
          post("projectActionResult",{workspace:message.workspace,error:"The checkout changed. Reopen Task worktrees."});
          return;
        }
        try {
          const instance=await getEngine();
          const result=await instance.startProjectAction({workspace,sessionId,name:message.name,mode,
            actPermissions:await permissionsForNewTurn(instance),signal:lifetime.signal,
            approveCommand:proposal=>api.approveCommand?.(proposal,lifetime.signal)});
          if (!sessionId) await refreshSession(result.sessionId);
          post("projectActionResult",{workspace,id:result.job.id});
        } catch (error) { post("projectActionResult",{workspace,error:error.message}); }
      } else if (message.type==="treeOverlap") {
        const reply={id:message.id,ticket:message.ticket};
        try {
          const result=await (await getEngine()).worktreeOverlaps({workspace:baseWorkspace,id:message.id,details:true,primary:message.primary===true});
          post("treeOverlapResult",{...reply,...result});
        } catch (error) {post("treeOverlapResult",{...reply,error:error.message});}
      } else if (message.type==="treeSourceDiff") {
        try {
          if (!baseWorkspace) throw Error("Choose a Git workspace first.");
          const instance=await getEngine();
          const info=await instance.worktreeSourceDiff({workspace:baseWorkspace,kind:message.kind,path:message.path});
          post("treeSourceResult",{ticket:message.ticket,...info});
        } catch (error) { post("treeSourceResult",{ticket:message.ticket,error:error.message}); }
      } else if (message.type==="treeBase") {
        try {
          if (!baseWorkspace) throw Error("Choose a Git workspace first.");
          const instance=await getEngine();
          const info=await instance.worktreeBase({workspace:baseWorkspace,baseRef:message.baseRef||undefined,details:message.details===true,
            title:message.title,suffix:message.suffix});
          post("treeBaseResult",{ticket:message.ticket,...info});
        } catch (error) { post("treeBaseResult",{ticket:message.ticket,error:error.message}); }
      } else if (["trees","treeCreate","treeUse","treePrimary","treeApply","treeRemove","treePublish"].includes(message.type)) {
        if (!baseWorkspace) throw Error("Choose a Git workspace first.");
        const instance=await getEngine();
        let notice;
        const fields={workspace:baseWorkspace,id:message.id};
        if (message.type==="treeCreate") await selectTree(await instance.createWorktree({workspace:baseWorkspace,title:message.title,baseRef:message.baseRef||undefined,expectedBase:message.expectedBase,suffix:message.suffix}));
        if (message.type==="treePrimary") await selectTree(undefined);
        if (message.type==="treeUse") {
          const selected=(await instance.worktrees(fields)).find(t=>t.id===message.id);
          if (!selected) throw Error("Select an existing worktree.");
          await selectTree(selected);
        }
        if (message.type==="treeApply") {
          const progress=text=>post("worktreeProgress",{id:message.id,text});
          progress("Preparing the worktree review…");
          const info=await instance.inspectWorktree({...fields,purpose:"apply"});
          if (!await api.confirmAction("Apply worktree changes to the primary workspace?",[info.branch,info.sourceWorkspace,...(info.files||[])].join("\n"))) {
            progress("Apply cancelled.");
            return;
          }
          progress("Reading task worktree changes…");
          const result=await instance.applyWorktree({...fields,onProgress:progress});
          notice=result.applied?"Worktree changes applied.":"No changes to apply.";
        }
        if (message.type==="treeRemove") {
          const info=await instance.inspectWorktree(fields);
          const question=info.dirty?"Discard local files and changes and remove this worktree?":"Remove this worktree?";
          if (!await api.confirmAction(question,[info.path,...(info.removalFiles||[])].join("\n"))) return;
          await instance.removeWorktree({...fields,discard:info.dirty===true,removalRevision:info.removalRevision});
          if (tree?.id===message.id) await selectTree(undefined);
          notice="Worktree removed.";
        }
        if (message.type==="treePublish") {
          const preview=await instance.previewWorktree(fields);
          const detail=[message.title,preview.repository+" · "+preview.branch+" → "+preview.base,...preview.files].join("\n");
          if (!await api.confirmAction("Commit, push and publish this pull request?",detail)) return;
          notice=(await instance.publishWorktree({...fields,title:message.title,body:message.body,previewRevision:preview.revision,confirmed:true})).url;
        }
        let actions=[];
        try { actions=await instance.projectActions?.({workspace}) || []; }
        catch (error) { notice=[notice,error.message].filter(Boolean).join(" "); }
        const [items,checkoutBranch,checkoutRoot]=await Promise.all([instance.worktrees({workspace:baseWorkspace}),
          instance.checkoutBranch?.({workspace}),instance.checkoutRoot?.({workspace:baseWorkspace})]);
        post("worktrees",{items,active:tree?.id,checkoutBranch,checkoutRoot,workspace,actions,notice});
      } else if (message.type === "previewReportTranscript") {
        if (!workspace || !sessionId || message.conversationKey!==conversationKey) return;
        const key=conversationKey, ticket=message.ticket;
        try {
          const preview=await (await getEngine()).reportConversation({workspace,sessionId,previewTranscript:true});
          if (key===conversationKey) post("reportTranscript",{...preview,conversationKey:key,ticket});
        } catch {
          if (key===conversationKey) post("reportTranscript",{conversationKey:key,ticket,error:"Could not preview conversation text. Turn it off to save without it."});
        }
      } else if (message.type === "troubleshooting") {
        if (message.conversationKey !== conversationKey) return;
        draftIssueRepository = undefined;
        let instance;
        try { instance = await getEngine(); }
        catch {
          if (!sessionId) draftIssueRepository = "LuigiGiaccari/CodeFactory";
          post("troubleshooting",{conversationKey,workspaceSelected:!!workspace,providerReady:false,repository:draftIssueRepository});
          return;
        }
        try {
          const detail = await instance.troubleshooting({workspace,sessionId});
          if (!detail.diagnostics) draftIssueRepository = detail.repository;
          post("troubleshooting",{conversationKey,workspaceSelected:!!workspace,providerReady:true,...detail});
        } catch {
          post("troubleshooting",{conversationKey,error:"Could not read conversation diagnostics. Reopen the conversation and check the provider profile."});
        }
      } else if (message.type === "openDraftIssueForm") {
        if (message.conversationKey === conversationKey && draftIssueRepository && message.repository === draftIssueRepository)
          await api.openIssue("https://github.com/"+draftIssueRepository+"/issues/new");
      } else if (message.type === "issueReporting") {
        if (!sessionId || message.conversationKey !== conversationKey) return;
        try {
          const state = await (await getEngine()).issueReporting({workspace,sessionId,repository:message.repository,enabled:message.enabled});
          if (message.openLast === true && state.lastUrl) await api.openIssue(state.lastUrl);
          post("issueReporting",{...state,conversationKey});
        } catch (error) {
          post("issueReporting",{error:error.message,conversationKey});
        }
      } else if (message.type === "report") {
        if (message.conversationKey !== undefined && message.conversationKey !== conversationKey) return;
        if (!workspace || !sessionId) throw Error("Select a conversation to report.");
        if (typeof message.description !== "string" || !message.description.trim())
          throw Error("Describe the problem before creating a report.");
        const instance = await getEngine();
        const reportKey=conversationKey;
        const report = await instance.reportConversation({
          workspace,
          sessionId,
          description: message.description.trim(),
          includeTranscript: message.includeTranscript === true,
          ...(message.transcriptRevision && {transcriptRevision:message.transcriptRevision}),
          transcriptIndices:message.transcriptIndices,
        });
        if (reportKey!==conversationKey) return;
        const key=locationKey()+"."+sessionId;
        reportsByChat.set(key,[report.path,...(reportsByChat.get(key)||[])].slice(0,10));
        reportPath = report.path;
        reportId = report.reportId;
        issuePreview = undefined;
        issueUrl = undefined;
        uncertainSubmission = undefined;
        post("reported", { path: report.path, conversationKey });
        if (message.reviewIssue === true) await showIssuePreview(instance);
      } else if (message.type === "showReport") {
        if (message.conversationKey !== undefined && message.conversationKey !== conversationKey) return;
        const path=message.previousPath;
        if (path===undefined && reportPath) await api.showReport(reportPath);
        else if (sessionId && reportsByChat.get(locationKey()+"."+sessionId)?.includes(path)) await api.showReport(path);
      } else if (message.type === "showProviderReport") {
        if (message.conversationKey !== conversationKey || !workspace || !sessionId) return;
        const file = await (await getEngine()).providerReportPath({workspace,sessionId});
        if (file && message.conversationKey === conversationKey) await api.showReport(file);
      } else if (message.type === "previewIssue") {
        if (!reportId) throw Error("Save a local report first.");
        await showIssuePreview(await getEngine());
      } else if (message.type === "prepareIssueAttachments" || message.type === "showIssueAttachment") {
        if (message.conversationKey !== conversationKey || !issuePreview || message.previewId !== issuePreview.previewId) return;
        try {
          if (message.type === "prepareIssueAttachments") {
            if (!uncertainSubmission && !issuePreview.published) await showIssuePreview(await getEngine(),true);
          } else {
            const file=issuePreview.attachments?.find(item=>item.name===message.name);
            if (file) await api.showIssueAttachment(file.path);
          }
        } catch (error) {
          post(message.type==="prepareIssueAttachments" ? "issuePublishError" : "issueFormStatus",{conversationKey,message:error.message});
        }
      } else if (message.type === "openReviewedIssueForm") {
        const preview=issuePreview;
        if (!preview || message.conversationKey !== conversationKey || message.previewId !== preview.previewId) return;
        const current=()=>!lifetime.signal.aborted && preview===issuePreview && preview.conversationKey===conversationKey && !preview.published;
        if (!current()) return;
        let copied = false;
        if (!uncertainSubmission) {
          try { await api.copyIssueBody(preview.body); copied = true; }
          catch { /* The reviewed body remains selectable if the clipboard is unavailable. */ }
        }
        if (!current()) return;
        try {
          const opened = await api.openIssue("https://github.com/"+preview.repository+"/issues"+(uncertainSubmission ? "" : "/new"));
          if (!current()) return;
          if (opened === false) throw Error();
          const status = uncertainSubmission ? "Search the repository for this diagnostic ID." : copied ?
            "Paste the copied body into the GitHub form and use the title shown above." : "Copy the title and body shown here into the GitHub form.";
          const hint=!uncertainSubmission && preview.attachments?.length ? " Attach the prepared files before submitting." : "";
          post("issueFormStatus",{conversationKey,message:status+hint});
        } catch { if (current()) post("issueFormStatus",{conversationKey,message:"Could not open GitHub. The title and body remain available here."}); }
      } else if (message.type === "cancelIssue") {
        issuePreview = undefined;
      } else if (message.type === "publishIssue") {
        const preview = issuePreview;
        if (preview?.conversationKey !== conversationKey || !reportId || message.confirmed !== true || uncertainSubmission || preview.published ||
            (message.previewId !== undefined && message.previewId !== preview.previewId) ||
            (message.conversationKey !== undefined && message.conversationKey !== conversationKey))
          throw Error("Preview the issue before publishing it.");
        try {
          const result = await (await getEngine()).publishIssue({reportId,previewId:preview.previewId});
          const prefix = "https://github.com/"+preview.repository+"/issues/";
          if (typeof result.url !== "string" || !result.url.toLowerCase().startsWith(prefix.toLowerCase()) ||
              !/^\d+$/.test(result.url.slice(prefix.length))) throw Error("The returned GitHub issue address is invalid.");
          issueUrl = result.url;
        } catch (error) {
          uncertainSubmission = error.definitelyUnsent !== true;
          post("issuePublishError",{conversationKey,message:error.message,uncertain:uncertainSubmission});
          return;
        }
        preview.published = true;
        post("issuePublished", { url: issueUrl, conversationKey });
      } else if (message.type === "openIssue") {
        if (issueUrl && (!message.expectedUrl || issueUrl === message.expectedUrl)) await api.openIssue(issueUrl);
      } else if (message.type === "new") {
        if (message.workspaceKey && message.workspaceKey !== locationKey()) return;
        if (await api.startStandalone?.()) tree = undefined;
        else await api.setSelectedSession?.(workspace,undefined);
        changeConversation(undefined);
        await activateWorkspace();
      } else if (message.type === "resume") {
        if (!workspace) throw Error("Choose a workspace first.");
        if (message.workspaceKey && message.workspaceKey !== locationKey()) return;
        const sessions = await (await getEngine()).sessions(workspace);
        if (!sessions.some((s) => s.sessionId === message.sessionId))
          throw Error("This conversation is unavailable in the current workspace.");
        const instance = await getEngine();
        await resume(instance,message.sessionId,message.focusIndex,message.focusText);
      } else if (message.type === "run" || message.type==="executePlan") {
        const scheduledId = message[scheduledTrigger];
        const workspaceCheck=message.type==="run" && message.workspaceCheck===true;
        let selections, workspaceCheckTitle;
        if(workspaceCheck) {
          const {token,indices}=message.check || {};
          if(!checkPreview || checkPreview.workspace!==workspace || checkPreview.key!==conversationKey ||
            message.conversationKey!==conversationKey || token!==checkPreview.token || !Array.isArray(indices) ||
            indices.length>8 || !indices.every(i=>Number.isSafeInteger(i) && checkPreview.excerpts[i])) return;
          selections=indices.map(i=>checkPreview.excerpts[i]);
          workspaceCheckTitle="Test commands · "+basename(workspace);
        }
        const usesAttachments = message.type === "run" && !workspaceCheck && !message.queued && !message.recalled && message.resumeFailedTurn === undefined && !message[desktopContinuation];
        const retryAttachments=message.retryAttachments;
        const attemptedAttachments=usesAttachments ? retryAttachments ?? context.references() : [];
        if (scheduledId && (message.conversationKey !== conversationKey || lifetime.signal.aborted)) return;
        if (message.type==="run" && typeof message.prompt !== "string") return;
        if (message.type==="run" && message.prompt.length>200000) {
          post("error",{message:"Shorten the message to 200,000 characters before sending."});
          return;
        }
        const controller = busy;
        issueUrl = undefined;
        let started = false;
        function start(scheduledPrompt) {
          started = true;
          eligibleTurn = undefined;
          conversationKey = randomUUID();
          if (scheduledId) api.scheduleChanged?.(api.getEngineScope?.(),workspace,sessionId);
          acceptsSteering = !message.sideQuestion;
          if(workspaceCheck) checkPreview.key=conversationKey;
          else checkPreview=undefined;
          const activeTitle = !sessionId && (workspaceCheckTitle || (scheduledPrompt || message.prompt)?.trim().slice(0,100));
          post("running",{conversationKey,sideQuestion:message.sideQuestion === true,...(message.type==="executePlan" && {executingPlan:true}),...(activeTitle && {activeTitle}),...(scheduledPrompt && {scheduledPrompt})});
        }
        if (!scheduledId) start();
        let lastTurn, work, replyIndex, userMessageIndex, memoryOutcome, outcome = "cancelled";
        let activity = {phase:"preparing",toolCalls:0};
        async function approval(action, allowRevision = false) {
          if (controller.signal.aborted) return false;
          post("turnActivity",{...activity,phase:"approval"});
          try {
            const decision = await action();
            if (controller.signal.aborted) return false;
            return allowRevision ? decision : decision === true;
          }
          finally { if (!controller.signal.aborted) post("turnActivity",activity); }
        }
        const toolApproval = (title, proposal) => approval(() => api.approveTool(title,proposal,controller.signal));
        try {
          if (message.type==="run" && !message.prompt.trim() && !(usesAttachments && api.imageDrafts && context.hasImage(retryAttachments)))
            throw Error("Enter a message or attach an image before sending.");
          const instance = await getEngine();
          controller.signal.throwIfAborted();
          if (!workspace) throw Error("Choose a workspace before starting a conversation.");
          let streamed = false;
          const queuedFiles=message.queued && message.queueFiles ? await queuePanel(message.queueFiles.id,message.queueFiles.scope) : undefined;
          const refs=message.queueFiles?.items;
          const result = await instance.run({
            includeModels:true,
            workspace,
            sessionId,
            allowTurnMemory:api.canManageProfile?.()!==false,
            prompt: message.prompt,
            resumeFailedTurn: message.resumeFailedTurn,
            interruptedTurn: message[desktopContinuation],
            onTurnSaved(route) {
              runningTurn.route = route;
              if (runningTurn.suspending) controller.abort();
            },
            customizations:draftCustomizations,
            scheduledId,onScheduledStart:start,
            onScheduleChanged:owner=>api.scheduleChanged?.(api.getEngineScope?.(),workspace,owner),
            approveBudget:scheduledId ? undefined : pause=>approval(()=>approveBudget(pause)),
            sideQuestion:message.sideQuestion === true,
            steering:{
              pending:() => steering.slice(),
              received(items) {
                const ids = new Set(items.map(item => item.id));
                steering = steering.filter(item => !ids.has(item.id));
                post("steeringReceived",{conversationKey,items});
              },
            },
            mode: workspaceCheck ? "ask" : message.type==="executePlan" ? "act" : mode,
            ...(workspaceCheck && {toolsEnabled:false,workspaceCheckTitle}),
            actPermissions:await permissionsForNewTurn(instance),
            responseDetail:detailFor(message),
            executePlan: message.type==="executePlan",
            attachments: workspaceCheck ? selections : queuedFiles ? queuedFiles.values(refs) : usesAttachments ? context.values(retryAttachments) : [],
            attachmentHeadings: queuedFiles ? queuedFiles.receiptHeadings(refs) : usesAttachments ? context.receiptHeadings(retryAttachments) : undefined,
            editorTools: api.editorContext?.tools,
            rememberModel:typeof message.model === "string" && !message[desktopContinuation],
            model: message.model || undefined,
            profile: message.profile || undefined,
            signal: controller.signal,
            onActivity(event) {
              if (event.phase==="skillsLoaded") {
                post("skillsLoaded",{conversationKey,skills:event.skills});
              } else {
                activity = event;
                post("turnActivity",event);
              }
            },
            onToolCommentary(index) { post("toolCommentary",{conversationKey,index}); },
            onWorkStep(step) { post("workStep",{conversationKey,...step}); },
            onPromptStamp(stamp) { post("promptStamp",{conversationKey,stamp}); },
            onSubagent(agent) { post("subagentUpdate",{conversationKey,agent}); },
            onAnswerConfirmed() { post("answerConfirmed",{conversationKey}); },
            onUsageChanged,
            onJobStarted({sessionId:owner,job}) {
              activeJobSession = owner;
              post("agentJobStarted",{conversationKey,workspaceKey:locationKey(),sessionId:owner,job});
            },
            onAttachmentReceipt: api.imageDrafts ? receipt => post("sentAttachments",receipt) : undefined,
            onText: (chunk,pendingToolDecision) => {
              streamed = true;
              post("delta", { text: String(chunk), ...(pendingToolDecision && {pendingToolDecision:true}) });
            },
            approveEdit: (change,compare) => approval(() => api.approve({...change,workspace},controller.signal,compare),true),
            approveCommand: command => approval(() => api.approveCommand?.(command,controller.signal)),
            listOpenConversations:message.forwardedPrompt ? undefined : api.listOpenConversations,
            peerConversation:api.peerConversation && !message.forwardedPrompt && ((request,signal,automaticRead) =>
              api.peerConversation(request,signal,(title,details) => automaticRead && api.canAutoAct?.({workspace},signal) === true
                ? true : toolApproval(title,details))),
            allowAdo: () => api.canManageProfile?.() === true,
            approveAdo: proposal => toolApproval("Allow this Azure DevOps operation?",proposal),
            approveRead: proposal => toolApproval("Allow this read?",proposal),
            approveMcp: proposal => toolApproval(proposal.kind === "connect" ? "Start this MCP server?" : "Allow this MCP tool call?",proposal),
            approveWeb: proposal => toolApproval("Send this search to "+proposal.provider+"?",proposal),
            allowAutoEdit: change => (api.canAutoEdit || api.canAutoAct)?.({...change,workspace},controller.signal) === true,
            allowAutoCommand: command => api.canAutoAct?.(command,controller.signal) === true,
            allowAutoMcp: proposal => api.canAutoAct?.(proposal,controller.signal) === true,
            allowAutoWeb: proposal => api.canAutoAct?.(proposal,controller.signal) === true,
          });
          if (result.skippedSchedule) return;
          outcome = "complete";
          memoryOutcome = result.memoryOutcome;
          if (result.providerReportUnavailable) post("notice",{text:"Could not save the local provider failure report."});
          lastTurn = result.lastTurn;
          work = result.work;
          replyIndex = result.replyIndex;
          if (message.type==="run") userMessageIndex = result.userMessageIndex;
          if (result.cost) post("cost", { cost: result.cost });
          if (!streamed && result.text) post("delta", { text: result.text });
          if (usesAttachments && retryAttachments===undefined) await context.sent();
          else if (usesAttachments) await context.sentRetry(retryAttachments,message.keepDraftAttachmentIds);
          if (queuedFiles) await queuedFiles.reset();
          await refreshSession(result.sessionId);
          if (result.memoryUpdates?.length) post("memoryCollected",{conversationKey,notes:result.memoryUpdates});
        } catch (error) {
          if (runningTurn.suspending && controller.signal.aborted && error.sessionId && Number.isSafeInteger(error.userMessageIndex) &&
              error.lastTurn?.outcome === "cancelled") {
            runningTurn.interrupted = {sessionId:error.sessionId,start:error.userMessageIndex,endedAt:error.lastTurn.endedAt,
              ...runningTurn.route,sideQuestion:message.sideQuestion === true,forwardedPrompt:message.forwardedPrompt === true};
          }
          if (error.providerReportUnavailable) post("notice",{text:"Could not save the local provider failure report."});
          if (scheduledId && !started) {
            if (error.code !== "SESSION_BUSY" && !lifetime.signal.aborted)
              post("scheduleError",{conversationKey,message:error.message});
            return;
          }
          if (error.sessionId) {
            await refreshSession(error.sessionId).catch(() => {});
          }
          if (outcome !== "complete") {
            memoryOutcome = error.memoryOutcome;
            lastTurn = error.lastTurn;
            work = error.work;
            replyIndex = error.replyIndex;
            if (message.type==="run") userMessageIndex = error.userMessageIndex;
            outcome = controller.signal.aborted || error.code==="BUDGET_REACHED" ? "cancelled" : "failed";
            if (outcome === "failed" && engine && error.sessionId)
              void reportFailedTurn(engine,error,error.sessionId,conversationKey);
            if (message.type==="run") post("sendFailed",{prompt:message.prompt,index:error.userMessageIndex,sideQuestion:message.sideQuestion === true,attachments:attemptedAttachments,
              ...(outcome === "failed" && {problem:String(error.message || "Conversation turn failed.")})});
          }
          throw error;
        } finally {
          busy = undefined;
          acceptsSteering = false;
          if (started) {
            settledOutcome = outcome;
            eligibleTurn = outcome==="complete" && !message.sideQuestion ? replyIndex : undefined;
            post("finished",{outcome,conversationKey,suggestionReplyIndex:eligibleTurn,metrics:lastTurn,memoryOutcome,
              endedAt:lastTurn?.endedAt ?? new Date().toISOString(),
              userMessageIndex,replyIndex,...(work && {work})});
          }
          if (scheduledId && !lifetime.signal.aborted) {
            await showSchedule(await getEngine(),5000);
            // The model can cancel the remaining occurrences during the turn.
            if (started) api.scheduleChanged?.(api.getEngineScope?.(),workspace,sessionId);
          }
        }
      }
    } catch (error) {
      if (message.monitorTicket!==undefined) {
        post("jobMonitor",{ticket:message.monitorTicket,error:String(error.message || "Could not read background jobs.")});
        return;
      }
      const description=error.name==="AbortError" ? "Request cancelled." : String(error.message || "The request failed.");
      if (message.type==="report" || (message.type==="showReport" && message.conversationKey !== undefined)) {
        post("reportError",{conversationKey,message:description});
        return;
      }
      if (message.type==="queryContext") {
        contextQueryError(message,description);
        return;
      }
      post("error", {
        background:concurrentActions.has(message.type),
        ...(message.ticket!==undefined && {ticket:message.ticket}),
        message:description,
      });
    }
  }
  function suggest(message) {
    const key = message.conversationKey, ticket = message.ticket;
    const automatic = message.followup === true;
    if (!key || key !== conversationKey || !Number.isSafeInteger(ticket)) return Promise.resolve();
    if (!workspace) {
      post("suggestion",{conversationKey:key,ticket,error:"Choose a workspace first."});
      return Promise.resolve();
    }
    const expectedReplyIndex = automatic ? eligibleTurn : undefined;
    if (automatic && (!sessionId || !followups || !Number.isSafeInteger(expectedReplyIndex) ||
        (message.replyIndex!==undefined && message.replyIndex!==expectedReplyIndex))) {
      post("suggestion",{conversationKey:key,ticket,text:""});
      return Promise.resolve();
    }
    suggestionRequest?.controller.abort();
    const controller = new AbortController();
    suggestionRequest = {controller,key,ticket,automatic};
    // Count queueing, routing and provider retries against one interactive deadline.
    // Report expiry immediately even if an earlier host action still owns the queue.
    let expired=false;
    const deadline=setTimeout(()=>{
      if (controller.signal.aborted) return;
      expired=true;
      controller.abort();
      if (!lifetime.signal.aborted && key===conversationKey)
        post("suggestion",{conversationKey:key,ticket,error:"The suggestion timed out. Your draft is intact. Try again or choose another suggestion model."});
    },60000);
    deadline.unref?.();
    // Queue the metered request with other writers. Foreground input aborts it
    // immediately and the next turn waits only for accounting and lock release.
    return enqueue(async()=>{
      const {signal} = controller;
      try {
        if (signal.aborted || key !== conversationKey) return;
        const instance = await getEngine();
        signal.throwIfAborted();
        const result = await instance.suggestPrompt({workspace,sessionId,actPermissions:await permissionsForNewTurn(instance),mode,hideUntilFirstTurn:true,includeModels:true,
          approveBudget:automatic ? undefined : approveBudget,
          followup:automatic,compareDraft:!automatic,comparisonFrame:message.comparisonFrame,
          regenerate:automatic && message.regenerate===true,promptAction:message.promptAction,expectedReplyIndex,
          draft:message.draft,model:message.model||undefined,profile:message.profile||undefined,signal});
        if (automatic && result.followups === false) {
          followups = false;
          post("followupSetting",{conversationKey:key,enabled:false});
          return;
        }
        if (!sessionId) await refreshSession(result.sessionId);
        else if (result.cost) {
          post("cost",{cost:result.cost});
          post("usageChanged",{conversationKey});
        }
        if (!signal.aborted && key === conversationKey)
          post("suggestion",{conversationKey:key,ticket,draft:message.draft,text:result.suggestion,
            ...(result.comparison && {comparison:result.comparison}),
            ...(result.model && {model:result.model}),...(result.dismissed && {dismissed:true})});
      } catch (error) {
        if (!lifetime.signal.aborted && key === conversationKey && error.sessionId)
          await refreshSession(error.sessionId).catch(()=>{});
        if (!signal.aborted && key === conversationKey)
          post("suggestion",{conversationKey:key,ticket,error:String(error.message || "Could not suggest a prompt.")});
      } finally {
        clearTimeout(deadline);
        if (signal.aborted && !expired && !lifetime.signal.aborted && key === conversationKey)
          post("suggestion",{conversationKey:key,ticket,text:""});
        if (suggestionRequest?.controller === controller) suggestionRequest=undefined;
      }
    });
  }
  function testMcpConnection({conversationKey:key, ticket, revision, name}) {
    if (lifetime.signal.aborted || key !== conversationKey) return Promise.resolve();
    if (runRequested) {
      post("error",{ticket,message:"Wait for the current response to finish before testing an MCP server."});
      return Promise.resolve();
    }
    connectionTest?.controller.abort();
    if (suggestionRequest?.automatic) suggestionRequest.controller.abort();
    const controller = new AbortController();
    const {signal} = controller;
    connectionTest = {controller,key,ticket};
    return enqueue(async()=>{
      try {
        signal.throwIfAborted();
        const instance = await getEngine();
        signal.throwIfAborted();
        if (!workspace) throw Error("Choose a workspace before testing an MCP server.");
        const canTest = () => api.canManageProfile?.() === true && api.canAutoAct?.({workspace},signal) === true;
        if (!canTest()) throw Error("Open a trusted workspace to test an MCP server.");
        const result = await instance.testMcpConnection({workspace,revision,name,signal});
        if (!signal.aborted && key === conversationKey) {
          if (!canTest()) throw Error("Open a trusted workspace to test an MCP server.");
          post("mcpConnectionResult",{conversationKey:key,ticket,...result});
        }
      } catch (error) {
        if (!signal.aborted && key === conversationKey)
          post("error",{ticket,message:String(error.message || "Could not test the MCP connection.")});
      } finally {
        if (connectionTest?.controller === controller) connectionTest = undefined;
      }
    });
  }
  function handle(message) {
    if (!message || typeof message !== "object") return Promise.resolve();
    if (message.type === "takeScheduled") {
      const {id,conversationKey:key} = message;
      const offer = offeredSchedule;
      const release = () => post("scheduleReleased",{conversationKey:key,id});
      if (!offer || offer.key !== key || conversationKey !== key || offer.item.id !== id ||
          lifetime.signal.aborted || runRequested) {
        release();
        return Promise.resolve();
      }
      offeredSchedule = undefined;
      return handle({type:"run",queued:true,prompt:offer.item.prompt,conversationKey:key,[scheduledTrigger]:id}).finally(release);
    }
    if (message.type === "steer") {
      if (runRequested && acceptsSteering && !busy?.signal.aborted && message.conversationKey === conversationKey &&
          typeof message.id === "string" && message.id.length <= 80 && typeof message.text === "string" &&
          message.text.trim() && message.text.length <= 200000 && steering.length < 20 &&
          !steering.some(item => item.id === message.id))
        steering.push({id:message.id,text:message.text});
      return Promise.resolve();
    }
    if (message.type === "cancel") {
      busy?.abort();
      return Promise.resolve();
    }
    if (message.type === "refreshProviderBudget") return refreshProviderBudget(engine,true);
    if (message.type === "estimateContext") return runRequested ? Promise.resolve() : estimateDraft(message);
    if (message.type === "findMentions") return runRequested ? Promise.resolve() : context.findMentions(message,workspace);
    if (message.type === "checkAttachmentSources") return context.checkSources(message);
    // Reading the source of a Git snapshot can outlive its preview. Keep
    // subsequent previews and typing responsive, serializing only mutations.
    if (message.type === "searchAttachments" || message.type === "attachmentThumbnail" || message.type === "attachmentPreview") return dispatch(message);
    if (["subagentConversation","promptHistory","promptExchange"].includes(message.type)) return dispatch(message);
    if (message.type === "testMcpConnection") return testMcpConnection(message);
    if (message.type === "cancelMcpConnectionTest") {
      if (message.conversationKey === connectionTest?.key && message.ticket === connectionTest?.ticket)
        connectionTest?.controller.abort();
      return Promise.resolve();
    }
    if (message.type === "cancelSuggestion") {
      if (message.conversationKey===suggestionRequest?.key && message.ticket===suggestionRequest?.ticket)
        suggestionRequest?.controller.abort();
      return Promise.resolve();
    }
    if (message.type==="suggest" && (!runRequested || (message.followup && !busy))) return suggest(message);
    if ((runRequested || activeUsageSession) && usageReads.has(message.type)) return dispatch(message);
    // A reloaded renderer needs the committed transcript when the active run settles.
    if (runRequested && message.type !== "ready" && message.type !== "setConversationModel") {
      if (message.type==="queryContext") {
        contextQueryError(message,"Wait for the current response to finish before searching editor context.");
        return Promise.resolve();
      }
      const scoped = sessionId || (activeJobSession && message.monitorTicket!==undefined && ["jobList","jobCancel"].includes(message.type));
      return scoped && concurrentActions.has(message.type) ? dispatch(message) : Promise.resolve();
    }
    const startsRun = message.type === "run" || message.type === "executePlan";
    const origin = message.conversationKey ?? conversationKey, originWorkspace=workspace;
    if (startsRun) {
      if (origin === conversationKey && removalTicket) {
        removalTicket=undefined;
        post("dismissChatRemoval",{conversationKey});
      }
      if (message.resumeFailedTurn === undefined) context.clearMentions();
      estimation?.abort();
      settledOutcome = undefined;
      steering = [];
      runRequested = true;
      busy = new AbortController();
      runningTurn = {};
    }
    const foreground = !["ready","historyPage","jobList","inbox",...usageReads].includes(message.type);
    const changesContext = startsRun ||
      ["new","resume","fork","forkLatest","openRestartOrigin","returnToRestart","chooseWorkspace","openProject","openSidebarConversation","createProject","reconnectProjectFolder","removeProjectFolder","undoProjectFolderRemoval","setup","treeUse","treePrimary","treeCreate","importChoice","importChat","setMode"].includes(message.type);
    if (changesContext || (foreground && suggestionRequest?.automatic)) suggestionRequest?.controller.abort();
    if (changesContext || ["saveMcpServer","setMcpServerEnabled"].includes(message.type)) connectionTest?.controller.abort();
    // Keep reports, previews and workspace changes in arrival order, including
    // while a native dialog is open. Stop remains available outside this queue.
    // The form discards older base checks when its title, ref or workspace
    // changes. Skip their Git reads if they haven't started yet.
    const preview = message.type==="treeBase" ? ++treePreviewRevision : undefined;
    const result = enqueue(() => {
      if (preview!==undefined && preview!==treePreviewRevision) return;
      if (message.type==="queryContext" && (origin!==conversationKey || originWorkspace!==workspace)) {
        contextQueryError(message,"The workspace or conversation changed. Search again.");
        return;
      }
      if (startsRun && origin!==conversationKey) {
        post("error",{message:"The selected conversation changed before the turn started."});
        return;
      }
      return dispatch(message);
    });
    if (startsRun) return runningTurn.done = result.finally(() => {
      runRequested = false;
      runningTurn = undefined;
      activeUsageSession = undefined;
      activeJobSession = undefined;
      busy = undefined;
      acceptsSteering = false;
      steering = [];
      if (!message[scheduledTrigger] || message.conversationKey!==conversationKey)
        post("runSettled",{conversationKey,outcome:settledOutcome});
    });
    return result;
  }
  function enqueue(action) {
    const result=pending.then(action);
    pending=result.catch(()=>{});
    return result;
  }
  function selectionTarget() {
    return workspace && !lifetime.signal.aborted && !runRequested ? conversationKey : undefined;
  }
  function attachSelection(snapshot,expectedWorkspace,expectedKey=conversationKey,unique=false,replacing) {
    if (runRequested) throw Error("Wait for the current response to finish before attaching a selection.");
    return enqueue(()=>{
      if (lifetime.signal.aborted || !workspace || !expectedWorkspace || relative(workspace,expectedWorkspace)!=="" || conversationKey!==expectedKey)
        throw Error("The conversation changed. Select the text again.");
      if (replacing?.annotation) return context.addAnnotation(snapshot,replacing.id);
      return Array.isArray(snapshot) ? context.replaceExcerpts(snapshot,replacing) : context.add(snapshot,unique);
    });
  }
  function attachPastedImages(items,expectedKey) {
    if (runRequested) throw Error("Wait for the current response to finish before pasting an image.");
    return enqueue(()=>{
      if (lifetime.signal.aborted || conversationKey!==expectedKey) throw Error("The conversation changed. Paste the image again.");
      return context.addAll(items);
    });
  }
  function attachDroppedFiles(files,expectedKey) {
    if (runRequested) throw Error("Wait for the current response to finish before adding files.");
    return enqueue(()=>{
      if (lifetime.signal.aborted || conversationKey!==expectedKey) throw Error("The conversation changed. Drop the files again.");
      return context.addFiles(files);
    });
  }
  // Keys and locations come from the main process's current draft catalogue.
  function savePrivateDraft(source,location,composer) {
    return enqueue(async()=>{
      const options={parkedWorkspace:location.workspace};
      // A named copy gets its own conversation, revision and attachment storage.
      if (location.copyName) return api.publishFirstDraft({workspace:location.workspace,
        projectId:location.projectId || null,title:location.copyName},
        (id,publish)=>context.saveTab(source,composer,source.split(".")[0]+"."+id,publish,
          {...options,keepSource:true,snapshots:location.snapshots,withoutFiles:composer.withoutFiles===true}));
      if (location.sessionId) return context.saveTab(source,composer,source,undefined,options);
      if (source===locationKey()+"."+(sessionId || "new")) throw Error("Use Save draft and close for the current first message.");
      const title=(composer.text.trim() || "Untitled draft").split(/\r?\n/,1)[0].slice(0,100);
      const [scope,id]=source.split(".");
      const saved=await api.publishFirstDraft({workspace:location.workspace,sessionId:id==="new" ? undefined : id,
        projectId:location.projectId || null,title},
        (newId,publish)=>context.saveTab(source,composer,scope+"."+newId,publish,options));
      delete promptDrafts[scope];
      return saved;
    });
  }
  function closeSavedTab(key,id,composer,discardQueue=[]) {
    return enqueue(async()=>{
      if (key!==conversationKey || !selectionTarget() || (id && id!==sessionId))
        throw Error("This conversation changed. Keep editing and try again.");
      const source=locationKey()+"."+(sessionId || "new");
      if (!id && composer) {
        const title=(composer.text.trim() || context.values()[0]?.name || "Untitled draft").split(/\r?\n/,1)[0].slice(0,100);
        const actPermissions=engine ? await permissionsForNewTurn(engine) : draftPermissions;
        return api.publishFirstDraft({workspace,sessionId,title,mode,actPermissions,customizations:draftCustomizations},
          (newId,publish)=>context.saveTab(source,composer,locationKey()+"."+newId,publish));
      }
      if (!id) throw Error("Choose a conversation to close.");
      if (composer) return context.saveTab(source,composer);
      if (!Array.isArray(discardQueue) || discardQueue.length>20) throw Error("Review the follow-up queue before closing.");
      for (const queueId of discardQueue) {
        const queued=await openQueueFiles(source,workspace,queueId);
        await queued.reset();
      }
      const discarded=await context.discardSavedTab();
      if (discarded && firstDraft) await api.setFirstDraftVisibility(workspace,sessionId,false);
      return discarded;
    });
  }
  return { handle, attachSelection, attachPastedImages, attachDroppedFiles, selectionTarget, closeSavedTab, savePrivateDraft, draftSnapshots:context.draftSnapshots, discardAttachmentDraft:context.discardParked,
    reconnectExcerpts(key,change) {
      return enqueue(()=>{
        if (!key || key!==selectionTarget()) throw Error("Return to the draft to reconnect the excerpts.");
        return context.reconnectExcerpts(change);
      });
    },
    async suspendForShutdown() {
      const turn = runningTurn;
      if (!turn) return;
      // Stop after the first journal save even if the user closed the app
      // immediately after Send. A prior manual Stop remains a cancellation.
      if (busy && !busy.signal.aborted) {
        turn.suspending = true;
        if (turn.route) busy.abort();
      }
      await turn.done;
      return turn.interrupted;
    },
    continueAfterShutdown(turn) {
      if (turn.sessionId !== sessionId || !selectionTarget()) return;
      return handle({type:"run",conversationKey,model:turn.model,profile:turn.profile,
        sideQuestion:turn.sideQuestion,forwardedPrompt:turn.forwardedPrompt,[desktopContinuation]:turn,
        prompt:"Continue the task interrupted by Desktop shutdown from its saved progress. Use the existing tool results and completed changes. Check the current state before retrying an action with an uncertain outcome."});
    },
    async queueFiles(request) {
      if (lifetime.signal.aborted) throw Error("The conversation is closed.");
      if (request.action==="commit" || request.action==="abandon") {
        const provisional=pendingQueueFiles.get(request.queueId);
        pendingQueueFiles.delete(request.queueId);
        if (provisional && request.action==="abandon") await provisional.reset();
        return;
      }
      const panel=await queuePanel(request.queueId,request.scope);
      if (request.action==="holdRemoval") {
        // Keep the existing snapshots provisional until Undo commits them or
        // the undo window expires. Tab teardown abandons provisional files too.
        if (lifetime.signal.aborted || request.scope!==locationKey()+"."+(sessionId || activeUsageSession))
          throw Error("The conversation changed. Reopen its follow-up queue.");
        pendingQueueFiles.set(request.queueId,panel);
        return {};
      }
      if (request.action==="check") {
        const items=panel.values(request.items);
        if (items.some(item=>item.kind==="image")) {
          const instance=await getEngine();
          let model=request.model || undefined;
          if (/^\s*(?:\/model|(?:please\s+)?use)(?:\s|$)/i.test(request.prompt)) {
            const estimate=await instance.estimateContext({workspace,sessionId,mode,responseDetail,prompt:request.prompt,
              model,profile:request.profile || undefined,attachments:items,customizations:draftCustomizations});
            model=estimate.requestedModel || model;
          }
          if (!instance.canRouteImages({model,profile:request.profile || undefined}))
            throw Error("Choose a model that accepts images or remove the image from this follow-up.");
        }
        return;
      }
      const result=await panel.action(request);
      if (lifetime.signal.aborted || request.scope!==locationKey()+"."+(sessionId || activeUsageSession)) {
        await panel.discardAdded(result.items);
        throw Error("The conversation changed while choosing files.");
      }
      if (request.creating && result.items.length) pendingQueueFiles.set(request.queueId,panel);
      return result;
    },
    refreshSchedule:async () => {
      if (engine && engineScope===api.getEngineScope?.() && sessionId && !lifetime.signal.aborted) await showSchedule(engine);
    },
    isRunning:()=>runRequested, activeWorkspace:()=>workspace, activeTree:()=>tree,
    activeSession:({includeRunning=false}={})=>sessionId ?? (includeRunning && runRequested ? activeUsageSession : undefined), cancel: () => {
    context.clearMentions();
    for (const panel of pendingQueueFiles.values()) void panel.reset().catch(()=>{});
    pendingQueueFiles.clear();
    estimation?.abort();
    suggestionRequest?.controller.abort();
    connectionTest?.controller.abort();
    clearTimeout(scheduleTimer); clearTimeout(cleanupTimer); cleanupTimer=undefined; lifetime.abort(); busy?.abort();
  } };
}
