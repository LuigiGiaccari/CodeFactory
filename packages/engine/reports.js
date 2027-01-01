import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { privateRuleFilter } from "./rules.js";
import { maxReportedFinishReasons, safeFinishReason, safeProviderDetails, safeTransportDiagnostics } from "./provider-details.js";
import { visibleReplyText } from "./visible-reply.js";
import { lastProviderReportId, reportedEmptyOutputLimits, reportedOperationFailures, reportedProviderFailures, safeCallFailure, terminalFallbackDiagnostics } from "./fallback-diagnostics.js";

export const productVersion = "0.2.70";

// Environment values can reach free text through tools, user messages, or a
// provider response. Keep profile-supplied credentials out of secondary uses.
export function mcpPrivacyFilter(config, includeNames = false) {
  const values = [];
  for (const [name,server] of Object.entries(config.mcpServers ?? {})) {
    const references = Object.values(server.envFrom ?? {});
    values.push(...Object.values(server.env ?? {}),...references.map(key => process.env[key]));
    if (includeNames) values.push(name,...references);
  }
  return privateRuleFilter(values.filter(Boolean),"[redacted]");
}

export function scrub(text, sensitive) {
  let value = String(text);
  for (const token of sensitive) if (token) value = value.split(token).join("[redacted]");
  return value
    .replace(/(authorization\s*[:=]\s*(?:bearer\s+|basic\s+)?)[^\s"',}]+/gi, "$1[redacted]")
    .replace(/(["']?(?:api[_-]?key|access[_-]?token|password|secret)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, "$1[redacted]")
    .replace(/\b(?:github_pat_|gh[pousr]_|sk-)[A-Za-z0-9_-]{12,}/g, "[redacted]");
}

function reportSanitizer(config, workspace, home, privateLines) {
  const conn = config.connection;
  const credential = conn.apiKeyEnv && process.env[conn.apiKeyEnv];
  const paths=[path.resolve(workspace || process.cwd()),path.resolve(home),...(config.rules?.userFiles ?? [])];
  const sensitive = [credential, conn.apiKeyEnv, conn.baseURL, new URL(conn.baseURL).hostname,
    ...paths.flatMap(file=>[file,file.replaceAll("\\","/")]), ...config.models.map(model => model.id),
    ...(config.profiles||[]).map(profile=>profile.id),
    ...Object.entries(conn.headers ?? {}).filter(([key])=>!["accept","content-type"].includes(key.toLowerCase())).map(([,val])=>val)];
  const tokens=sensitive.filter(value=>typeof value==="string" && value).sort((a,b)=>b.length-a.length);
  const filterRules = privateRuleFilter(privateLines);
  const filterMcp = mcpPrivacyFilter(config,true);
  return text => scrub(filterMcp(filterRules(text)),tokens);
}

// Only bounded metadata belongs in diagnostics by default. A journal can
// contain imported content and a turn's metrics can include private model IDs.
export function turnDiagnostics(session) {
  const outcome = ["complete","failed","cancelled","in_progress"].includes(session.outcome) ? session.outcome : "unrecorded";
  const mode = ["ask","plan","act"].includes(session.mode) ? session.mode : undefined;
  const turn = session.restartTurns?.at(-1);
  const metrics = turn?.metrics;
  const reasons = turn?.providerFinishReasons;
  const failure = session.failure;
  const lastFailedCompletion = safeCallFailure(turn?.lastFailedCompletion);
  const providerDetails = failure?.type === "provider" && safeProviderDetails(failure.providerDetails);
  const detail = outcome === "failed" || outcome === "cancelled" ? {
    type:failure?.type === "provider" ? "provider" : outcome,
    ...(failure?.interruptedAfterFailedCall === true && {interruptedAfterFailedCall:true}),
    ...(Number.isInteger(failure?.httpStatus) && failure.httpStatus >= 100 && failure.httpStatus < 600 && {httpStatus:failure.httpStatus}),
    ...(typeof failure?.retryable === "boolean" && {retryable:failure.retryable}),
    ...terminalFallbackDiagnostics(failure?.fallbackDecision, outcome, failure?.type === "provider"),
    ...(failure?.type === "provider" && safeTransportDiagnostics(failure)),
    ...(providerDetails && {providerDetails}),
  } : undefined;
  const standalone = reportedOperationFailures(session);
  return {outcome,mode,...(detail && {failure:detail}), ...reportedProviderFailures(turn), ...reportedEmptyOutputLimits(turn), ...reportedOperationFailures(turn),
    ...(standalone.operationFailures && {standaloneOperationFailures:standalone.operationFailures}),
    ...(standalone.earlierOperationFailuresOmitted && {earlierStandaloneOperationFailuresOmitted:true}),
    ...(lastFailedCompletion && {lastFailedCompletion}),
    ...(Array.isArray(reasons) && reasons.length > 0 && {
      providerFinishReasons:reasons.slice(-maxReportedFinishReasons).map(reason => safeFinishReason(reason) ?? null),
      ...((turn.earlierFinishReasonsOmitted === true || reasons.length > maxReportedFinishReasons) && {earlierFinishReasonsOmitted:true}),
    }),
    ...(metrics?.outcome === outcome && Number.isSafeInteger(metrics.elapsedMs) && metrics.elapsedMs >= 0 && {elapsedMs:metrics.elapsedMs}),
    ...(metrics?.outcome === outcome && Number.isSafeInteger(metrics.toolCalls) && metrics.toolCalls >= 0 && {toolCalls:metrics.toolCalls})};
}

export function reportTranscript({home,config,workspace,session,privateLines=[]}) {
  const clean=reportSanitizer(config,workspace,home,privateLines);
  const transcript=session.messages.filter(m=>m.role==="user" || m.role==="assistant").map(m=>{
    const text=typeof m.content==="string" ? m.content : "";
    return {role:m.role,text:clean(m.role==="assistant"?visibleReplyText(text):text)};
  });
  const revision=createHash("sha256").update(JSON.stringify(transcript)).digest("hex");
  return {transcript,revision};
}

export async function writeReport({ home, config, workspace, session, cost, description, includeTranscript = false, transcriptRevision, transcriptIndices, privateLines = [], automatic = false, standaloneFailure }) {
  if (typeof description !== "string" || !description.trim() || description.length > 8000) throw new Error("Describe the issue in 1 to 8,000 characters.");
  if (typeof includeTranscript !== "boolean") throw new Error("Transcript consent must be explicit.");
  if (automatic && includeTranscript) throw Error("Automatic provider reports cannot include a transcript.");
  const clean = reportSanitizer(config, workspace, home, privateLines);
  const reportId = randomUUID();
  const turns = session.messages;
  const roles = {};
  for (const message of turns) roles[message.role] = (roles[message.role] || 0) + 1;
  const diagnostics = standaloneFailure ? {outcome:"failed",...reportedOperationFailures({operationFailures:[standaloneFailure]})} : turnDiagnostics(session);
  const report = {
    formatVersion: 2, product: "CodeFactory", version: productVersion, reportId,
    createdAt: new Date().toISOString(), sessionId: session.sessionId,
    description: clean(description.trim()), platform: process.platform, architecture: process.arch,
    messagesByRole: roles, lastOutcome: diagnostics.outcome, lastUpdated: session.updatedAt,
    ...(automatic && {automaticReason:"provider_failure"}),
    ...(standaloneFailure && {operationScope:"standalone"}),
    ...(diagnostics.failure && {failure:diagnostics.failure}), mode:diagnostics.mode,
    ...(diagnostics.emptyOutputLimits && {emptyOutputLimits:diagnostics.emptyOutputLimits}),
    ...(diagnostics.providerFailures && {providerFailures:diagnostics.providerFailures}),
    ...(diagnostics.lastFailedCompletion && {lastFailedCompletion:diagnostics.lastFailedCompletion}),
    ...(diagnostics.earlierProviderFailuresOmitted && {earlierProviderFailuresOmitted:true}),
    ...(diagnostics.operationFailures && {operationFailures:diagnostics.operationFailures}),
    ...(diagnostics.earlierOperationFailuresOmitted && {earlierOperationFailuresOmitted:true}),
    ...(!automatic && diagnostics.standaloneOperationFailures && {standaloneOperationFailures:diagnostics.standaloneOperationFailures}),
    ...(!automatic && diagnostics.earlierStandaloneOperationFailuresOmitted && {earlierStandaloneOperationFailuresOmitted:true}),
    ...(diagnostics.providerFinishReasons && {providerFinishReasons:diagnostics.providerFinishReasons}),
    ...(diagnostics.earlierFinishReasonsOmitted && {earlierFinishReasonsOmitted:true}),
    elapsedMs:diagnostics.elapsedMs, toolCalls:diagnostics.toolCalls, cost,
  };
  if (includeTranscript) {
    const {transcript,revision}=reportTranscript({home,config,workspace,session,privateLines});
    if (transcriptRevision!==undefined && revision!==transcriptRevision)
      throw Error("The conversation changed. Toggle conversation text off and on to refresh the preview.");
    if (transcriptIndices!==undefined) {
      if (!transcriptRevision || !Array.isArray(transcriptIndices) || !transcriptIndices.length ||
          transcriptIndices.length>transcript.length || transcriptIndices.some((index,i)=>
            !Number.isInteger(index) || index<0 || index>=transcript.length || (i && index<=transcriptIndices[i-1])))
        throw Error("Review the selected messages before saving.");
      // Always reselect from sanitized engine output, never trust preview text from a renderer.
      report.transcript=transcriptIndices.map(index=>transcript[index]);
    } else report.transcript=transcript;
  }
  const dir = path.join(home, "reports");
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, reportId + ".json");
  await fs.writeFile(file, JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  return { reportId, path: file };
}

export async function providerReportPath(home, session) {
  const id = lastProviderReportId(session);
  if (!id) throw Error("No saved provider report is available for this conversation.");
  const file = path.join(await fs.realpath(home),"reports",id+".json");
  if (path.relative(await fs.realpath(file),file) || !(await fs.lstat(file)).isFile())
    throw Error("Invalid local provider report.");
  const report = JSON.parse(await fs.readFile(file,"utf8"));
  if (report.reportId !== id || report.sessionId !== session.sessionId || report.product !== "CodeFactory" ||
      report.automaticReason !== "provider_failure" || Object.hasOwn(report,"transcript"))
    throw Error("The provider report does not belong to this conversation.");
  return file;
}
