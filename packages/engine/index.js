import { accountCall, formatCostSummary, inferenceUsage, matchesInferenceCause, summarizeCosts } from "./accounting.js";
import { accountBudgetReader } from "./provider-budget.js";
import { classifyRequest, completionOptions } from "./classify.js";
import { decideRoute, decisionCompletion } from "./decision-router.js";
import { fileTurnFailure, issueReporting, issueRepository, prepareIssue, publishIssue } from "./issues.js";
import { defaultProfilePath, loadProfile, listModels, modelCatalog, priceTier } from "./profile.js";
import { affordableOutputTokens, budgetPause, checkedBudget, DEFAULT_CONVERSATION_BUDGET, requestInspector } from "./request-insights.js";
import { providerReportPath, reportTranscript, turnDiagnostics, writeReport } from "./reports.js";
import { recordEmptyOutputLimit, recordOperationFailure, recordProviderFailure, safeFallbackDecision, terminalFallbackDiagnostics } from "./fallback-diagnostics.js";
import { maxReportedFinishReasons, safeProviderDetails, safeTransportDiagnostics } from "./provider-details.js";
import { automaticInputLimit, isModelExcluded, modelInputCapacity, resolveSelection, selectRoute, withRouterPriorities } from "./router.js";
import { detailInstruction, responseDetail } from "./response-detail.js";
import { agentTools, appSkillTool, availableAppSkills, customizationCatalog, customizationPreview, readAppSkill, selectedInstructions, setCustomizationEnabled } from "./customizations.js";
import { announcesToolAction, formatAnswer, generateConversationTitle, reviewEdits, taskTitle } from "./finish-turn.js";
import { reviewChanges, reviewRevisions, readProjectDiff } from "./git-review.js";
import { promptDiff } from "./review-diff.js";
import { routerPreferences } from "./router-settings.js";
import { dataHome, deleteSession, followupPreference, hasConversationRename, listSessions, organizeSession, readAccounting, readActiveSession, readHistoryPage, readManifest, readSession, replyFollowup, withActiveSession, withSession, withSuggestionSession } from "./sessions.js";
import { boundedOutputTokens, complete, estimatedProviderInput, retryOutputTokens } from "./transport.js";
import { modeCall, modeInstruction, planCompanions, planContents, resumableFailureIndex, revisePlan, stateOf, toolsForMode, validMode, workspaceToolTarget } from "./modes.js";
import { budget, compactContext, draftTokenBreakdown, estimateTokens, projected } from "./context.js";
import { listWorkflows, expandWorkflow } from "./workflows.js";
import { applyWorkerBudget, withinWorkerBudget } from "./worker-budget.js";
import { suggest, secondaryText } from "./suggestions.js";
import { memoryCall, memoryEnabled, memoryPrompt, memoryToolsFor, privateActions, projectLearningEnabled, projectLessonPrompt } from "./private-state.js";
import { appMemoryGuide } from "./app-memory.js";
import { withWorktreeRun, worktreeActions } from "./worktrees.js";
import { jobActions } from "./jobs.js";
import { projectActions, workspaceCheckSources } from "./project-actions.js";
import { jobTools, turnJobTools } from "./agent-jobs.js";
import { investigationTool, turnInvestigations } from "./investigation.js";
import {applySemanticRename} from "./semantic-rename.js";
import { captureEdit, captureEdits, diff as evidenceDiff, inspectExternalChanges, restartActions, turnPoints } from "./restart.js";
import { observedCommandChanges, workspaceEvidence } from "./workspace-evidence.js";
import { collectRules, inspectRulePath, focusOn, instructionsChanged, privateRuleFilter, privateToolArguments, rulePaths } from "./rules.js";
import fs from "node:fs/promises";
import { mailActions, pendingMail } from "./mail.js";
import { attachmentLayout, selection, readSelection, readImage, readWorkspaceImage, turnAttachments, viewImageTool } from "./attachments.js";
import { trackTurn, turnTimeline } from "./turn-activity.js";
import { visibleReplyText } from "./visible-reply.js";
import { runSideQuestion } from "./side-question.js";
import { projectContext } from "./project-context.js";
import { conversationReference, chatEvidence, chatEvidenceTool, readConversationTool, sendConversationTool } from "./chat-evidence.js";
import { jobLesson, lessonCheck, observeCheck, observeEdit, observeReplacement } from "./lesson-observations.js";
import { memoryOutcome, portable, safeSummary, skipTurnMemory, turnDecisions, workflowStep, workflowMemory } from "./turn-memory.js";
import { memoryFooterFilter } from "./memory-footer.js";
import { cancelScheduledFollowup, claimScheduledFollowup, cronJobTool, editScheduledFollowup, holdDueFollowup, manageCronJob, scheduleFollowup, scheduledFollowup, stopScheduleTool } from "./scheduled-followups.js";
import { modelFavorites } from "./model-favorites.js";
import { consultModel, consultModelTool, requireModel, turnModel, workerRoute } from "./model-operation.js";
import { modelMessagePlan } from "./model-messages.js";
import { applyDraftPermissions, checkedPermissions, checkPreviousPermissions, readActDefaults, sessionPermissions, writeActDefaults } from "./act-permissions.js";
import { createMcpTools } from "./mcp.js";
import { adoTools, adoToolText } from "./ado.js";
import { listConnections, saveConnection, testConnection } from "./ado-connections.js";
import { mcpProfileSettings } from "./mcp-settings.js";
import { webSearchTool, webSearchProposal, searchWeb } from "./web-search.js";
import { expandJournal, inferenceMetric, inferencePage, lastMessageIndex, openingPrompt, promptExchange, promptHistory, saveSubagent, saveTurnWork, subagentConversation } from "./history.js";
import { trackSubagents } from "./subagents.js";
export { readSelection, readImage };

function projectionLimit(selection,entry) {
  const capacity=modelInputCapacity(entry ?? {});
  const multiplier=Math.max(1,selection.group.contextMultiplier ?? 1);
  return Math.min(automaticInputLimit(selection,entry?.id),Math.floor(capacity/multiplier));
}

function userMessage(prompt, attachments) {
  if (typeof prompt !== "string" || (!prompt.trim() && !attachments.images.length)) throw new Error("Provide a prompt.");
  const content = (prompt.trim() ? [prompt,...attachments.sections] : attachments.sections).join("\n\n");
  if (Buffer.byteLength(content) > 1024 * 1024) throw new Error("The prompt and attachments exceed 1 MiB.");
  return { role: "user", content };
}

function conversationCost(session, includeModels = false) {
  const {models,...summary} = summarizeCosts(session.ledger || [],session.archivedCosts);
  const partialHistory = session.partialCostHistory || !Array.isArray(session.ledger);
  const display = formatCostSummary(summary) + (partialHistory ? " Earlier calls have no accounting data." : "");
  return { ...summary, partialHistory, display, ...(includeModels && {models}),
    ...(session.spendingBudget && {budget:session.spendingBudget}) };
}

// Earlier tool calls did not record their source. A cost checkpoint combines
// all operation kinds and statuses, so every archived model is a possible owner.
function legacyToolOwner(session) {
  if (session.partialCostHistory || !Array.isArray(session.ledger)) return;
  const archive = session.archivedCosts;
  let owner;
  if (archive) {
    const row = archive.models?.[0];
    if (archive.importedTotals || archive.models?.length !== 1 || !row || row.importedTotals ||
        !Number.isSafeInteger(archive.calls) || archive.calls < 1 || row.calls !== archive.calls ||
        (session.ledgerOffset !== undefined && session.ledgerOffset !== archive.calls) ||
        typeof row.model !== "string" || !row.model) return;
    owner = row.model;
  }
  for (const entry of session.ledger) {
    if (!entry || entry.kind === "import" || entry.kind === "import-total") return;
    if ((entry.kind && entry.kind !== "completion") || entry.status === "failed") continue;
    if (typeof entry.model !== "string" || !entry.model || (owner && owner !== entry.model)) return;
    owner = entry.model;
  }
  return owner;
}

function meteredProvider(config, session, save, {inspector,root,previewFilter,approveBudget,onUsageChanged,recordedFailures,activeTurn,standaloneHome}) {
  if (!Array.isArray(session.ledger)) { session.ledger = []; session.partialCostHistory = true; }
  let writing = Promise.resolve();
  function write(action) {
    const operation = writing.then(action);
    writing = operation.catch(() => {});
    return operation;
  }
  async function recordAuxiliaryFailure(kind,failure,recovery) {
    const owner = activeTurn ?? session;
    const entry = recordOperationFailure(owner,kind,failure,recovery);
    if (!standaloneHome || !entry) return;
    try {
      const report = await writeReport({home:standaloneHome,config,workspace:root,session,cost:conversationCost(session),
        automatic:true,standaloneFailure:entry,description:"A provider request failed during a standalone operation."});
      session.lastProviderReportId = report.reportId;
    } catch {
      // The session ledger and its operation history still retain the failure.
    }
  }
  async function record(entry, emptyOutputLimit, operationRecovery) {
    await write(async ()=>{
      session.ledger.push(entry);
      if (entry.failure && entry.kind !== "completion") await recordAuxiliaryFailure(entry.kind,entry.failure,operationRecovery);
      // The ledger may be archived, and later suggestions and side questions have their own calls.
      const turn = entry.kind === "completion" && session.restartTurns?.at(-1);
      if (turn) {
        const reasons = turn.providerFinishReasons ??= [];
        if (reasons.length === maxReportedFinishReasons) {
          reasons.shift();
          turn.earlierFinishReasonsOmitted = true;
        }
        reasons.push(entry.finishReason ?? null);
        if (entry.failure) turn.lastFailedCompletion = entry.failure;
        if (emptyOutputLimit) recordEmptyOutputLimit(turn, emptyOutputLimit);
      }
      return save();
    });
    notifyUsage();
  }
  function notifyUsage() {
    onUsageChanged?.({sessionId:session.sessionId,cost:conversationCost(session,true)});
  }
  let pendingApproval, refused;
  async function raise(pause,signal) {
    const approved=pause.next>pause.spent && pause.next<=Number.MAX_SAFE_INTEGER && await approveBudget?.(pause);
    signal?.throwIfAborted();
    if (approved !== true) {
      refused=Object.assign(Error("Conversation budget reached ("+pause.currency+" "+pause.amount+
        "). Raise the threshold in Usage to continue."),{code:"BUDGET_REACHED"});
      throw refused;
    }
    await write(()=>{
      session.spendingBudget=checkedBudget({currency:pause.currency,amount:pause.next});
      return save();
    });
    notifyUsage();
  }
  return async (kind, options) => {
    const model = config.models.find(entry => entry.id === options.model) ?? {};
    const { pricing, promptCache } = model;
    // Concurrent investigators may finish and record spend while the user
    // reviews a raise. Recheck immediately before dispatching the next call.
    const desiredOutput = options.outputTokenLimit;
    while (session.spendingBudget && priceTier(model)!=="free") {
      options.signal?.throwIfAborted();
      if (refused) throw refused;
      const budget = session.spendingBudget;
      const cost = conversationCost(session);
      let pause = budgetPause(budget,cost);
      if (options.writableInputTokens !== undefined) {
        const {outputTokens,minimumCost} = affordableOutputTokens(pricing,budget,cost,options.writableInputTokens,desiredOutput);
        if (outputTokens > 0) options.outputTokenLimit = outputTokens;
        else if (!pause || pause.next - pause.spent < minimumCost) {
          const spent = cost.currencies.find(item => item.currency === budget.currency)?.total ?? 0;
          pause = {...budget,spent,next:Number((Math.max(budget.amount,spent + minimumCost) + budget.amount).toPrecision(15)),display:cost.display};
        }
      }
      if (!pause && !pendingApproval) break;
      pendingApproval ??= raise(pause,options.signal).finally(()=>{pendingApproval=undefined;});
      await pendingApproval;
      options.beforeDispatch?.();
    }
    options.beforeDispatch?.();
    let response;
    const onRequest = body => {
      inspector.capture(root,session.sessionId,kind,body,previewFilter());
      options.onDispatch?.();
    };
    const started = performance.now();
    try {
      response = kind === "routing-decision" ? await decisionCompletion({...options,onRequest}) :
        await complete({ ...options, onRequest, promptCache, cacheHistory: kind === "completion" || kind === "investigation" });
    }
    catch (error) {
      if (error.requestStarted) {
        const timedOut = options.operationTimeout?.aborted && !options.callerSignal?.aborted;
        const cancelled = !timedOut && (error.name === "AbortError" || (kind === "routing-decision" && options.signal?.aborted));
        const entry = accountCall({model:options.model, kind, status:"failed", usage:error.usage, pricing, durationMs:Math.round(performance.now()-started),
          finishReason:error.providerFinishReason, failure:{
            type:cancelled ? "caller_cancelled" : timedOut || error.name === "ProviderError" ? "provider" : undefined,
            ...safeTransportDiagnostics(error), ...(timedOut && {transportReason:"timeout"}),providerDetails:error.providerDetails, httpStatus:error.status,
            retryable:error.retryable, finishReason:error.providerFinishReason,
            fallbackDecision:cancelled ? {reason:"cancelled",remainingCandidates:options.remainingCandidates} : error.fallbackDecision,
          }});
        if (entry.failure) recordedFailures?.set(error, entry.failure);
        const recovery = !cancelled && (timedOut || error.name === "ProviderError") ? options.operationRecovery?.(error) : undefined;
        await record(entry,undefined,recovery);
      }
      throw error;
    }
    if (options.writableInputTokens !== undefined) response.effectiveOutputLimit = options.outputTokenLimit;
    if (kind === "completion" && response.finishReason === "length" && !response.text?.trim() && !response.toolCalls?.length) {
      response.emptyOutputLimit = {finishReason:response.providerFinishReason, ...safeTransportDiagnostics(response)};
    }
    await record(accountCall({ model: options.model, kind, usage: response.usage, pricing, durationMs:Math.round(performance.now()-started),
      finishReason:response.providerFinishReason }), response.emptyOutputLimit);
    if (kind !== "completion") {
      let recorded = false;
      response.recordUnusable = async recovery => {
        if (recorded) return;
        recorded = true;
        await write(async ()=>{
          await recordAuxiliaryFailure(kind,{type:"provider",...safeTransportDiagnostics(response),
            transportReason:"invalid_response",finishReason:response.providerFinishReason},recovery);
          return save();
        });
      };
    }
    return response;
  };
}

async function saveProviderReport(home,config,workspace,session,save,previousTurn) {
  const turn = session.restartTurns?.at(-1);
  if (!turn || turn === previousTurn || !(turn.lastFailedCompletion || turn.providerFailures?.length ||
      turn.emptyOutputLimits?.length || turn.operationFailures?.length)) return {};
  try {
    const report = await writeReport({home,config,workspace,session,cost:conversationCost(session),automatic:true,
      description:"A provider request failed or reached its output limit during this turn."});
    turn.providerReportId = session.lastProviderReportId = report.reportId;
    await save();
    return {lastProviderReportId:report.reportId};
  } catch {
    // The turn is already saved. An optional local report must never replay it.
    return {providerReportUnavailable:true};
  }
}

const readTools = new Set(["read_file","view_image","search_workspace","editor_context","recall_memory","chat_evidence","project_read","project_search","list_jobs","job_output"]);
const parallelReads = new Set(["read_file","search_workspace","project_read","project_search"]);
function imageRoute(config, request) {
  const routing={...request,hasImages:true,diagnostic:true};
  return applyWorkerBudget(resolveSelection(config,routing),selectRoute(config,routing),[],[],true);
}

// Keep a working model for this operation. Let a newly eligible higher
// priority candidate or a required context-overflow recovery follow the router.
function continueRoute(route, active, priorCandidates) {
  const index = route.candidates.indexOf(active);
  if (index <= 0 || route.excluded.context.includes(active) ||
      route.candidates.slice(0,index).some(id=>!priorCandidates.includes(id))) return route;
  return {...route,model:active,candidates:[active,...route.candidates.filter(id=>id!==active)]};
}

// Tool IDs belong to one assistant message. Some providers reuse them in later turns.
function interruptedToolResults(messages, end = messages.length) {
  const answered = new Set();
  let i = end - 1;
  while (messages[i]?.role === "tool") {
    answered.add(messages[i].tool_call_id);
    i--;
  }
  const calls = messages[i]?.tool_calls ?? [];
  return calls.filter(call => !answered.has(call.id)).map(call => ({
    role:"tool",tool_call_id:call.id,content:"Interrupted. Inspect the workspace before proposing another edit."
  }));
}

function approvalFor(automatic, manual, guard) {
  if (!automatic) return manual;
  return guard === undefined ? () => true : guard;
}

async function runConversation(config, home, session, root, save, request, input) {
  const timeline = turnTimeline(input.work,input.onWorkStep);
  input = {...input,timeline};
  for (const [key,label] of Object.entries({approveEdit:"Edit",approveCommand:"Command",approveRead:"Read",
    approveAdo:"Azure DevOps",approveMcp:"MCP",approveWeb:"Web search",approveBudget:"Raise budget"})) {
    if (input[key]) input[key] = timeline.approval(label,input[key]);
  }
  const permissions = session.mode === "act" ? sessionPermissions(session) : undefined;
  const mcp = permissions && input.toolsEnabled !== false ? createMcpTools(config.mcpServers,{
    workspace:root, signal:input.signal, approve:approvalFor(permissions.mcp,input.approveMcp,input.allowAutoMcp),
  }) : undefined;
  try { return await runTurn(config,home,session,root,save,request,input,permissions,mcp); }
  finally { await mcp?.close(); }
}

async function runTurn(config, home, session, root, save, request, input, permissions, mcp) {
  const { profile, onText, signal, features = {}, toolsEnabled = true } = input;
  const directive = input.executePlan ? undefined : turnModel(config,input.prompt);
  const model = directive?.model ?? input.model;
  const reviewer = input.reviewModel ?? config.diffReview?.model;
  if (reviewer !== undefined && !config.models.some(entry => entry.id === reviewer)) throw Error("Unknown diff review model.");
  const approveEdit = approvalFor(permissions?.edit,input.approveEdit,input.allowAutoEdit);
  const approveCommand = approvalFor(permissions?.commands,input.approveCommand,input.allowAutoCommand);
  const attachment=input.prepared;
  const workspaceImages=[];
  const imageMessagesByCallGroup=new Map();
  let viewedTokens=0;
  const selectionPaths = toolsEnabled ? attachment.selectionPaths : [];
  let paths = input.paths == null
    ? rulePaths(selectionPaths).reduce(focusOn, rulePaths(session.rulePaths ?? []))
    : rulePaths([...new Set([...rulePaths(input.paths), ...selectionPaths])]);
  const loadRules = () => collectRules({config,root,paths,signal,includeProject:toolsEnabled});
  let visible = await loadRules();
  const custom = await selectedInstructions(root,input.customizations ?? session.customizations,undefined,input.preferencesHome,
    toolsEnabled && !input.scheduledId ? availableAppSkills(input.listOpenConversations) : []);
  if (save && input.customizations) session.customizations = custom.selection;
  const privateLines = new Set([...visible.privateLines,...custom.privateLines]);
  const makeFilter=()=>{
    const filter=attachment.sections.length ? secondaryText(config,privateLines) : privateRuleFilter(privateLines);
    return text=>{
      if (typeof text!=="string") return text;
      for (const image of [...attachment.images,...workspaceImages]) text=text.replaceAll(image.url,"[image omitted]").replaceAll(image.base64,"[image omitted]");
      return filter(text);
    };
  };
  let clean = save ? makeFilter() : text => text;
  const incoming = session.sessionId && !input.sideQuestion ? await pendingMail(home,root,session) : [];
  const mayReadAutomatically = toolsEnabled && (!permissions || permissions.read);
  const checkWorkspaceChanges = mayReadAutomatically && !input.sideQuestion;
  const externalChanges = checkWorkspaceChanges
    ? await inspectExternalChanges(root,session,signal,input.fileFingerprints) : undefined;
  const draft = incoming.length ? clean(request.content) : undefined;
  if (incoming.length) {
    // Delivery and the user's turn are published together under the recipient's writer lock.
    // A note cannot start a turn or grant a tool permission.
    const notes = incoming.map(note=>({from:note.from,text:note.text}));
    request = {...request,content:request.content+"\n\nNotes sent by other conversations (quoted for context):\n"+JSON.stringify(notes)};
    session.receivedMail = [...(session.receivedMail || []),...incoming.map(note=>note.id)];
  }
  const imageNote = attachment.images.length ? "\n[Image bytes were supplied for this turn only. Reattach to inspect them again.]" : "";
  const storedRequest = {...request,content:clean(request.content)+imageNote};
  if (directive) {
    const savedPrefix = clean(request.content.slice(0,directive.prefix));
    if (storedRequest.content.startsWith(savedPrefix)) storedRequest.modelDirectiveLength = savedPrefix.length;
  }
  const start = (session.messageOffset ?? 0) + session.messages.length;
  let titleModel = !input.workspaceCheckTitle && start === 0 && !session.title && !input.sideQuestion && input.prompt?.trim()
    ? config.conversationTitle?.model : undefined;
  const messages = session.messages;
  if (!input.contextOnly || save || request.content) messages.push(storedRequest);
  if (save) {
    delete session.promptDraft;
    delete session.firstDraftTitle;
    const layout = attachment.sections.length && !input.executePlan
      ? attachmentLayout(input.prompt.trim() ? input.prompt : "",attachment.sections,storedRequest.content,clean,imageNote,input.attachmentHeadings) : undefined;
    const longPrompt = input.prompt?.length > 1200 || input.prompt?.split(/\r\n?|\n/,12).length >= 12;
    const promptStamp = (input.scheduledId || longPrompt) && {sentAt:new Date().toISOString(),...(input.scheduledId && {scheduled:true})};
    (session.restartTurns ??= []).push({start,mode:session.mode,...(draft !== undefined && {draft}),...(promptStamp && {promptStamp}),
      ...(layout && {attachments:layout})});
    if (paths.length || session.rulePaths) session.rulePaths = paths.filter(name => clean(name) === name);
    session.title ||= input.workspaceCheckTitle || taskTitle(storedRequest.content.slice(storedRequest.modelDirectiveLength || 0).trim(),config.models).slice(0,100) || storedRequest.content.trim().slice(0,100);
    session.outcome = "in_progress";
    delete session.failure;
    await save();
    input.onTurnSaved?.({model,profile});
    if (promptStamp) input.onPromptStamp?.(promptStamp);
    input.onUsageChanged?.({sessionId:session.sessionId});
    if (layout) input.onAttachmentReceipt?.({index:start,text:storedRequest.content,attachments:layout});
  }

  const scope = {home:input.preferencesHome,projectMemoryHome:input.projectMemoryHome, workspace:root, config};
  let notes = "", lessons = "";
  const manualPrivateText = new Set();
  const lessonPrivateText = new Set();
  let redactManualNotes = text=>text;
  let redactLessonText = text=>text;
  const redactWorkerNotes = text=>redactLessonText(redactManualNotes(text));
  const secondaryFilter = ()=>secondaryText(config,[...privateLines,...manualPrivateText,...lessonPrivateText]);
  const timeline = input.timeline;
  timeline.setFilter(text=>secondaryFilter()(clean(text)));
  function captureWorkerNotes(selected) {
    const previousManual = manualPrivateText.size;
    const previousLessons = lessonPrivateText.size;
    for (const {text,privateFields} of selected) {
      // Workers can quote an individual line or return it inside a JSON tool result.
      for (const part of [text,...text.split(/\r?\n/),...(privateFields ?? [])].map(value=>value.trim()).filter(Boolean)) {
        const scopeText = privateFields ? lessonPrivateText : manualPrivateText;
        scopeText.add(part);
        scopeText.add(JSON.stringify(part).slice(1,-1));
      }
    }
    if (manualPrivateText.size !== previousManual)
      redactManualNotes = privateRuleFilter(manualPrivateText,"[private memory]");
    if (lessonPrivateText.size !== previousLessons)
      redactLessonText = privateRuleFilter(lessonPrivateText,"[private memory]");
  }
  const memoryAllowed = toolsEnabled && await memoryEnabled(scope);
  const editor = toolsEnabled && input.editorTools;
  const project = projectContext(toolsEnabled ? session.projectRoots : [],home,input.preferencesHome);
  const editorDefinition=editor?.definitions?.find(tool=>tool.type==="function" && tool.function?.name==="editor_context");
  const renameDefinition = permissions && !input.sideQuestion && editor?.prepareRename &&
    editor.definitions.find(tool=>tool.function?.name==="rename_symbol");
  const ado = adoTools(toolsEnabled && input.allowAdo?.() !== false ? await listConnections(input.preferencesHome,root) : [],{
    root,signal,act:!!permissions && !input.sideQuestion,approve:input.approveAdo,
  });
  const memoryTools = memoryToolsFor(scope.projectMemoryHome);
  const collectionExclusion = input.sideQuestion ? "sideQuestion" : input.scheduledId ? "scheduled" :
    input.allowTurnMemory===false ? "restricted" : !toolsEnabled ? "toolsDisabled" : !memoryAllowed ? "disabled" :
    !(await privateActions(scope).memorySettings({workspace:root})).learnFromTurns ? "learningOff" : undefined;
  const collectTurn=!collectionExclusion;
  const permittedMemory=collectTurn ? memoryTools : memoryTools.filter(tool=>tool.function.name==="recall_memory");
  const availableTools = toolsEnabled ? [...toolsForMode(session.mode), ...(memoryAllowed ? [...permittedMemory,chatEvidenceTool] : []),
    investigationTool, consultModelTool, ...ado.definitions,
    ...project.tools, ...(editorDefinition?[editorDefinition]:[]), ...(renameDefinition?[renameDefinition]:[]), ...(mcp?.definitions ?? []),
    ...(permissions ? [webSearchTool,...jobTools] : jobTools.filter(tool=>readTools.has(tool.function.name)))] : [];
  if (custom.appSkills.length) availableTools.push(appSkillTool(custom.appSkills));
  if (toolsEnabled && input.peerConversation && !input.scheduledId) {
    availableTools.push(readConversationTool);
    if (permissions && !input.sideQuestion) availableTools.push(sendConversationTool);
  }
  if (toolsEnabled && input.stopSchedule) availableTools.push(stopScheduleTool);
  if (toolsEnabled && !input.sideQuestion && !input.scheduledId) availableTools.push(cronJobTool);
  const effectiveRequest = directive ? {...request,content:request.content.slice(directive.prefix)} : request;
  if (toolsEnabled && imageRoute(config,{...features,model,profile,mode:session.mode,prompt:effectiveRequest.content,
    estimatedTokens:0}).candidates.length) availableTools.push(viewImageTool);
  const availableNames=availableTools.map(tool=>tool.function.name);
  if (!save && input.catalogPreview) return availableNames;
  const permittedNames=new Set(agentTools(custom.tools,availableNames));
  const tools=availableTools.filter(tool=>permittedNames.has(tool.function.name));
  // Only this turn's provider view sees the observations. Routing, the journal
  // and resumed conversations use the original request.
  const changeNotice = externalChanges?.changes.length ? "\n\nWorkspace changes (quoted data):\n"+JSON.stringify(externalChanges.changes) : "";
  const providerRequest = changeNotice ? {...effectiveRequest,content:effectiveRequest.content+changeNotice} : effectiveRequest;
  const live = new Map([[storedRequest,providerRequest]]);
  const legacyToolModel = messages.some(message => message.tool_calls && !message.toolCallModel)
    ? legacyToolOwner(session) : undefined;
  const liveMessage = message => {
    if (live.has(message)) return live.get(message);
    if (message.tool_calls && !message.toolCallModel && legacyToolModel)
      return {...message,toolCallModel:legacyToolModel};
    // Keep the journal's original draft for display and restart. Replay its
    // original task even if the configured model aliases have since changed.
    if (message.role === "user" && Number.isSafeInteger(message.modelDirectiveLength))
      return {role:"user",content:message.content.slice(message.modelDirectiveLength)};
    return message;
  };
  function repeatsToolResult(answer) {
    const text=answer.trim();
    // A file or command can itself contain a first-person status update.
    // Only match evidence obtained after the user's latest request or correction.
    for (let i=messages.length-1; i>=0 && messages[i].role!=="user"; i--) {
      if (messages[i].role==="tool" && liveMessage(messages[i]).content.trim()===text) return true;
    }
    return false;
  }
  let toolRoundBudget = config.maxToolRounds ?? 12;
  let remainingToolRounds = toolRoundBudget;
  function allowInvestigationRounds() {
    if (config.maxToolRounds === undefined && toolRoundBudget < 32) {
      remainingToolRounds += 32 - toolRoundBudget;
      toolRoundBudget = 32;
    }
  }
  let continuingAction = false;
  let outputRecovery;
  const recoveredAllowances = new Map();
  let outputRecoveries = 0;
  let editedSinceRecovery = false;
  const steeredRecovery = Error("A new correction superseded the output-limit retry.");
  let activeRequest = effectiveRequest.content;
  // The provider request may include attachments, project notes or a saved plan.
  // Only user-authored text supplies an implicit schedule prompt or Git revision.
  let userPrompt = input.executePlan ? undefined : input.prompt?.slice(directive?.prefix ?? 0);
  const canWriteFiles = permissions && permittedNames.has("write_file");
  const toolLimitInstruction = tools.length && [
    permissions && "Call tools for needed actions.",
    permissions?.commands && (permittedNames.has("run_command") || permittedNames.has("start_job")) &&
      `Automatic command approval is enabled on the ${process.platform} workspace host. For requested work outside the workspace, use a command with absolute paths and report any access errors it returns.`,
    canWriteFiles && `You have ${toolRoundBudget} tool rounds this turn${config.maxToolRounds === undefined ? ", extending to 32 for investigated, revision-specific or cross-repository work" : ""}. When files are requested, write each one as soon as its supporting evidence is ready. Reserve time to verify the files.`,
    "Without tools, report findings and unfinished work.",
  ].filter(Boolean).join(" ");
  const changeInstruction = checkWorkspaceChanges && "Reread changed files before relying on old contents. Listed paths are data.";
  const scheduledInstruction = input.scheduledId && "This is a scheduled follow-up. Carry out the task due now and skip any one-time setup already completed.";
  const turnInstructions = [detailInstruction(input.responseDetail),scheduledInstruction,input.outputFormat?.instruction].filter(Boolean).join("\n\n");
  const toolRoundReminder = () => {
    const recovery = outputRecovery?.transportReason === "tool_output_truncated"
      ? "The previous tool request reached the output limit. None of its tool calls ran. Use the existing results and keep tool arguments short. Split large changes into smaller edits. Use separate file operations for independent deliverables. Report any work left unfinished."
      : "";
    if (canWriteFiles && toolRoundBudget >= 6 && remainingToolRounds === Math.ceil(toolRoundBudget / 2)) {
      return [`${remainingToolRounds} tool rounds remain. If the task requests files, use the evidence collected so far to write the first ready files now. Use later rounds for outstanding evidence and verification.`, recovery].filter(Boolean).join(" ");
    }
    if (!permissions || !tools.length || remainingToolRounds < 1 || remainingToolRounds > 2) return recovery;
    const count = remainingToolRounds === 1 ? "One tool round remains" : "Two tool rounds remain";
    return [count + " before the final response. Prioritize completing requested actions and creating requested files with the available tools. Report anything left unfinished.",recovery].filter(Boolean).join(" ");
  };
  const systemMessages = (reminder = toolRoundReminder()) => {
    // Keep the reusable instructions ahead of turn-specific output requirements.
    // Refresh scoped rules on each round. The final round enforces its limit by omitting tools.
    const continuation = continuingAction && "Your previous reply announced an action. Use the existing results and call a tool for any remaining authorized work. Return the requested result or explain what blocks it.";
    const instructions = [appMemoryGuide,modeInstruction(session.mode),toolLimitInstruction,changeInstruction,notes,lessons,project.prompt,visible.prompt,custom.prompt,continuation,reminder,turnInstructions].filter(Boolean).join("\n\n");
    return instructions ? [{role:"system",content:instructions}] : [];
  };
  const providerMessages = (includeImages=false, includeRoundWarning=true) => {
    const history = projected(session,session.compaction,message => {
      if (includeImages && attachment.images.length && message===storedRequest)
        return {...providerRequest,content:[{type:"text",text:providerRequest.content},...attachment.images.map(image=>({type:"image_url",image_url:{url:image.url}}))]};
      return liveMessage(message);
    });
    const result = [];
    for (const [index,message] of history.entries()) {
      result.push(message);
      // Old journals may have an unanswered call before a later user turn.
      // Keep the repair in the provider view to preserve saved message indices.
      if ((message.tool_calls || message.role === "tool") && history[index+1]?.role !== "tool")
        result.push(...interruptedToolResults(history,index+1));
    }
    if (includeImages && imageMessagesByCallGroup.size) {
      const compactedImages=[];
      for (const [assistant, imageMessage] of imageMessagesByCallGroup) {
        const owner=result.indexOf(assistant);
        if (owner<0) {
          compactedImages.push(imageMessage);
          continue;
        }
        let next=owner+1;
        while (result[next]?.role==="tool") next++;
        result.splice(next,0,imageMessage);
      }
      // Compaction can remove an entire tool cycle. Keep its live images with
      // the summary while later tool cycles continue to append to the prefix.
      if (compactedImages.length) result.splice(result.indexOf(history[0])+1,0,...compactedImages);
    }
    // After tool results, put the reminder at the end so earlier messages remain cacheable.
    // Keep an actual user request, image or steering correction last when one is present.
    const emptyLimitHint = outputRecovery?.emptyOutputLimit &&
      "Your last response reached its output limit before returning an answer or calling a tool. Use the existing results. " +
      (remainingToolRounds && tools.length ? "If work remains, make one short, complete tool call now. " : "") +
      "Return a concise answer and identify anything unfinished.";
    const reminder = includeRoundWarning ? [emptyLimitHint,toolRoundReminder()].filter(Boolean).join(" ") : "";
    const afterTools = result.at(-1)?.role === "tool";
    if (reminder && afterTools) result.push({role:"user",content:reminder});
    return [...systemMessages(afterTools ? "" : reminder), ...result];
  };
  const toolTokens = tools.length ? estimateTokens(tools) : 0;
  const extraInputTokens = () => attachment.tokens + viewedTokens + (remainingToolRounds ? toolTokens : 0);
  const estimateInput = (includeRoundWarning=true) => estimateTokens(providerMessages(false,includeRoundWarning)) + extraInputTokens();
  const routing = { stickyModelId:session.lastModel, ...features, prompt:effectiveRequest.content, profile, model, mode:session.mode,
    hasImages:attachment.images.length>0 || features.hasImages, estimatedTokens:estimateInput() };
  // Resolve aliases and the candidate pool against the actual draft before spending its memory budget.
  // If only context size excludes a model, compacting the request can still make that model eligible.
  const selection = resolveSelection(config,routing);
  const inputLimitFor = id => projectionLimit(selection,config.models.find(entry=>entry.id===id));
  const experiment = selection.group.decisionRouter;
  const selectMain = diagnostic => {
    const route = selectRoute(config,{...routing,diagnostic});
    return experiment ? applyWorkerBudget(selection,route,providerMessages(),tools,routing.hasImages) : route;
  };
  const compactableModel = route => route.excluded.context[0] ?? route.excluded.automaticInputLimit?.[0];
  const initialRoute = selectMain(true);
  const memoryModel = initialRoute.model ?? compactableModel(initialRoute);
  // Only an explicit correction in the user's own message is a learning event.
  // Attachments, model replies, previews and quoted tool output cannot author one.
  async function captureProjectCorrection(text, messageIndex) {
    if (!save || input.sideQuestion) return;
    const correction = /^Project correction:[ \t]*([^\r\n]+)\r?\nTarget:[ \t]*([^\r\n]+)(?:\r?\nConfirmed fix:[ \t]*([^\r\n]+))?$/i.exec(text?.trim());
    if (correction && await projectLearningEnabled(scope)) {
      const [,symptom,target,remedy] = correction;
      await privateActions(scope).correctProjectLesson({workspace:root,eventId:session.sessionId+":"+messageIndex+":correction",
        sessionId:session.sessionId,turnId:start,symptom:clean(symptom),target:clean(target),remedy:remedy && clean(remedy),confirmed:Boolean(remedy)});
    }
  }
  if (!input.executePlan) await captureProjectCorrection(input.prompt,start);
  async function refreshProjectLessons(diagnostic, selected = memoryModel) {
    if (!selected) return;
    const onNotes = save && captureWorkerNotes;
    const query = [activeRequest, ...paths, diagnostic].filter(Boolean).join("\n");
    try {
      lessons = await projectLessonPrompt({...scope,query,model:selected,platform:process.platform,onNotes});
    } catch {
      // Private history may be temporarily unreadable. Keep the primary task usable.
      lessons = "Saved project lessons could not be read for this turn.";
    }
    const usedBytes = lessons ? Buffer.byteLength(JSON.stringify(lessons)) + 4 : 0;
    notes = await memoryPrompt({...scope,prompt:activeRequest,model:selected,usedBytes,onNotes});
    routing.estimatedTokens = estimateInput();
  }
  await refreshProjectLessons();
  // Drafts use a private in-memory snapshot. Stop before classification, compaction, or a provider call.
  if (!save) {
    const preview = notes || lessons ? selectMain(true) : initialRoute;
    const model = preview.model ?? compactableModel(preview);
    const entry = config.models.find(item => item.id === model);
    const autoLimit = automaticInputLimit(selection,model);
    const limit = projectionLimit(selection,entry);
    // Choosing a concrete picker model keeps the draft's preset, even if a directive names another router.
    const pickerPreset = resolveSelection(config,{profile}).group;
    return {estimatedTokens:routing.estimatedTokens, toolTokens, imageTokens:attachment.tokens,
      breakdown:draftTokenBreakdown(providerMessages(),{draft:providerRequest,changeNotice,sections:attachment.sections,
        attachments:input.attachments ?? [],images:attachment.images,rules:visible.prompt,customizations:custom.prompt,appMemory:appMemoryGuide,memory:notes,lessons,
        toolTokens:remainingToolRounds ? toolTokens : 0}),
      pickerContextMultiplier:pickerPreset.contextMultiplier ?? 1,
      ...(directive && {requestedModel:directive.model,modelDirectiveRange:directive.range}),
      model,inputLimit:Number.isFinite(limit) ? limit : null,contextWindow:entry?.contextWindow ?? null,
      compactAt:model ? Math.min(autoLimit+1,Math.ceil(budget(config,model,selection.group.contextMultiplier) * (config.compaction?.threshold ?? .9))) : null,
      overBudget:Boolean(!preview.candidates.length && (preview.excluded.workerBudget?.length || preview.excluded.automaticInputLimit?.length)) ||
        preview.excluded.context.length>0 && preview.candidates.every(id=>preview.excluded.context.includes(id))};
  }
  const { activity } = input;
  if (custom.loadedSkills.length) activity.phase("skillsLoaded",{skills:custom.loadedSkills});
  const recordedFailures = new WeakMap();
  const trackedCall = meteredProvider(config, session, save, {inspector:input.inspector,root,recordedFailures,activeTurn:session.restartTurns.at(-1),approveBudget:input.approveBudget,onUsageChanged:input.onUsageChanged,
    previewFilter:()=>{
      const redact=secondaryText(config,[...privateLines,...[notes,lessons].filter(Boolean)]);
      return text=>redactWorkerNotes(redact(clean(text)));
    }});
  const decisionOptions = {signal,cache:new Map(),complete:options=>trackedCall("routing-decision",options)};
  function choose(request,route,task) {
    if (!experiment || route.candidates.length <= 1) return route;
    const redact = secondaryText(config,privateLines);
    return decideRoute(config,{...request,decisionPrompt:redact(clean(task))},route,decisionOptions);
  }
  const previousTurn = session.restartTurns.at(-2);
  const allowModelMessages = !input.executePlan && !directive && !attachment.sections.length && !attachment.images.length;
  const planMessages = (prompt,previous) => allowModelMessages && modelMessagePlan(config,prompt,routing,previous);
  let dispatch = planMessages(userPrompt,previousTurn?.endIndex === start-1 && !input.sideQuestion && !input.scheduledId
    ? previousTurn.pendingModelMessages : undefined);
  async function chooseWorker(task,requested,messages,definitions,previous,investigation = false) {
    const tokens = estimateTokens(messages) + (definitions?.length ? estimateTokens(definitions) : 0);
    const worker = workerRoute(config,routing,{draft:userPrompt ?? "",requested,task,tokens,
      callerModel:choice.candidates[current],assignedModels:dispatch?.assignedModels});
    const {request} = worker;
    const route = experiment ? applyWorkerBudget(resolveSelection(config,request),worker.route,messages,definitions) : worker.route;
    if (!route.candidates.length) throw Error("The delegated request exceeds the automatic worker input budget.");
    let candidates = route.candidates;
    if (investigation) candidates = candidates.filter(id=>tokens <= budget(config,id));
    if (!candidates.length) throw Error("The investigation reached the selected model's context limit.");
    const eligible = {...route,candidates,model:candidates[0]};
    if (previous) return continueRoute(eligible,previous.model,previous.candidates);
    // The full consultation can include a source excerpt. The chooser sees a
    // short task label, and the worker still receives its original task.
    const label = task.trim().slice(0,240).split(/[\r\n]/,1)[0];
    return choose(request,eligible,label);
  }
  async function applySteering() {
    const waiting = input.steering?.pending() ?? [];
    if (!waiting.length) return false;
    recoveredAllowances.clear();
    editedSinceRecovery = false;
    for (const item of waiting) {
      const current = {role:"user",content:item.text};
      const stored = {...current,content:clean(item.text),steering:true};
      messages.push(stored);
      live.set(stored,current);
      activeRequest = current.content;
      learningPrompt=item.text;
      learningIndex=lastMessageIndex(session);
      nominated.clear();
      successfulSteps.length=0;
      userPrompt = item.text;
      dispatch = planMessages(userPrompt);
      await captureProjectCorrection(item.text,lastMessageIndex(session));
    }
    await refreshProjectLessons(undefined,choice.candidates[current]);
    await save();
    fullText = "";
    continuingAction = false;
    input.steering.received(waiting);
    return true;
  }
  const canLearn = memoryAllowed && !input.sideQuestion;
  const nominated=new Map();
  let learningPrompt=input.executePlan ? "" : input.prompt;
  let learningIndex=start;
  const successfulSteps=[];
  const learnText = text => redactManualNotes(secondaryText(config,privateLines)(clean(text)));
  let observationNumber = 0, learningUnavailable = false;
  async function captureLesson(action) {
    try { return await action(); }
    catch { learningUnavailable = true; } // A memory failure must preserve the command or edit result.
  }
  const runJob = turnJobTools({home,root,session,start,signal,approveCommand,onCommand:permissions ? recordCommand : undefined,onJobStarted:input.onJobStarted,
    prepareLesson:canLearn ? proposal=>captureLesson(()=>jobLesson(scope,proposal,session.sessionId,start,learnText)) : undefined});
  const subagent = trackSubagents({signal,callerModel:()=>choice.candidates[current],
    clean:text=>redactWorkerNotes(secondaryText(config,notes ? [...privateLines,notes] : privateLines)(clean(text))),onUpdate:input.onSubagent,
    store:(agent,messages)=>saveSubagent(home,root,session,input.sideTurnStart ?? start,agent,messages)});
  const investigate = turnInvestigations({tools,signal,subagent,cleanQuestion:question=>redactLessonText(question),read:async (call,reserveInspection)=>{
    const result = await dispatchTool(call,true,reserveInspection);
    return {...result,content:redactLessonText(result.content)};
  },
    select:(question,requested,messages,definitions,previous)=>
      chooseWorker(question,requested,messages,definitions,previous,true),
    rules:async()=>{
      const current = await loadRules();
      for (const line of current.privateLines) privateLines.add(line);
      return [current.prompt,tools.some(tool=>project.handles(tool.function.name)) && project.prompt].filter(Boolean).join("\n\n");
    },
    callModel:(messages,definitions,{id,route,operationRecovery})=>trackedCall("investigation",{
      connection:config.connection,model:id,messages,tools:definitions,signal,operationRecovery,
      options:completionOptions(config,route,id),
    }),
  });
  const changedFiles=new Map();
  let reviewerEdited = false;
  async function recordCommand(proposal,result,cancelled,startedAt,testedWorkspace) {
    const redact=secondaryFilter();
    const reviewText=text=>redact(clean(text));
    input.work.commands.push({...result,...(testedWorkspace && {testedWorkspace:{...testedWorkspace,
      files:testedWorkspace.files.map(file=>({...file,path:reviewText(file.path)}))}}),command:reviewText(proposal.command),args:proposal.args.map(reviewText),
      ...(cancelled && {cancelled:true}),stdout:reviewText(result.stdout),stderr:reviewText(result.stderr)});
    const command = input.work.commands.length - 1;
    timeline.add({kind:"command",command},input.work.commands[command]);
    if (collectTurn) {
      if (cancelled || result.exitCode!==0 || result.terminationSignal || result.jobId) successfulSteps.length=0;
      else {
        const step=workflowStep(root,proposal,learnText);
        if (step && successfulSteps.at(-1)!==step && successfulSteps.length<9) successfulSteps.push(step);
      }
    }
    if (!canLearn || cancelled) return;
    await captureLesson(async()=>{
      const check = lessonCheck(scope,proposal,learnText);
      if (!check) return;
      // The detached worker records its receipt independently, including after the client exits.
      const diagnostic = result.jobId ? result.exitCode>0 && check.target :
        await observeCheck(scope,{check,result,startedAt,sessionId:session.sessionId,turnId:start,
          eventId:session.sessionId+":"+start+":command:"+input.work.commands.length},learnText);
      if (diagnostic) await refreshProjectLessons(diagnostic);
    });
  }
  async function workspaceTool(call,reserveInspection) {
    if (project.handles(call.name)) {
      allowInvestigationRounds();
      return project.invoke(call,config,signal,{
        prompt:userPrompt,canRead:permittedNames.has("project_read"),
        inspect:(name,args)=>reserveInspection && !reserveInspection()
          ? {content:"The investigation reached its inspection limit.",readDeclined:true}
          : dispatchTool({name,arguments:JSON.stringify(args)},true,reserveInspection),
      });
    }
    const editorContext={workspace:root,signal};
    const trackReplacement=canLearn && session.mode==="act" && call.name==="replace_text";
    const replacementStart=trackReplacement && new Date().toISOString();
    const replacementEvent=kind=>observeReplacement(scope,call,{kind,sessionId:session.sessionId,turnId:start,startedAt:replacementStart,
      eventId:session.sessionId+"-"+start+"-"+(++observationNumber)},learnText);
    if (editorDefinition && call.name==="editor_context") return {content:await editor.invoke(call,editorContext)};
    const target = workspaceToolTarget(call, session.mode);
    let approval = approveEdit, baseline;
    if (target) {
      paths = focusOn(paths,target.path);
      session.rulePaths = paths.filter(name => clean(name) === name);
      if (target.edit) {
        const verify = async () => {
          if (instructionsChanged(visible,await loadRules(),target.path))
            throw new Error("Workspace instructions changed or now apply. Review them and submit a fresh edit.");
        };
        await verify();
        approval = async (proposal,compare) => {
          const decision = await approveEdit?.(proposal,compare);
          if (decision !== true) return decision;
          try { baseline=await editor?.beforeEdit?.(target.path,editorContext); }
          catch { signal?.throwIfAborted(); }
          await verify();
          return true;
        };
      }
    }
    // Review the actual approved argv (read-only modes expand Git arguments)
    // and record a command only when the runner returns a process result.
    const redact=secondaryFilter();
    const reviewText=text=>redact(clean(text));
    const recordChange=async(name,preview,lineChanges)=>{
      editedSinceRecovery = true;
      if (choice.candidates[current] === reviewer) reviewerEdited = true;
      const key=process.platform==="win32" ? name.toLowerCase() : name;
      let file=changedFiles.get(key);
      if (!file) {
        file={path:reviewText(name),diffs:[]};
        changedFiles.set(key,file);
        input.work.files.push(file);
      }
      file.diffs.push(preview);
      timeline.add({kind:"edit",file:input.work.files.indexOf(file),diff:file.diffs.length-1,
        ...(lineChanges && {lineChanges})},{path:file.path,patch:preview});
      if (canLearn) await captureLesson(()=>observeEdit(scope,{file:name,preview,sessionId:session.sessionId,turnId:start,
        eventId:session.sessionId+"-"+start+"-"+(++observationNumber)},learnText));
      if (trackReplacement) await captureLesson(()=>replacementEvent("success"));
    };
    if (call.name==="rename_symbol" && renameDefinition) {
      const plan=await editor.prepareRename(JSON.parse(call.arguments),editorContext);
      const verifyRules=async names=>{
        paths=rulePaths(names);
        session.rulePaths=paths.filter(name=>clean(name)===name);
        const rules=await loadRules();
        if (names.some(name=>instructionsChanged(visible,rules,name)))
          throw Error("Workspace instructions changed or now apply. Review them and submit a fresh rename.");
      };
      return {content:await applySemanticRename({root,plan,approve:input.approveEdit,verifyRules,signal,
        checkpoint:files=>captureEdits({home,root,session,start,save,recordChange,clean:reviewText},files)})};
    }
    let content;
    try {
      content = await modeCall(call, {home,root,session,approveEdit:approval,approveCommand,signal,onCommand:recordCommand,
        observeCommand:permissions?.read && call.name==="run_command" ? async()=>{
          const before=await workspaceEvidence(root,{contents:true,signal});
          if (!before.receipt.head) return;
          return {receipt:before.receipt,finish:async()=>{
            const after=await workspaceEvidence(root,{contents:true});
            const observation=await observedCommandChanges(root,before,after,(left,right)=>evidenceDiff(left,right,reviewText));
            const receipt=input.work.commands.at(-1);
            if (receipt) receipt.workspaceCoverage=observation.partial ? "Partial workspace observation" : "Workspace observed";
            for (const change of observation.changes) {
              const key=process.platform==="win32" ? change.path.toLowerCase() : change.path;
              let file=changedFiles.get(key);
              if (!file) {
                file={path:reviewText(change.path),diffs:[]};
                changedFiles.set(key,file);
                input.work.files.push(file);
              }
              const index=file.diffs.push(change.diff)-1;
              (file.observations ??= {})[index]=change.note;
              timeline.add({kind:"edit",file:input.work.files.indexOf(file),diff:index},{path:file.path,patch:change.diff,observation:change.note});
            }
          }};
        } : undefined,
        checkpoint: edit => captureEdit({home,root,session,start,save,recordChange,clean:reviewText},edit)});
      if (parallelReads.has(call.name) && JSON.parse(call.arguments).revision !== undefined) allowInvestigationRounds();
    } catch (error) {
      if (trackReplacement && error.replacementAmbiguous) await captureLesson(async()=>{
        const diagnostic=await replacementEvent("failure");
        if (diagnostic) await refreshProjectLessons(diagnostic);
      });
      throw error;
    }
    if (baseline!==undefined && target?.edit) {
      try {
        const diagnostics=await editor.afterEdit(target.path,baseline,editorContext);
        if (diagnostics) content+="\n"+diagnostics;
      } catch { signal?.throwIfAborted(); }
    }
    return {content,...(call.name === "read_file" && /(?:^|\/)AGENTS\.md$/i.test(target?.path || "") &&
      {persisted:"Read workspace instructions."})};
  }
  const compact = (reason, selected) => {
    activity.phase("compaction",{model:selected});
    return compactContext({config, model:selected, session, reason, trackedCall, save, signal,
      routeInputLimit:inputLimitFor(selected),
      allowSummary:(id,messages)=>estimateTokens(messages)<=automaticInputLimit(selection,id) &&
        withinWorkerBudget({...selection,fixed:selection.fixed===id},id,messages),
      resolve:liveMessage,reservedTokens:extraInputTokens()+estimateTokens(systemMessages()),clean:secondaryFilter()});
  };
  const threshold = config.compaction?.threshold ?? 0.9;
  const isMemory = call => memoryTools.some(tool => tool.function.name === call.name);
  const scheduleText = text => redactWorkerNotes(secondaryText(config,notes ? [...privateLines,notes] : privateLines)(clean(text)));
  const sentPrompts = new Map();
  async function dispatchTool(call, known, reserveInspection) {
    if (custom.tools && !permittedNames.has(call.name))
      throw Error("The selected agent cannot use this tool in the current mode.");
    if (known && call.name === "finish_scheduled_followups" && input.stopSchedule) {
      await input.stopSchedule();
      return {content:"Cancelled the remaining scheduled follow-ups."};
    }
    if (input.sideQuestion && (!known || call.name === "save_memory"))
      throw new Error("Side questions allow read-only inspection.");
    if (known && call.name === "cron_job") {
      const args = JSON.parse(call.arguments);
      if (args?.action === "schedule" && args.prompt === undefined) args.prompt = userPrompt;
      if (typeof args?.prompt === "string") args.prompt=scheduleText(args.prompt);
      const result = await manageCronJob(home,{workspace:root,sessionId:session.sessionId,model:input.model,profile},args);
      if (args.action !== "status") input.onScheduleChanged?.(session.sessionId);
      return {content:JSON.stringify(result,(key,value)=>key==="prompt" ? scheduleText(value) : value)};
    }
    if (known && call.name === "consult_model") {
      const redact = secondaryFilter();
      return {content:await consultModel(config,JSON.parse(call.arguments),{
        select:chooseWorker,trackedCall,signal,subagent,clean:text=>redact(clean(text))})};
    }
    if (known && ado.definitions.some(tool=>tool.function.name===call.name)) {
      if (input.allowAdo?.() === false) throw Error("Open a trusted workspace to use Azure DevOps.");
      const args=JSON.parse(call.arguments);
      if (permissions && !permissions.read && !await input.approveRead?.({tool:call.name,arguments:args,workspace:root}))
        throw Error("The user declined Azure DevOps access.");
      signal?.throwIfAborted();
      return {content:adoToolText(await ado.invoke(call.name,args))};
    }
    if (known && (call.name === "read_conversation" || call.name === "send_conversation_prompt")) {
      const args = JSON.parse(call.arguments);
      const send = call.name === "send_conversation_prompt";
      if (typeof args?.conversation !== "string" || !args.conversation.trim() || args.conversation.length > 512)
        throw Error("Provide a conversation title or ID.");
      if (send && (typeof args.prompt !== "string" || !args.prompt.trim() || args.prompt.length > 16000))
        throw Error("Provide a prompt of up to 16,000 characters.");
      if (!send && args.before !== undefined && (!Number.isSafeInteger(args.before) || args.before < 0))
        throw Error("Provide a valid history cursor.");
      const reference=conversationReference(args.conversation.trim());
      const request = {conversation:reference?.sessionId ?? args.conversation.trim(),sessionId:session.sessionId,
        ...(send ? {prompt:scheduleText(args.prompt)} : {before:reference?.before === undefined ? args.before : Math.min(args.before ?? reference.before,reference.before)})};
      const key = send && JSON.stringify(request);
      if (sentPrompts.has(key)) return sentPrompts.get(key);
      const result = await input.peerConversation(request,signal,!send && permissions?.conversations === true);
      const output = {content:JSON.stringify(result,(_,value)=>typeof value==="string" ? scheduleText(value) : value),
        persisted:send ? "Conversation prompt queued." : "Conversation dialogue read."};
      if (send) sentPrompts.set(key,output);
      return output;
    }
    if (known && call.name === "web_search") {
      const proposal = webSearchProposal(JSON.parse(call.arguments),root);
      const approve = approvalFor(permissions.web,input.approveWeb,input.allowAutoWeb);
      const allowed = await approve?.(proposal);
      signal?.throwIfAborted();
      if (allowed !== true) return {content:"The user did not approve this web search."};
      return {content:await searchWeb(proposal,{signal})};
    }
    if (permissions && known && readTools.has(call.name) && !(call.name==="chat_evidence" ? permissions.conversations : permissions.read)) {
      const args = JSON.parse(call.arguments);
      if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Provide an object of read arguments.");
      const approved = await input.approveRead?.({tool:call.name,arguments:args,workspace:project.handles(call.name) ? project.target(call) : root});
      signal?.throwIfAborted();
      if (approved !== true) return {content:"The user did not approve this read.",readDeclined:true};
    }
    if (known && call.name==="load_app_skill") {
      const {name}=JSON.parse(call.arguments);
      if (!custom.appSkills.includes(name)) throw Error("Choose an available built-in skill.");
      const skill=await readAppSkill(name);
      const result={instructions:skill.body};
      if (name==="open-conversations") {
        if (permissions && !permissions.read && !await input.approveRead?.({tool:call.name,arguments:{name},workspace:root}))
          return {content:"The user did not approve reading the open conversation titles."};
        signal?.throwIfAborted();
        const {scope,titles}=await input.listOpenConversations();
        const redact=secondaryFilter();
        Object.assign(result,{scope,count:titles.length,titles:titles.map(title=>redact(clean(title)))});
      }
      if (!custom.loadedSkills.some(item=>item.id===skill.id)) {
        custom.loadedSkills.push({id:skill.id,name:skill.name,tokens:skill.tokens});
        activity.phase("skillsLoaded",{skills:[...custom.loadedSkills]});
      }
      return {content:JSON.stringify(result),persisted:"Loaded built-in skill: "+skill.name+"."};
    }
    if (mcp?.definitions.some(tool => tool.function.name === call.name)) return {content:await mcp.invoke(call)};
    if (call.name === "view_image") {
      if (!known) throw Error("No eligible image-capable model. Select a model or routing profile with image support.");
      if (workspaceImages.length+attachment.images.length>=8) throw Error("Use up to eight images per turn.");
      const args=JSON.parse(call.arguments);
      if (!args || typeof args.path!=="string" || Object.keys(args).length!==1)
        throw Error("Provide only an image path relative to the primary workspace.");
      const image=await readWorkspaceImage(root,args.path);
      signal?.throwIfAborted();
      const bytes=attachment.images.reduce((sum,item)=>sum+Buffer.byteLength(item.base64,"base64"),image.size);
      if (workspaceImages.reduce((sum,item)=>sum+item.size,bytes)>8*1024*1024) throw Error("Use up to 8 MiB of images per turn.");
      const next=imageRoute(config,{...routing,estimatedTokens:estimateInput()+image.tokens});
      if (!next.candidates.length) throw Error("The image exceeds the available image-capable route's input limit.");
      workspaceImages.push(image);
      viewedTokens+=image.tokens;
      openedImage=true;
      return {content:"Opened workspace image "+image.label+" for this turn."};
    }
    if (known && (call.name === "investigate" || jobTools.some(tool=>tool.function.name===call.name))) {
      const output = call.name === "investigate" ? await investigate(call) : await runJob(call);
      if (call.name === "investigate" && output.some(result=>result.inspections > 0)) allowInvestigationRounds();
      const redact = secondaryText(config,privateLines);
      return {content:JSON.stringify(output,(_,value)=>typeof value==="string" ? redact(clean(value)) : value)};
    }
    if (call.name === "chat_evidence") {
      if (!known || !memoryAllowed || !(await memoryEnabled(scope))) throw Error("Conversation lookup is disabled.");
      const evidence = await chatEvidence(home,root,session.sessionId,JSON.parse(call.arguments),signal);
      return {content:JSON.stringify(evidence),persisted:"Earlier conversation lookup completed."};
    }
    if (call.name==="save_memory") {
      if (!known || !collectTurn) throw Error("Automatic memory is disabled for this turn.");
      const {scope:target,text,quote}=JSON.parse(call.arguments);
      const note={scope:target,text};
      if (!["user","workspace",...(scope.projectMemoryHome ? ["project"] : [])].includes(target) ||
          !safeSummary(text,learnText) || typeof quote!=="string" || nominated.size>=3 ||
          (!successfulSteps.includes(quote) && !turnDecisions(learningPrompt,learnText,new Map([[quote,note]])).some(item=>item.quote===quote)))
        throw Error("Quote a sentence from the user or a successful workflow step observed this turn.");
      nominated.set(quote,note);
      return {content:"Note queued for turn completion.",persisted:"Private observation reviewed."};
    }
    if (isMemory(call)) {
      if (!memoryAllowed) throw new Error("Private memory is disabled.");
      return memoryCall({...scope,sessionHome:home,call,model:choice.candidates[current],signal,onNotes:captureWorkerNotes});
    }
    return workspaceTool(call,reserveInspection);
  }

  if (attachment.images.length) {
    const probe=selectRoute(config,{...routing,estimatedTokens:0,diagnostic:true});
    if (!probe.candidates.length && probe.excluded.images.length)
      throw Error("No eligible image-capable model. Select a model or routing profile with image support, or remove the images.");
  }
  if (!experiment && !dispatch?.question) routing.classification = await classifyRequest(config, routing, { complete: opts => {
    activity.phase("classification",{model:opts.model});
    return trackedCall("classification",opts);
  }, signal });
  async function eligibleMainRoute() {
    const probe = selectMain(true);
    if (probe.candidates.length) return probe;
    if (compactableModel(probe)) {
      await compact("threshold", compactableModel(probe));
      routing.estimatedTokens = estimateInput();
    }
    const eligible = selectMain(false);
    if (!eligible.candidates.length) throw Error("This request exceeds the automatic worker input budget.");
    return eligible;
  }
  const eligible = await eligibleMainRoute();
  let route = dispatch?.question ? eligible : await choose(routing,eligible,input.prompt ?? "");
  let choice = route;
  let openedImage = false;
  const attempted = [];
  let current = 0;
  let fullText = "";

  function fallbackDecision(error, reason, remainingCandidates = choice.candidates.length - current - 1) {
    if (error.emptyOutputLimit) {
      error.fallbackDecision = error.emptyOutputLimit.fallbackDecision = safeFallbackDecision({reason,remainingCandidates});
      return;
    }
    if (error.name !== "ProviderError" && !(error.name === "AbortError" && error.requestStarted)) return;
    error.fallbackDecision = {reason, remainingCandidates};
    const recorded = recordedFailures.get(error);
    if (recorded) recorded.fallbackDecision = safeFallbackDecision(error.fallbackDecision);
    recordProviderFailure(session.restartTurns.at(-1), error, error.fallbackDecision);
  }

  function recordBlockedFallback(previous, error, count) {
    const reason = error.code === "BUDGET_REACHED" ? "budget_declined" :
      signal?.aborted ? "cancelled" : "no_eligible_backup";
    fallbackDecision(previous, reason, count);
    if (reason === "budget_declined" || reason === "cancelled") error.fallbackDecision = previous.fallbackDecision;
  }

  async function generate(options, retry, fallback, continuingAnswer = false) {
    let dispatched = false;
    const filter=!input.outputFormat && memoryFooterFilter(options.onText);
    try {
      const candidate = choice.candidates.indexOf(options.model);
      const response=await trackedCall("completion", {...options,...(filter && {onText:filter.write}), remainingCandidates:choice.candidates.length - candidate - 1,
        beforeDispatch() {
          if ((continuingAnswer || fallback || outputRecovery || options.outputTokenLimit !== undefined) &&
              input.steering?.pending().length) throw steeredRecovery;
        }, onDispatch() {
        dispatched = true;
        if (outputRecovery && !outputRecovery.dispatched) {
          outputRecovery.dispatched = true;
          if (outputRecovery.spendRepair) {
            outputRecoveries++;
            editedSinceRecovery = false;
          }
        }
        if (fallback) fallbackDecision(fallback.error, fallback.reason, fallback.remainingCandidates);
        current = candidate;
        if (attempted.at(-1) !== options.model) attempted.push(options.model);
        activity.phase("generation",{model:options.model, retry});
      }});
      if (filter && /memory notes/i.test(response.text)) {
        let text="";
        const complete=memoryFooterFilter(chunk=>{text+=chunk;});
        complete.write(response.text);
        complete.finish();
        if (!text.trim() && !response.toolCalls?.length && response.finishReason==="stop") {
          text="See the memory receipt for this turn.";
          filter.finish();
          options.onText(text);
        }
        return {...response,text};
      }
      return response;
    } catch (error) {
      if (fallback && !dispatched && error !== steeredRecovery) recordBlockedFallback(fallback.error, error, fallback.remainingCandidates);
      throw error;
    } finally { if (filter) filter.finish(); }
  }

  function savePartialAnswer(answer, error) {
    if (!answer) return;
    messages.push({role:"assistant", content:clean(answer)});
    if (!input.sideQuestion) error.replyIndex = lastMessageIndex(session);
    if (error.name === "ProviderError" && !stopsRecovery(error) && !signal?.aborted) {
      error.message += input.sideQuestion ? " The partial side answer is saved." :
        " The partial answer is saved. Continue this conversation to resume from it.";
    }
  }

  function stopsRecovery(error) {
    return error.receivedRefusal || error.credentialRejected || ["refusal","content_filter"].includes(error.providerFinishReason) ||
      [401,403].includes(error.status) || ["tls_error","request_callback","response_callback"].includes(error.transportReason);
  }

  function malformedAnswer(error) {
    return !error.receivedToolCalls && error.providerFinishReason === undefined &&
      ["invalid_json","invalid_response"].includes(error.transportReason);
  }

  // A suffix request never includes tools. It can move through the remaining
  // eligible destinations only while the user has seen none of its output.
  async function finishPartialAnswer(response, model) {
    let answer = response.text || "";
    const interrupted = response.interruption;
    const filtered = () => Object.assign(Error("The provider stopped the answer with its content filter."),
      {name:"ProviderError",providerFinishReason:"content_filter"});
    try {
      if (response.finishReason === "content_filter") {
        const error = filtered();
        fallbackDecision(error,"non_retryable");
        throw error;
      }
      if (!answer.trim()) throw Error("The provider reached its output limit before returning a visible answer.");
      const tail = [
        {role:"assistant", content:answer},
        {role:"user", content:"Your answer was cut off. Continue from the exact last character. Return only the missing text, preserving whitespace and Markdown. Use the existing results."},
      ];
      const request = () => [...providerMessages(true,false), ...tail];
      const tailTokens = estimateTokens(tail);
      let wire = request();
      let tokens = estimateInput(false) - (remainingToolRounds ? toolTokens : 0) + tailTokens;
      const fits = id => tokens <= inputLimitFor(id) && withinWorkerBudget(selection,id,wire,[],routing.hasImages);
      const destinations = () => {
        const backups = choice.candidates.slice(current + 1).filter(fits);
        return (interrupted && backups.length) || !fits(model) ? backups : [model,...backups];
      };
      let candidates = destinations();
      if (!candidates.length && !input.steering?.pending().length) {
        // Overflow compaction is local and cannot dispatch a paid summarizer.
        if (await compact("overflow",model)) {
          wire = request();
          tokens = estimateInput(false) - (remainingToolRounds ? toolTokens : 0) + tailTokens;
          candidates = destinations();
        }
      }
      signal?.throwIfAborted();
      if (input.steering?.pending().length) {
        if (interrupted) fallbackDecision(interrupted, "user_steered");
        return answer;
      }
      if (!candidates.length) {
        if (interrupted) {
          fallbackDecision(interrupted, "no_eligible_backup");
          throw interrupted;
        }
        throw Error("The remaining answer could not fit in the model's input budget.");
      }
      let previous = interrupted;
      for (const [index,destination] of candidates.entries()) {
        const recovery = previous && {error:previous, reason:destination === model ? "resume_same_model" : "resume_with_backup",
          remainingCandidates:choice.candidates.length - current - 1};
        const before = answer.length;
        let receivedResponse = false;
        try {
          const next = await generate({
            connection:config.connection, model:destination, messages:wire, tools:[], signal, systemSuffix:turnInstructions,
            options:completionOptions(config,choice,destination,input.responseDetail),
            onText(text) {
              answer += text;
              fullText += text;
              activity.text();
              onText?.(text,false);
            },
          }, true, recovery, true);
          receivedResponse = true;
          signal?.throwIfAborted();
          if (next.finishReason === "content_filter") throw filtered();
          if (next.finishReason === "length" && !next.toolCalls?.length && input.steering?.pending().length) return answer;
          if (next.finishReason === "stop" && !next.toolCalls?.length && next.text?.length) {
            if (next.receivedRefusal) response.receivedRefusal = true;
            return answer;
          }
          throw Object.assign(Error("The provider did not finish the continuation."), {
            name:"ProviderError",receivedToolCalls:Boolean(next.toolCalls?.length),receivedRefusal:next.receivedRefusal,
            providerFinishReason:next.providerFinishReason,emptyOutputLimit:next.emptyOutputLimit,
            retryable:!next.text?.length && !next.toolCalls?.length,
          });
        } catch (error) {
          if (error === steeredRecovery) {
            if (previous) fallbackDecision(previous,"user_steered");
            return answer;
          }
          if (!receivedResponse && !error.requestStarted) throw error;
          if (signal?.aborted || stopsRecovery(error) || error.receivedToolCalls) {
            fallbackDecision(error,signal?.aborted ? "cancelled" : "non_retryable");
            throw error;
          }
          if (input.steering?.pending().length) {
            fallbackDecision(error,"user_steered");
            return answer;
          }
          if (answer.length === before && index + 1 < candidates.length &&
              (error.retryable || error.contextOverflow || malformedAnswer(error))) {
            previous = error;
            continue;
          }
          fallbackDecision(error,"continuation_failed");
          throw error;
        }
      }
    } catch (error) {
      // Append once even on a budget refusal, cancellation or partial stream
      // failure. Saved history chunks are immutable after journal compaction.
      if (interrupted && !interrupted.fallbackDecision) recordBlockedFallback(interrupted, error);
      savePartialAnswer(answer, error);
      throw error;
    }
  }

  for (;;) {
    outputRecovery = undefined;
    // Retry eligibility starts fresh for each new request. Keep the last
    // successful model first, then use the other candidates in route order.
    if (current > 0) {
      choice = continueRoute(route,choice.candidates[current],choice.candidates);
      current = 0;
    }
    let roundTools;
    const checkActionAnnouncement = Boolean(permissions && tools.length);
    let provisionalText = false;
    let result, pendingFallback;
    let recoveredOverflow = false;
    let retryingSmallerRequest = false;
    while (current < choice.candidates.length) {
      signal?.throwIfAborted();
      if (await applySteering() && (outputRecovery || pendingFallback)) {
        if (pendingFallback) {
          fallbackDecision(pendingFallback.error, "user_steered", pendingFallback.remainingCandidates);
          current = choice.candidates.indexOf(attempted.at(-1));
        }
        pendingFallback = undefined;
        outputRecovery = undefined;
      }
      // Deliver each assignment once, then let the coordinator summarize the receipts.
      roundTools = remainingToolRounds && !dispatch?.sent ? tools : [];
      const writableAct = session.mode === "act" && roundTools.some(tool => tool.function.name === "write_file");
      const startingOutput = model => writableAct ? model?.maxOutputTokens ?? 65536 : 0;
      if (dispatch && !dispatch.sent) {
        const question = dispatch.question || (!permittedNames.has("consult_model") || !remainingToolRounds
          ? "Model consultations are unavailable in this turn. Can you enable tools and resend the request?" : undefined);
        if (question) {
          result = {text:question,local:true};
          fullText = question;
          activity.text();
          onText?.(question,false);
          if (dispatch.pending) {
            session.restartTurns.at(-1).pendingModelMessages = {...dispatch.pending,
              assignments:dispatch.pending.assignments.map(({model,task})=>({model:clean(model),task:clean(task)}))};
          }
        } else {
          result = {toolCalls:dispatch.calls,local:true};
          dispatch.sent = true;
        }
        break;
      }
      const selected = choice.candidates[current];
      visible = await loadRules();
      for (const line of visible.privateLines) privateLines.add(line);
      clean = makeFilter();
      let inputTokens = estimateInput();
      const autoLimit = automaticInputLimit(selection,selected);
      if (inputTokens > autoLimit && current + 1 < choice.candidates.length) {
        // Prefer a larger eligible route before compacting to meet a pricing threshold.
        current++;
        continue;
      }
      if (!retryingSmallerRequest && !outputRecovery && (inputTokens > autoLimit || inputTokens >= budget(config,selected,selection.group.contextMultiplier) * threshold) &&
        await compact("threshold", selected)) inputTokens = estimateInput();
      if (inputTokens > autoLimit) {
        current++;
        continue;
      }
      const messagesToSend = providerMessages(true);
      if (!withinWorkerBudget(selection,selected,messagesToSend,roundTools,routing.hasImages)) {
        current++;
        continue;
      }
      if (inputTokens > inputLimitFor(selected)) {
        // Compaction can only shorten history. New scoped rules or tool-call
        // arguments can still put the next request beyond the working model.
        const allowOverflow = !outputRecovery && !selection.fixed && selection.group.allowContextOverflow &&
          !choice.candidates.some(id=>inputTokens <= inputLimitFor(id) &&
            withinWorkerBudget(selection,id,messagesToSend,roundTools,routing.hasImages));
        if (!allowOverflow) {
          current++;
          continue;
        }
      }
      const destination = config.models.find(entry => entry.id === selected);
      const retained = roundTools.length ? recoveredAllowances.get(selected) : undefined;
      const desired = Math.max(startingOutput(destination),retained?.limit ?? 0,outputRecovery?.requestedOutputTokens ?? 0);
      const prior = outputRecovery ?? retained;
      // Allow for tokenizer differences while reserving input spend. Context fitting
      // uses the measured/estimated input itself and the destination's declared ceiling.
      const writableInputTokens = writableAct ? Math.ceil(estimatedProviderInput(prior?.usage,inputTokens,prior?.inputEstimate) * 1.1) : undefined;
      const outputTokenLimit = outputRecovery ? retryOutputTokens(destination,outputRecovery.usage,inputTokens,outputRecovery.inputEstimate,desired) :
        boundedOutputTokens(destination,desired,retained?.usage,inputTokens,retained?.inputEstimate);
      if (outputTokenLimit === undefined && (desired || outputRecovery?.usage?.outputTokens > 0)) {
        current++;
        continue;
      }
      let emitted = false;
      const answerStart = fullText.length;
      const switchingModel = attempted.length > 0 && attempted.at(-1) !== selected;
      const retry = retryingSmallerRequest || switchingModel || Boolean(outputRecovery);
      let leadingWhitespace = "";
      retryingSmallerRequest = false;
      try {
        const response = await generate({
          connection: config.connection, model: selected, messages:messagesToSend, options: completionOptions(config, choice, selected,input.responseDetail),
          tools:roundTools, systemSuffix:turnInstructions, signal,
          outputTokenLimit, writableInputTokens,
          onText(text,pendingToolDecision) {
            if (!text) return;
            if (!emitted && !text.trim()) { leadingWhitespace += text; return; }
            text = leadingWhitespace + text;
            leadingWhitespace = "";
            activity.text();
            emitted = true;
            fullText += text;
            provisionalText = Boolean(pendingToolDecision || checkActionAnnouncement);
            onText?.(text,provisionalText);
          },
        }, retry, pendingFallback);
        if (response.emptyOutputLimit) {
          throw Object.assign(Error("The provider reached its output limit before returning an answer or a complete tool call."),
            {emptyOutputLimit:response.emptyOutputLimit,usage:response.usage,requestedOutputTokens:response.requestedOutputTokens});
        }
        if (response.toolCalls?.length && (!roundTools.length || response.toolCalls.length > 16)) {
          throw Object.assign(Error("The provider requested unsupported tool use."),
            {name:"ProviderError",retryable:false,transportReason:"invalid_response",receivedToolCalls:true,
              providerFinishReason:response.providerFinishReason});
        }
        if (!response.text?.trim() && !response.toolCalls?.length && !["length","content_filter"].includes(response.finishReason)) {
          throw Object.assign(new Error("The provider returned no text or tool calls."),
            {name:"ProviderError",retryable:true,transportReason:"invalid_response",receivedRefusal:response.receivedRefusal});
        }
        if (response.toolCalls?.length && outputTokenLimit) {
          // Refresh the measured input anchor for this model's next tool-enabled round.
          // A complete native batch does not imply its proposed edits were approved.
          const counted = response.usage?.inputTokens !== undefined;
          recoveredAllowances.set(selected,{limit:response.effectiveOutputLimit ?? outputTokenLimit,usage:counted ? response.usage : prior?.usage,
            inputEstimate:counted ? inputTokens : prior?.inputEstimate});
        }
        outputRecovery = undefined;
        result = response;
        if (externalChanges) session.fileObservations=externalChanges.observations;
        if (!emitted && result.text) {
          activity.text();
          fullText += result.text;
          provisionalText = Boolean(result.toolCalls?.length || checkActionAnnouncement);
          onText?.(result.text,provisionalText);
        }
        break;
      } catch (error) {
        if (error === steeredRecovery) continue;
        pendingFallback = undefined;
        if (error.emptyOutputLimit && signal?.aborted) {
          fallbackDecision(error, "cancelled");
          signal.throwIfAborted();
        }
        if (signal?.aborted || emitted) {
          const partial = emitted && !roundTools.length && !error.receivedToolCalls && fullText.slice(answerStart);
          if (partial && partial.trim() && !signal?.aborted && !stopsRecovery(error) && error.providerFinishReason === undefined &&
              ["stream_ended","connection_lost","timeout"].includes(error.transportReason)) {
            result = {text:partial, interruption:error};
            break;
          }
          fallbackDecision(error, signal?.aborted ? "cancelled" : stopsRecovery(error) ? "non_retryable" : "partial_response");
          if (partial) savePartialAnswer(partial, error);
          throw error;
        }
        if (stopsRecovery(error) || (!roundTools.length && error.receivedToolCalls)) {
          fallbackDecision(error, "non_retryable");
          throw error;
        }
        if (error.emptyOutputLimit || (error.transportReason === "tool_output_truncated" && roundTools.length)) {
          if (input.steering?.pending().length) {
            fallbackDecision(error, "user_steered");
            outputRecovery = undefined;
            continue;
          }
          // A spent repair allowance prevents repeating the same destination.
          // An automatic route may still try each remaining candidate once in this round.
          outputRecovery = error;
          outputRecovery.spendRepair = outputRecoveries === 0 || (outputRecoveries < 2 && editedSinceRecovery);
          outputRecovery.inputEstimate = inputTokens;
          const wire = providerMessages(true);
          const tokens = estimateInput();
          const fits = id => {
            const model = config.models.find(entry => entry.id === id);
            const desired = Math.max(startingOutput(model),error.requestedOutputTokens ?? 0);
            return tokens <= inputLimitFor(id) && withinWorkerBudget(selection,id,wire,roundTools,routing.hasImages) &&
              (!(desired || error.usage?.outputTokens > 0) || retryOutputTokens(model,error.usage,tokens,inputTokens,desired) !== undefined);
          };
          const backup = choice.candidates.findIndex((id, index) => index > current && fits(id));
          if (backup < 0 && !outputRecovery.spendRepair) {
            const exhausted = error.emptyOutputLimit ? "empty_output_retry_exhausted" : "tool_retry_exhausted";
            fallbackDecision(error, current + 1 < choice.candidates.length ? "no_eligible_backup" : exhausted);
            const checkpoint = messages.some((message, index) => message.role === "tool" && index + (session.messageOffset ?? 0) > start)
              ? "the saved tool results" : "the saved request";
            error.message = "The provider reached its output limit again without an answer or a complete tool call. Continue this conversation from " + checkpoint + ".";
            throw error;
          }
          if (backup < 0 && !fits(selected)) {
            fallbackDecision(error, "no_eligible_backup");
            throw error;
          }
          const sameModelReason = error.emptyOutputLimit ? "retry_empty_output" : "retry_smaller_tool_call";
          pendingFallback = {error,reason:backup < 0 ? sameModelReason : "next_candidate",
            remainingCandidates:choice.candidates.length - current - 1};
          if (backup >= 0) current = backup;
          continue;
        }
        if (error.contextOverflow && !recoveredOverflow) {
          recoveredOverflow = true;
          if (await compact("overflow", selected)) {
            fallbackDecision(error, "compact_and_retry");
            retryingSmallerRequest = true;
            continue;
          }
        }
        // A malformed success response on a tool-free handoff contains no
        // completed action. Another eligible provider can answer the request.
        const malformed = !roundTools.length && malformedAnswer(error);
        if (!error.retryable && !error.contextOverflow && !malformed) {
          fallbackDecision(error, "non_retryable");
          throw error;
        }
        const remainingCandidates = choice.candidates.length - current - 1;
        if (!remainingCandidates) {
          fallbackDecision(error, selection.fixed ? "fixed_model" : "no_remaining_candidates");
          throw error;
        }
        pendingFallback = {error, reason:"next_candidate", remainingCandidates};
        current++;
      }
    }
    if (!result && pendingFallback) {
      fallbackDecision(pendingFallback.error, "no_eligible_backup", pendingFallback.remainingCandidates);
      throw pendingFallback.error;
    }
    if (!result) throw new Error("The request exceeds the input limit of the available models in this route.");
    let respondingModel = choice.candidates[current];
    if (!directive && !result.local) session.lastModel = respondingModel;
    if (!result.toolCalls?.length) {
      let answer = result.text || "";
      if (result.interruption || result.finishReason === "length" || result.finishReason === "content_filter") {
        if (provisionalText) input.onAnswerConfirmed?.();
        provisionalText = false;
        answer = await finishPartialAnswer(result, respondingModel);
        respondingModel = choice.candidates[current];
        if (!directive) session.lastModel = respondingModel;
      }
      if (!result.receivedRefusal && checkActionAnnouncement && !input.steering?.pending().length && announcesToolAction(answer,activeRequest) &&
          !repeatsToolResult(answer)) {
        input.onToolCommentary?.();
        if (!roundTools.length) throw Error("The tool round limit was reached and the model returned only a progress update.");
        fullText = fullText.slice(0, fullText.length - answer.length);
        if (continuingAction) throw Error("The model announced an action twice without calling a tool or returning the requested result.");
        continuingAction = true;
        continue;
      }
      if (provisionalText) input.onAnswerConfirmed?.();
      const redact = secondaryFilter();
      let diffReview;
      if (!result.receivedRefusal && !input.steering?.pending().length && reviewer && !input.sideQuestion &&
        (input.reviewModel || input.work.files.length || input.work.commands.length)) {
        if (reviewerEdited && reviewer !== respondingModel)
          diffReview = {model:reviewer,status:"skipped",text:"Diff review skipped. The selected reviewer authored edits in this turn."};
        else diffReview = await reviewEdits({config, model:reviewer, primary:respondingModel, work:input.work, trackedCall,
          clean:text => redact(clean(text)), signal});
      }
      if (input.outputFormat && !input.steering?.pending().length) {
        const selectRepairModels = messages => {
          const estimatedTokens = estimateTokens(messages);
          const request = {...routing,estimatedTokens,hasImages:false,diagnostic:true};
          const route = applyWorkerBudget(selection,selectRoute(config,request),messages);
          const fits = id => estimatedTokens <= budget(config,id,selection.group.contextMultiplier);
          const eligible = route.candidates.filter(id => !route.excluded.context.includes(id) && fits(id));
          return [ ...(eligible.includes(respondingModel) ? [respondingModel] : []),
            ...eligible.filter(id => !attempted.includes(id)) ].slice(0,2);
        };
        try {
          if (result.receivedRefusal && input.outputFormat.validationError(answer)) {
            const error = Object.assign(Error("The provider declined the requested structured output."),
              {name:"ProviderError",code:"OUTPUT_SCHEMA_INVALID",receivedRefusal:true,providerFinishReason:result.providerFinishReason});
            fallbackDecision(error,"non_retryable");
            throw error;
          }
          answer = await formatAnswer({config,answer,format:input.outputFormat,
            selectRepairModels,clean:text => redact(clean(text)),trackedCall,signal});
        } catch (error) {
          savePartialAnswer(answer,error);
          throw error;
        }
        fullText = answer;
      } else if (diffReview) {
        const note = "\n\n" + diffReview.text;
        answer += note;
        fullText += note;
        onText?.(note);
      }
      messages.push({ role: "assistant", content: clean(answer) });
      session.replyModel = result.local ? "CodeFactory" : config.models.find(entry=>entry.id === respondingModel)?.displayName || respondingModel;
      if (titleModel && !result.local && !input.steering?.pending().length) {
        const entry = config.models.find(item => item.id === titleModel);
        const overBudget = session.spendingBudget && priceTier(entry) !== "free" &&
          budgetPause(session.spendingBudget,conversationCost(session));
        if (!overBudget && !isModelExcluded(config,routing,titleModel) && !await hasConversationRename(home,root,session.sessionId)) {
          activity.phase("naming");
          const title = await generateConversationTitle({config,model:titleModel,prompt:input.prompt.slice(directive?.prefix ?? 0),
            trackedCall,clean:text=>redact(clean(text)),signal});
          if (title) session.title = title;
        }
        titleModel = undefined;
      }
      if (await applySteering()) continue;
      session.outcome = "complete";
      const completedTurn = session.restartTurns.at(-1);
      completedTurn.metrics = activity.finish("complete");
      completedTurn.endIndex = lastMessageIndex(session);
      const review=await saveTurnWork(home,root,session,input.work);
      const savedNotes=[];
      const exclusion=collectionExclusion ?? (skipTurnMemory(learningPrompt) ? "optedOut" :
        signal?.aborted ? "interrupted" : result.receivedRefusal ? "refused" : undefined);
      let reasons=exclusion ? [exclusion] : [];
      if (!exclusion) {
        try {
          const filtered=new Set();
          const items=turnDecisions(learningPrompt,learnText,nominated,sentence=>{
            filtered.add(manualPrivateText.has(sentence) ? "duplicate" : "privateText");
          });
          reasons=[...filtered];
          const workflow=workflowMemory(successfulSteps,learningPrompt,learnText);
          if (workflow) {
            items.push(workflow);
            for (const step of successfulSteps) {
              const summary=nominated.get(step);
              if (summary?.scope==="user" && portable(summary.text)) {
                items.push({...workflow,global:true,text:summary.text});
                break;
              }
            }
          }
          if (items.length) reasons.push(...await privateActions({...scope,sessionHome:home}).collectTurnMemory({
            workspace:root,sessionId:session.sessionId,index:learningIndex,items,onSave:note=>savedNotes.push(note)}));
          else if (!reasons.length) reasons.push("noMatch");
        } catch { reasons.push("storageError"); }
      }
      completedTurn.memoryOutcome=memoryOutcome(savedNotes,[...new Set(reasons)]);
      await save();
      return { text: fullText, model: respondingModel, sessionId: session.sessionId, userMessageIndex:start, attempted, loadedSkills:custom.loadedSkills,
        memoryOutcome:completedTurn.memoryOutcome, ...(savedNotes.length && {memoryUpdates:savedNotes}),
        ...(reasons.includes("storageError") && {memoryWarning:"Automatic memory could not finish saving this turn."}),
        ...(diffReview && {diffReview}),
        ...(review ?? {replyIndex:lastMessageIndex(session)}), cost: conversationCost(session,input.includeModels), ...stateOf(home, root, session) };
    }
    continuingAction = false;
    remainingToolRounds--;
    const assistant = {role:"assistant", content:result.text || null, toolCallModel:respondingModel,
      tool_calls:result.toolCalls.map(c => ({id:c.id,type:"function",function:{name:c.name,arguments:c.arguments}}))};
    const stored = {...assistant,content:clean(assistant.content),tool_calls:assistant.tool_calls.map((c,i) => {
      if (isMemory(result.toolCalls[i])) return {...c,function:{...c.function,arguments:"{}"}};
      if (lessonPrivateText.size && ["investigate","consult_model"].includes(c.function.name))
        return {...c,function:{...c.function,arguments:privateToolArguments(c.function.arguments,text=>redactLessonText(clean(text)))}};
      if (["cron_job","send_conversation_prompt"].includes(c.function.name)) return {...c,function:{...c.function,arguments:privateToolArguments(c.function.arguments,scheduleText)}};
      const args = privateLines.size || attachment.sections.length || workspaceImages.length ? privateToolArguments(c.function.arguments,clean) : c.function.arguments;
      return {...c,function:{...c.function,arguments:args}};
    })};
    messages.push(stored);
    // Side questions retain only the final visible exchange in the parent
    // journal, so their transient tool commentary has no persistent index.
    if (result.text) input.onToolCommentary?.(input.sideQuestion ? undefined : lastMessageIndex(session));
    live.set(stored, assistant);
    const update = timeline.text(visibleReplyText(stored.content || ""));
    if (update) timeline.add({kind:"update",label:update});
    const missingModels = [];
    const firstNewImage=workspaceImages.length;
    const projectEvidenceBeforeBatch = project.evidenceVersion;
    const lastProjectSearch = permittedNames.has("project_search")
      ? result.toolCalls.findLastIndex(call=>call.name==="project_search") : -1;
    async function executeTool(call) {
      signal?.throwIfAborted();
      if (input.steering?.pending().length) {
        return {role:"tool",tool_call_id:call.id,content:"Skipped because the user supplied a correction. Read it before choosing the next action."};
      }
      const known = tools.some(tool => tool.function.name === call.name);
      activity.phase("tool",{tool:known ? call.name : "unknown"});
      let content, persisted, failed = false;
      const evidenceCount = input.work.timeline?.length ?? 0;
      try {
        if (known && ["write_file","replace_text"].includes(call.name) && /\.md$/i.test(JSON.parse(call.arguments).path) &&
            (project.evidenceVersion !== projectEvidenceBeforeBatch || result.toolCalls.indexOf(call) < lastProjectSearch))
          throw Error("Read this round's secondary repository results before writing Markdown that relies on them. Submit the document in the next round.");
        ({content,persisted} = await dispatchTool(call,known));
      }
      catch (error) {
        signal?.throwIfAborted();
        failed = true;
        if (dispatch?.calls?.includes(call) && error.status === 404 &&
            [error.providerDetails?.code,error.providerDetails?.type].includes("model_not_found"))
          missingModels.push(JSON.parse(call.arguments));
        content = isMemory(call) ? "Private memory request failed." : "Tool failed: " + (error.code || error.message);
      }
      timeline.finishTool(call,{tool:known ? call.name : "unknown",routine:parallelReads.has(call.name),
        manualRead:!mayReadAutomatically,from:evidenceCount,error:failed ? content : undefined});
      if (learningUnavailable) {
        content+="\nProject learning could not save or retrieve evidence for this operation.";
        learningUnavailable=false;
      }
      const record = {role:"tool",tool_call_id:call.id,content:clean(persisted ?? content)};
      if (record.content !== content) live.set(record, {...record,content});
      return record;
    }
    // Manual approvals, stateful tools and writes are barriers. Wait for all
    // in-flight reads even on cancellation, then journal in provider order.
    const parallel = call => mayReadAutomatically && parallelReads.has(call.name) &&
      tools.some(tool => tool.function.name===call.name);
    for (let first=0; first<result.toolCalls.length;) {
      let end=first+1;
      if (parallel(result.toolCalls[first])) {
        while (end<result.toolCalls.length && end-first<4 && parallel(result.toolCalls[end])) end++;
      }
      const batch=await Promise.allSettled(result.toolCalls.slice(first,end).map(executeTool));
      for (const reply of batch) {
        if (reply.status==="rejected") throw reply.reason;
        messages.push(reply.value);
      }
      first=end;
    }
    if (missingModels.length && !input.steering?.pending().length) {
      const first = missingModels[0];
      const receipts = messages.slice(-result.toolCalls.length).map((reply,index)=>{
        const {model} = JSON.parse(result.toolCalls[index].arguments);
        try { return model+" — "+JSON.parse(reply.content).text; }
        catch { return model+" — "+reply.content; }
      });
      dispatch = {question:receipts.join("\n")+"\n\nThe provider could not find "+missingModels.map(item=>item.model).join(", ")+
        ". Which model should receive “"+first.task+"” instead of “"+first.model+"”?",
        pending:{assignments:missingModels,index:0,unavailable:missingModels.map(item=>item.model)}};
    }
    if (workspaceImages.length>firstNewImage) {
      // Supply pixels only in the live provider view, after every sibling tool reply.
      imageMessagesByCallGroup.set(assistant,{role:"user",content:workspaceImages.slice(firstNewImage).flatMap(image=>[
        {type:"text",text:"Workspace image returned by view_image: "+image.label},
        {type:"image_url",image_url:{url:image.url}}
      ])});
    }
    if (openedImage) {
      // Later tools in the same batch can add evidence beyond the image's initial estimate.
      current=0;
      routing.hasImages=true;
      routing.estimatedTokens=estimateInput();
      route=await eligibleMainRoute();
      choice=continueRoute(route,respondingModel,choice.candidates);
      openedImage=false;
    }
    await save();
  }
}

export async function createEngine({ profilePath = process.env.CODEFACTORY_PROFILE || defaultProfilePath(),
  home = dataHome(), preferencesHome = home, projectMemory = false, defaultProjectRoots } = {}) {
  const file = await fs.realpath(profilePath);
  const config = await loadProfile(file);
  const projectMemoryHome = projectMemory ? home : undefined;
  async function prepareJobLesson(proposal,root,sessionId,turnId) {
    const scope = {home:preferencesHome,projectMemoryHome,workspace:root,config};
    if (!lessonCheck(scope,proposal)) return;
    const {privateLines}=await collectRules({config,root,includeProject:false});
    return jobLesson(scope,proposal,sessionId,turnId,secondaryText(config,privateLines));
  }
  async function inheritProjectRoots(session,root,sessionId) {
    if (defaultProjectRoots && (!sessionId || session.promptDraft) && !session.projectRoots)
      session.projectRoots = await defaultProjectRoots(root);
  }
  const inspector = requestInspector();
  const fileFingerprints = new Map();
  const mcpSettings = mcpProfileSettings(file,config);
  const router = routerPreferences(preferencesHome,file,config);
  async function routingConfig(root) {
    const [active, orders] = await Promise.all([mcpSettings.forWorkspace(root),router.read(root)]);
    return withRouterPriorities(active,orders);
  }
  return {
    selection, readSelection, readImage, turnAttachments, listWorkflows, expandWorkflow, appMemoryGuide,
    async reviewGit(input) {
      if (input.toolsEnabled===false) throw Error("Workspace tools are disabled for Git review.");
      return withWorktreeRun(home,input.workspace,()=>withActiveSession(home,input.workspace,input.sessionId,async (session,root,save)=>{
        if (!input.sessionId) {
          session.mode=validMode(input.mode ?? "act");
          applyDraftPermissions(session,input);
          session.promptDraft=true;
        }
        if ((session.mode ?? "act")==="act" && !sessionPermissions(session).read &&
            await input.approveRead?.({workspace:root,tool:"review_git_changes",arguments:{target:input.target,ref:input.ref}})!==true)
          throw Error("The Git review read was declined.");
        const active=await routingConfig(root);
        const model=input.model ? requireModel(active,input.model) : active.diffReview?.model ?? selectRoute(active,{profile:input.profile,intent:"review"}).model;
        const {privateLines}=await collectRules({config:active,root,includeProject:false});
        const clean=secondaryText(active,privateLines);
        if (input.preview && input.listRevisions) return {revisions:await reviewRevisions(root,input.signal,clean)};
        const trackedCall=meteredProvider(active,session,save,{root,inspector,standaloneHome:home,approveBudget:input.approveBudget,
          onUsageChanged:input.onUsageChanged,previewFilter:()=>clean});
        try {
          const result=await reviewChanges({root,target:input.target,ref:input.ref,config:active,model,clean,trackedCall,signal:input.signal,
            completed:session.gitReviewCoverage,remaining:input.remaining===true,
            onReviewed:input.preview ? undefined : receipts=>{
              const entries=new Map(Object.entries(session.gitReviewCoverage || {}));
              for (const {id,...receipt} of receipts) {entries.delete(id);entries.set(id,receipt);}
              session.gitReviewCoverage=Object.fromEntries([...entries].slice(-2000));
            },
            hunkSelection:input.hunkSelection,expandFile:input.expandFile,inspectLine:input.inspectLine,snapshotIds:input.snapshotIds,priorityId:input.priorityId,
            preview:input.preview,selection:input.selection,revision:input.revision,reviewedHunks:input.reviewedHunks});
          if (input.preview) return result;
          await save();
          return {...result,sessionId:session.sessionId,cost:conversationCost(session)};
        } catch (error) {
          if (session.ledger?.length) error.sessionId=session.sessionId;
          throw error;
        }
      },preferencesHome));
    },
    profileSuggestionModel: () => config.suggestions?.model,
    async requestInsights({workspace,sessionId,before,failures,model,order,includeTotals,cause}) {
      if (!sessionId) return {requests:[],budget:{...DEFAULT_CONVERSATION_BUDGET},startedAt:null,inferences:[],before:null,
        cost:conversationCost({ledger:[],spendingBudget:DEFAULT_CONVERSATION_BUDGET},true)};
      const root=await fs.realpath(workspace || process.cwd());
      const session=await readManifest(home,root,sessionId);
      // Both totals and bars refer to the same committed manifest, even when
      // another provider call completes while the chart is opening.
      const accounting=(before===undefined || includeTotals) && await expandJournal(home,session,["ledger"],true);
      return {requests:inspector.read(root,sessionId),budget:session.spendingBudget ?? null,
        startedAt:session.startedAt ?? null,...await inferencePage(home,session,before,failures,model,order,includeTotals,cause),
        ...(accounting && {cost:conversationCost(accounting,true)})};
    },
    async conversationUsageSummary({workspace,sessionId,filter}) {
      const session = sessionId
        ? await expandJournal(home,await readManifest(home,workspace,sessionId),["ledger"])
        : {ledger:[],spendingBudget:{...DEFAULT_CONVERSATION_BUDGET}};
      const inferences = [], matching=[];
      const marked=filter?.markedCalls && new Set(filter.markedCalls);
      const score=filter?.order && inferenceMetric(filter.order);
      for (const [index,entry] of (session.ledger ?? []).entries()) {
        if (marked && !marked.has(index+1)) continue;
        if (filter?.comparedCalls && !filter.comparedCalls.includes(index+1)) continue;
        if (entry.kind === "import-total" || filter?.callIndex!==undefined && index+1!==filter.callIndex) continue;
        const call=inferenceUsage(entry,index+1);
        if (filter?.model!==undefined && filter.model!==call.model || filter?.failures && call.status!=="failed" ||
            !matchesInferenceCause(call,filter?.cause) || score && !Number.isFinite(score(call))) continue;
        inferences.push(call);
        if (filter) matching.push(entry);
      }
      if (filter?.comparedCalls) inferences.sort((a,b)=>filter.comparedCalls.indexOf(a.index)-filter.comparedCalls.indexOf(b.index));
      else if (score) inferences.sort((a,b)=>score(b)-score(a) || b.index-a.index);
      return {startedAt:session.startedAt ?? null,budget:session.spendingBudget ?? null,
        cost:conversationCost(filter ? {ledger:matching} : session,true),inferences};
    },
    async setConversationBudget({workspace,sessionId,budget,previousBudget,mode,actPermissions}) {
      const next=checkedBudget(budget);
      return withWorktreeRun(home,workspace,()=>withActiveSession(home,workspace,sessionId,async (session,_root,save)=>{
        const current=session.spendingBudget;
        if (sessionId && previousBudget!==undefined && (previousBudget?.amount!==current?.amount || previousBudget?.currency!==current?.currency))
          throw Error("The conversation budget changed. Reopen Usage and review its current value.");
        if (!sessionId) {
          session.promptDraft=true;
          session.mode=validMode(mode ?? "act");
          applyDraftPermissions(session,{actPermissions});
        }
        if (next) session.spendingBudget=next;
        else delete session.spendingBudget;
        await save();
        return {sessionId:session.sessionId,budget:next};
      },preferencesHome));
    },
    providerBudget: accountBudgetReader(config.connection),
    responseDetail: ({workspace,value}={}) => responseDetail(preferencesHome,workspace,value),
    async customizationCatalog({workspace,sessionId,mode,model,profile,editorTools,sideQuestion,listOpenConversations,includeSummary,includeInstructions}) {
      const items=await customizationCatalog({workspace,preferencesHome,listOpenConversations,includeSummary,includeInstructions});
      if (items.some(item=>item.tools)) {
        const available=await this.estimateContext({workspace,sessionId,mode,model,profile,editorTools,sideQuestion,listOpenConversations,
          prompt:"",contextOnly:true,customizations:{},catalogPreview:true});
        for (const item of items) {
          if (item.tools) item.effectiveTools=agentTools(item.tools,available);
        }
      }
      return items;
    },
    async customizationSelection({workspace,sessionId}) {
      return sessionId ? (await readManifest(home,workspace,sessionId)).customizations : undefined;
    },
    customizationPreview,
    setCustomizationEnabled: input => setCustomizationEnabled(preferencesHome,input),
    async setCustomizations({workspace,sessionId,selection}) {
      const root=await fs.realpath(workspace);
      const checked=(await selectedInstructions(root,selection,undefined,preferencesHome)).selection;
      if (sessionId) await withActiveSession(home,root,sessionId,async(session,_root,save)=>{
        session.customizations=checked;
        await save();
      },preferencesHome);
      return checked;
    },
    ...mcpSettings.actions,
    adoConnections: ({workspace}={}) => listConnections(preferencesHome,workspace),
    saveAdoConnection: ({workspace,entry,remove}) => saveConnection(preferencesHome,workspace,entry,remove),
    async testAdoConnection({workspace,name,signal}) {
      const row=(await listConnections(preferencesHome,workspace)).find(c=>c.name===name);
      if (!row) throw Error("Select a saved Azure DevOps connection.");
      return testConnection(row,signal);
    },
    ...router.actions,
    ...restartActions(home,preferencesHome),
    ...worktreeActions({home, config}),
    worktreeSourceDiff:({workspace,kind,path})=>readProjectDiff(workspace,kind,path,undefined,{workingLines:false}),
    ...jobActions(home,{prepareLesson:prepareJobLesson}),
    projectActions,
    workspaceCheckSources,
    async startProjectAction(input) {
      const actions=await projectActions(input);
      const action=actions.find(item=>item.name===input.name);
      if (!action) throw Error("Choose an existing project action.");
      return withWorktreeRun(home,input.workspace,()=>withActiveSession(home,input.workspace,input.sessionId,async (session,root,save)=>{
        if (!input.sessionId) {
          session.mode=validMode(input.mode ?? "act");
          applyDraftPermissions(session,input);
          session.promptDraft=true;
        }
        const job=await jobActions(home,{root,session,prepareLesson:prepareJobLesson,saveDraft:input.sessionId ? undefined : save}).startJob({
          ...action,workspace:root,sessionId:session.sessionId,approveCommand:input.approveCommand,signal:input.signal});
        return {name:action.name,sessionId:session.sessionId,job};
      },preferencesHome));
    },
    ...privateActions({home:preferencesHome, sessionHome:home,projectMemoryHome, config}),
    draftProjectState:defaultProjectRoots && (async workspace =>
      stateOf(home,workspace,{projectRoots:await defaultProjectRoots(workspace)})),
    ...modelFavorites(preferencesHome, config.models),
    async conversationModel({workspace,sessionId,model,onlyIfUnset=false}) {
      if (!sessionId) return undefined;
      if (model === undefined) return (await readManifest(home,workspace,sessionId)).conversationModel;
      if (typeof model !== "string" || (model && !listModels(config).includes(model)))
        throw Error("Choose an available conversation model.");
      return withWorktreeRun(home,workspace,()=>withActiveSession(home,workspace,sessionId,async (session,_root,save)=>{
        if ((!onlyIfUnset || session.conversationModel === undefined) && session.conversationModel !== model) {
          session.conversationModel = model;
          await save();
        }
        return session.conversationModel;
      },preferencesHome));
    },
    ...mailActions(home),
    async actPermissions({workspace,sessionId,draftPermissions} = {}) {
      const defaults = await readActDefaults(preferencesHome,workspace);
      // Stored setup drafts migrate like saved sessions, independently of later defaults.
      const current = sessionId ? sessionPermissions(await readManifest(home,workspace,sessionId)) :
        draftPermissions === undefined ? {...defaults} : checkedPermissions(draftPermissions);
      return {defaults,current};
    },
    async setActPermissions({workspace,sessionId,scope,permissions,previousPermissions,draftMode,draftModel}) {
      if (scope === "defaults") {
        const current = sessionId ? sessionPermissions(await readManifest(home,workspace,sessionId)) : undefined;
        const defaults = await writeActDefaults(preferencesHome,workspace,permissions,previousPermissions);
        return {defaults,current:current ?? {...defaults}};
      }
      if (scope !== "conversation") throw new Error("Choose default or conversation Act permissions.");
      const defaults = await readActDefaults(preferencesHome,workspace);
      if (!sessionId && draftMode === undefined) return {defaults,current:checkedPermissions(permissions,defaults)};
      return withWorktreeRun(home,workspace,() => withActiveSession(home,workspace,sessionId,async (session,root,save) => {
        const current = sessionPermissions(session);
        checkPreviousPermissions(current,previousPermissions);
        const next = checkedPermissions(permissions,current);
        session.actPermissions = next;
        if (!sessionId) {
          session.mode = validMode(draftMode);
          if (draftModel === "" || listModels(config).includes(draftModel)) session.conversationModel = draftModel;
          session.promptDraft = true;
        }
        await save();
        return {defaults,current:next,...(!sessionId && {draftSessionId:session.sessionId})};
      },preferencesHome));
    },
    async effectiveRules({ workspace, paths, sessionId, inspect=false }) {
      const active = paths ?? (sessionId ? (await readManifest(home,workspace,sessionId)).rulePaths : []) ?? [];
      const root = await fs.realpath(workspace || process.cwd());
      const lookup=inspect && paths?.length===1 ? await inspectRulePath(root,paths[0]) : undefined;
      const {sources,truncated} = await collectRules({config,root,paths:rulePaths(lookup?[lookup.name]:active),inspect});
      return {sources,truncated,...(lookup && {lookup})};
    },
    async sessionState({ workspace, sessionId }) {
      const root = await fs.realpath(workspace || process.cwd());
      const session = await readManifest(home,workspace,sessionId);
      await inheritProjectRoots(session,root,sessionId);
      return stateOf(home,root,session);
    },
    async planCompanions({workspace,sessionId}) {
      return planCompanions(home,await fs.realpath(workspace || process.cwd()),await readManifest(home,workspace,sessionId));
    },
    async readPlan({ workspace, sessionId, companion }) {
      return planContents(home, await fs.realpath(workspace || process.cwd()), await readManifest(home, workspace, sessionId), companion);
    },
    async savePlan({ workspace, sessionId, text, previousText }) {
      if (!sessionId) throw new Error("Select a conversation.");
      return withWorktreeRun(home, workspace, () => withActiveSession(home, workspace, sessionId,
        (session, root) => revisePlan(home, root, session, text, previousText)));
    },
    async setMode({ workspace, sessionId, mode }) {
      if (!sessionId) throw new Error("Select a conversation.");
      validMode(mode);
      return withWorktreeRun(home, workspace, () => withActiveSession(home, workspace, sessionId, async (session, root, save) => {
        session.mode = mode;
        await save();
        await inheritProjectRoots(session,root,sessionId);
        return stateOf(home, root, session);
      }));
    },
    conversationPage: input => readHistoryPage(home,input),
    followupPreference: input => input.enabled === undefined ? followupPreference(home,input)
      : withWorktreeRun(home,input.workspace,() => followupPreference(home,input)),
    scheduledFollowup: input => scheduledFollowup(home,input),
    releaseDueFollowup: input => withWorktreeRun(home,input.workspace,() => holdDueFollowup(home,input,input.expected,false)),
    scheduleFollowup: input => withWorktreeRun(home,input.workspace,() => scheduleFollowup(home,input)),
    editScheduledFollowup: input => withWorktreeRun(home,input.workspace,() => editScheduledFollowup(home,input)),
    cancelScheduledFollowup: input => withWorktreeRun(home,input.workspace,() => cancelScheduledFollowup(home,input,input.id)),
    savedFollowup: input => replyFollowup(home,input),
    dismissFollowup: input => withWorktreeRun(home,input.workspace,() => replyFollowup(home,input,{dismissed:true})),
    async suggestPrompt(input) {
      if (input.followup && !input.sessionId) throw Error("Select a saved conversation for a follow-up suggestion.");
      return withWorktreeRun(home,input.workspace,() => withSuggestionSession(home,input.workspace,input.sessionId,async (session,root,save) => {
        // A different window can advance the conversation or revoke consent
        // between a reply and the renderer asking for its follow-up.
        let reply, previous;
        if (input.followup && input.expectedReplyIndex !== undefined) {
          if (!await followupPreference(home,{workspace:root,sessionId:session.sessionId}))
            return {sessionId:session.sessionId,suggestion:"",followups:false};
          if (input.expectedReplyIndex !== lastMessageIndex(session))
            return {sessionId:session.sessionId,suggestion:""};
          reply={workspace:root,sessionId:session.sessionId,replyIndex:input.expectedReplyIndex};
          previous=await replyFollowup(home,reply);
          if (previous && !input.regenerate)
            return {sessionId:session.sessionId,suggestion:previous.text,model:previous.model,dismissed:previous.dismissed};
        }
        applyDraftPermissions(session,input);
        if (!input.sessionId && input.hideUntilFirstTurn) session.promptDraft=true;
        const config = await routingConfig(root);
        session.mode = validMode(session.mode ?? input.mode ?? "act");
        const {privateLines} = await collectRules({config,root,includeProject:false});
        try {
          const preferredModel = await router.actions.suggestionModel({workspace:root});
          const result = await suggest({config,session,input,preferredModel,trackedCall:meteredProvider(config,session,save,{
            inspector,root,standaloneHome:home,previewFilter:()=>secondaryText(config,privateLines),approveBudget:input.approveBudget,onUsageChanged:input.onUsageChanged}),
            clean:secondaryText(config,privateLines)});
          if (reply) {
            input.signal?.throwIfAborted();
            const state=await replyFollowup(home,reply,{previousRevision:previous?.revision,text:result.suggestion,model:result.model});
            result.suggestion=state.text;
            result.model=state.model;
            result.dismissed=state.dismissed;
          }
          if (input.compareDraft && !input.followup && result.suggestion)
            result.comparison=promptDiff(input.draft,result.suggestion,input.comparisonFrame);
          return {...result,sessionId:session.sessionId,cost:conversationCost(session,input.includeModels)};
        } catch (error) {
          if (session.ledger?.length) error.sessionId = session.sessionId;
          throw error;
        }
      },preferencesHome));
    },
    async compact({ workspace, sessionId, profile, model: requestedModel, signal, includeModels, approveBudget, onUsageChanged, throughTurn }) {
      if (!sessionId) throw new Error("Select a conversation.");
      // Selecting a numbered turn needs the original journal, including archived messages.
      const openSession = throughTurn===undefined ? withActiveSession : withSession;
      return withWorktreeRun(home, workspace, () => openSession(home, workspace, sessionId, async (session, root, save) => {
        let boundary;
        if (throughTurn!==undefined) {
          const turns=turnPoints(session);
          if (!Number.isSafeInteger(throughTurn) || throughTurn<1 || throughTurn>turns.length)
            throw Error("Select an existing main conversation turn.");
          boundary=turns[throughTurn]?.start ?? session.messages.length;
          if (boundary<=(session.compaction?.covered ?? 0)) throw Error("That turn is already covered by the current summary.");
        }
        const config = await routingConfig(root);
        const selection = resolveSelection(config,{profile,model:requestedModel});
        const summaryModel = selection.fixed === undefined ? undefined : requireModel(config,requestedModel);
        const model = config.models.some(m => m.id === session.lastModel) ? session.lastModel : selectRoute(config,{profile:selection.group.id}).model;
        const {privateLines} = await collectRules({config,root,includeProject:false});
        const trackedCall = meteredProvider(config, session, save, {inspector,root,standaloneHome:home,approveBudget,onUsageChanged,previewFilter:()=>secondaryText(config,privateLines)});
        const compacted = await compactContext({config, model, requestedSummaryModel:summaryModel, session, reason:"manual", trackedCall, save, signal,boundaryIndex:boundary,
          routeInputLimit:projectionLimit(selection,config.models.find(entry=>entry.id===model)),
          allowSummary:(id,messages)=>withinWorkerBudget(selection,id,messages),
          clean:secondaryText(config,privateLines)});
        return {compacted, ...stateOf(home, root, session), cost:conversationCost(session,includeModels)};
      }));
    },
    models: () => listModels(config),
    modelCatalog: () => modelCatalog(config),
    defaultRoutingProfile: config.defaultProfile,
    presets: () => config.profiles.map(group => group.id),
    presetLabels: () => Object.fromEntries(config.profiles
      .filter(group => typeof group.displayName === "string" && group.displayName.trim())
      .map(group => [group.id,group.displayName.trim()])),
    canRouteImages: selection => imageRoute(config,selection).candidates.length > 0,
    route(options) {
      const directive = turnModel(config,options?.prompt);
      return selectRoute(withRouterPriorities(config,router.readSync()),directive
        ? {...options,model:directive.model,prompt:options.prompt.slice(directive.prefix)} : options ?? {});
    },
    async estimateContext(input) {
      const prepared = turnAttachments(input.attachments ?? [],{estimateOnly:true});
      const request = input.contextOnly && input.prompt === ""
        ? {role:"user",content:prepared.sections.join("\n\n")} : userMessage(input.prompt,prepared);
      const root = await fs.realpath(input.workspace || process.cwd());
      const session = input.sessionId ? await readActiveSession(home,root,input.sessionId) : {messages:[]};
      await inheritProjectRoots(session,root,input.sessionId);
      session.mode = input.sideQuestion ? "ask" : validMode(input.mode ?? session.mode ?? "act");
      return runConversation(await routingConfig(root),home,session,root,undefined,request,{...input,prepared,preferencesHome,projectMemoryHome,fileFingerprints});
    },
    sessions: (workspace,includeDraftId) => listSessions(home,workspace,undefined,false,includeDraftId),
    originalPrompt: async ({workspace,sessionId}) => openingPrompt(home,await readManifest(home,workspace,sessionId)),
    promptHistory: async ({workspace,sessionId,before,replyQuery,wholeWord,allWords,across}) => promptHistory(home,await readManifest(home,workspace,sessionId),before,replyQuery,wholeWord,allWords,across),
    promptExchange: async ({workspace,sessionId,index,includeIndex}) => promptExchange(home,await readManifest(home,workspace,sessionId),index,includeIndex),
    subagentConversation: async ({workspace,sessionId,start,id}) =>
      subagentConversation(home,await readManifest(home,workspace,sessionId),start,id),
    renameConversation: ({workspace,sessionId,title}) => withWorktreeRun(home,workspace,
      ()=>organizeSession(home,workspace,{sessionId,action:"rename",title})),
    archiveConversation: ({workspace,sessionId}) => withWorktreeRun(home,workspace,
      ()=>organizeSession(home,workspace,{sessionId,action:"archive"})),
    deleteConversation: ({workspace,sessionId}) => withWorktreeRun(home,workspace,()=>deleteSession(home,workspace,sessionId)),
    async conversationHistory({ workspace, sessionId }) {
      const session = await readSession(home, workspace, sessionId);
      return session.messages
        .filter(m => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.length)
        .map(m => ({role:m.role, text:m.content,...(m.sideQuestion && {sideQuestion:true})}));
    },
    conversationCost: async ({ workspace, sessionId, includeModels }) => conversationCost(sessionId
      ? await readAccounting(home, workspace, sessionId)
      : {ledger:[],spendingBudget:DEFAULT_CONVERSATION_BUDGET},includeModels),
    async troubleshooting({workspace,sessionId}) {
      const session = sessionId && await readManifest(home,workspace,sessionId);
      return {repository:issueRepository(config),diagnostics:session && !session.promptDraft ? turnDiagnostics(session) : undefined};
    },
    async reportConversation({ workspace, sessionId, description, includeTranscript, previewTranscript, transcriptRevision, transcriptIndices }) {
      const session = await readSession(home, workspace, sessionId);
      const root = await fs.realpath(workspace || process.cwd());
      const config = await mcpSettings.forWorkspace(root);
      const {privateLines} = await collectRules({config,root,includeProject:false});
      if (previewTranscript===true) return reportTranscript({home,config,workspace,session,privateLines});
      return writeReport({ home, config, workspace, session, description, includeTranscript, transcriptRevision, transcriptIndices, privateLines,cost: conversationCost(session) });
    },
    async providerReportPath({workspace,sessionId}) {
      return providerReportPath(home,await readManifest(home,workspace,sessionId));
    },
    prepareIssue: ({ reportId,attachmentMode }) => prepareIssue(home, config, reportId,attachmentMode),
    issueReporting: input => input.enabled === undefined ? issueReporting(home,config,input)
      : withWorktreeRun(home,input.workspace,() => issueReporting(home,config,input)),
    fileTurnFailure: input => withWorktreeRun(home,input.workspace,() => fileTurnFailure(home,config,input)),
    publishIssue: ({ reportId, previewId }) => publishIssue(home, config, reportId, previewId),
    async run(input) {
      if (input.scheduledId && (input.executePlan || input.sideQuestion))
        throw Error("Run a scheduled follow-up in its conversation's current mode.");
      if (input.resumeFailedTurn !== undefined && (!input.sessionId || !Number.isSafeInteger(input.resumeFailedTurn) ||
          input.resumeFailedTurn < 0 || input.sideQuestion || input.scheduledId || input.executePlan || input.attachments?.length))
        throw Error("Select the interrupted task to continue from its saved progress.");
      if (input.mode !== undefined) validMode(input.mode);
      if (input.paths !== undefined) rulePaths(input.paths);
      if (input.executePlan === true && !input.sessionId) throw new Error("Select a conversation with a saved plan.");
      const prepared=turnAttachments(input.attachments ?? []);
      let request = input.executePlan === true || input.scheduledId ? null : userMessage(input.prompt, prepared);
      input.signal?.throwIfAborted();
      const activity = trackTurn(input.onActivity);
      return withWorktreeRun(home, input.workspace, () => withActiveSession(home, input.workspace, input.sessionId, async (session, root, save) => {
        if (input.resumeFailedTurn !== undefined && input.resumeFailedTurn !== resumableFailureIndex(session))
          throw Error("The conversation has changed. Reopen it to see its current progress.");
        if (input.interruptedTurn) {
          // Check under the journal writer lock. Another client may have taken
          // the conversation forward between Desktop shutdown and relaunch.
          const {start,endedAt} = input.interruptedTurn;
          const turn = session.restartTurns?.at(-1);
          const last = session.messages.at(-1);
          const question = session.messages.at(-2);
          const metrics = input.sideQuestion ? last?.turnEnd : turn?.metrics;
          const matches = input.sideQuestion
            ? question?.role === "user" && question.sideQuestion && last?.sideQuestion && lastMessageIndex(session) === start+1
            : session.outcome === "cancelled" && turn?.start === start && turn?.endIndex === lastMessageIndex(session);
          if (!Number.isSafeInteger(start) || !endedAt || !matches || metrics?.outcome !== "cancelled" || metrics.endedAt !== endedAt)
            throw Error("The conversation changed after Desktop closed. Automatic continuation was skipped.");
          if (input.sideQuestion) {
            input = {...input,prompt:question.content};
            request = userMessage(input.prompt,prepared);
          }
        }
        await inheritProjectRoots(session,root,input.sessionId);
        if (input.scheduledId) {
          input.signal?.throwIfAborted();
          const item = await claimScheduledFollowup(home,input,input.scheduledId);
          if (!item) return {skippedSchedule:true};
          const stopSchedule = item.remaining !== 1 ? () => cancelScheduledFollowup(home,{workspace:root,sessionId:session.sessionId},item.id) : undefined;
          input = {...input,prompt:item.prompt,model:item.model,profile:item.profile,mode:session.mode,stopSchedule};
          request = userMessage(item.prompt,prepared);
          input.onScheduledStart?.(item.prompt);
        }
        if (input.sideQuestion) {
          if (!input.sessionId || input.executePlan) throw Error("Ask a side question in a saved conversation.");
          const routeConfig = await routingConfig(root);
          const work = {files:[],commands:[]};
          return runSideQuestion(session,save,(scratch,saveExchange,userIndex) =>
            runConversation(routeConfig,home,scratch,root,saveExchange,request,
              {...input,prepared,activity,inspector,work,preferencesHome,projectMemoryHome,steering:undefined,sideTurnStart:userIndex,
                onAttachmentReceipt:receipt => input.onAttachmentReceipt?.({...receipt,index:userIndex})}),
            async (error,scratch) => {
              const metrics = activity.finish(input.signal?.aborted || error.code === "BUDGET_REACHED" ? "cancelled" : "failed");
              const turn = scratch.restartTurns.at(-1);
              if (turn) {
                turn.metrics = metrics;
                error.memoryOutcome = turn.memoryOutcome = memoryOutcome([],["sideQuestion"]);
                if (await saveTurnWork(home,root,scratch,work)) error.work = work;
              }
              return metrics;
            },
            (scratch,saveExchange)=>saveProviderReport(home,routeConfig,root,scratch,saveExchange));
        }
        applyDraftPermissions(session,input);
        // Keep the composer's explicit pick, including Automatic. A routed
        // response, fallback or one-turn model directive is a separate choice.
        if (input.rememberModel && !input.scheduledId) session.conversationModel = input.model ?? "";
        if (input.executePlan === true) {
          const plan = await planContents(home, root, session);
          if (!plan.trim()) throw new Error("The saved plan is empty.");
          request = userMessage("Execute the following reviewed plan. Read companion files using plan/<filename>.\n\n" + plan, prepared);
          session.mode = "act";
        } else session.mode = validMode(input.mode ?? session.mode ?? "act");
        const previousTurn = session.restartTurns?.at(-1);
        const work={files:[],commands:[]};
        try {
          const result = await runConversation(await routingConfig(root), home, session, root, save, request, {...input,prepared,activity,work,preferencesHome,projectMemoryHome,inspector,fileFingerprints});
          return {...result,...await saveProviderReport(home,config,root,session,save,previousTurn)};
        }
        catch (error) {
          session.outcome = input.signal?.aborted || error.code==="BUDGET_REACHED" ? "cancelled" : "failed";
          const turn = session.restartTurns?.at(-1);
          if (turn && turn !== previousTurn) {
            error.lastTurn = turn.metrics = activity.finish(session.outcome);
            error.memoryOutcome = turn.memoryOutcome ??= memoryOutcome([],["interrupted"]);
            error.userMessageIndex = turn.start;
          }
          const provider = error.name === "ProviderError";
          const providerDetails = provider && safeProviderDetails(error.providerDetails);
          session.failure = { type: provider ? "provider" : session.outcome,
            ...(Number.isInteger(error.status) && { httpStatus: error.status }), retryable: Boolean(error.retryable),
            ...terminalFallbackDiagnostics(error.fallbackDecision, session.outcome, provider),
            ...(provider && safeTransportDiagnostics(error)), ...(providerDetails && {providerDetails}) };
          session.messages.push(...interruptedToolResults(session.messages));
          if (turn && turn !== previousTurn) {
            turn.endIndex = lastMessageIndex(session);
            Object.assign(error,await saveTurnWork(home,root,session,work));
          }
          await save();
          error.sessionId = session.sessionId;
          Object.assign(error,await saveProviderReport(home,config,root,session,save,previousTurn));
          throw error;
        }
      },preferencesHome));
    },
  };
}
