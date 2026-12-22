import { safeFinishReason, safeProviderDetails, safeTransportDiagnostics } from "./provider-details.js";

const reasons = new Set(["non_retryable", "partial_response", "fixed_model", "no_remaining_candidates",
  "continuation_failed", "cancelled", "no_eligible_backup", "next_candidate", "resume_with_backup",
  "resume_same_model", "compact_and_retry", "user_steered", "budget_declined", "retry_smaller_tool_call", "tool_retry_exhausted",
  "retry_empty_output", "empty_output_retry_exhausted"]);
const historyLimit = 16;
const operations = new Set(["classification","routing-decision","compaction","conversation-title",
  "diff-review","output-repair","consultation","investigation","suggestion"]);
const operationRecoveries = new Set(["deterministic_route","local_summary","default_title","review_incomplete",
  "backup_available","draft_preserved"]);

function safeOperationFailure(entry) {
  if (!operations.has(entry?.operation)) return;
  const failure = safeCallFailure(entry);
  if (!failure) return;
  return {operation:entry.operation,...failure,
    ...(operationRecoveries.has(entry.recovery) && {recovery:entry.recovery})};
}

export function reportedOperationFailures(owner) {
  if (!Array.isArray(owner?.operationFailures)) return {};
  const failures = owner.operationFailures.slice(-historyLimit).map(safeOperationFailure).filter(Boolean);
  return failures.length ? {operationFailures:failures,
    ...((owner.operationFailures.length > historyLimit || owner.earlierOperationFailuresOmitted === true) && {earlierOperationFailuresOmitted:true})} : {};
}

export function recordOperationFailure(owner, operation, failure, recovery) {
  const entry = safeOperationFailure({...failure,operation,recovery});
  if (!entry || !owner) return;
  const history = reportedOperationFailures(owner);
  const entries = history.operationFailures ?? [];
  entries.push(entry);
  if (entries.length > historyLimit || history.earlierOperationFailuresOmitted) owner.earlierOperationFailuresOmitted = true;
  owner.operationFailures = entries.slice(-historyLimit);
  return entry;
}

export function lastProviderReportId(session) {
  const valid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
  if (session.lastProviderReportId !== undefined) return valid(session.lastProviderReportId) ? session.lastProviderReportId : undefined;
  const turns = session.restartTurns;
  if (!Array.isArray(turns)) return;
  return turns.findLast(turn=>valid(turn?.providerReportId))?.providerReportId;
}

export function safeFallbackDecision(value) {
  const count = value?.remainingCandidates;
  if (reasons.has(value?.reason) && Number.isSafeInteger(count) && count >= 0 && count <= 65535)
    return {reason:value.reason, remainingCandidates:count};
}

// A process can exit after the failed request is metered but before routing
// selects a fallback or the turn reaches a terminal state.
export function safeCallFailure(value) {
  if (value?.type !== "provider" && value?.type !== "caller_cancelled") return;
  const fallbackDecision = safeFallbackDecision(value.fallbackDecision);
  return {type:value.type,...safeAttemptDetails(value),
    ...(typeof value.retryable === "boolean" && {retryable:value.retryable}),
    ...(fallbackDecision && {fallbackDecision})};
}

function safeAttemptDetails(value) {
  const providerDetails = safeProviderDetails(value.providerDetails);
  const finishReason = safeFinishReason(value.finishReason);
  return {...safeTransportDiagnostics(value),
    ...(Number.isInteger(value.httpStatus) && value.httpStatus >= 100 && value.httpStatus <= 599 && {httpStatus:value.httpStatus}),
    ...(providerDetails && {providerDetails}), ...(finishReason && {finishReason})};
}

export function terminalFallbackDiagnostics(value, outcome, provider) {
  const decision = safeFallbackDecision(value);
  if (!decision) return {};
  const cancelled = decision.reason === "cancelled" || decision.reason === "budget_declined";
  const applicable = outcome === "cancelled" ? cancelled : outcome === "failed" && provider && !cancelled;
  return applicable ? {fallbackDecision:decision} : {};
}

// Revalidate retained entries, including imported journals, before appending or sharing them.
export function reportedProviderFailures(turn) {
  const entries = turn?.providerFailures;
  if (!Array.isArray(entries)) return {};
  const providerFailures = [];
  for (const entry of entries.slice(-historyLimit)) {
    const fallbackDecision = safeFallbackDecision(entry?.fallbackDecision);
    if (fallbackDecision) providerFailures.push({...safeAttemptDetails(entry), fallbackDecision});
  }
  if (!providerFailures.length) return {};
  return {providerFailures,
    ...((entries.length > historyLimit || turn.earlierProviderFailuresOmitted === true) && {earlierProviderFailuresOmitted:true})};
}

// These completions consume billed tokens without delivering a usable answer or tool call.
export function reportedEmptyOutputLimits(turn) {
  if (!Array.isArray(turn?.emptyOutputLimits)) return {};
  const entries = [];
  for (const entry of turn.emptyOutputLimits.slice(-historyLimit)) {
    if (entry?.finishReason !== "length" && entry?.finishReason !== "max_tokens") continue;
    const {responseHttpStatus,observedOutputTokens,requestedOutputTokens} = safeTransportDiagnostics(entry);
    const fallbackDecision = safeFallbackDecision(entry.fallbackDecision);
    entries.push({finishReason:entry.finishReason, ...(responseHttpStatus && {responseHttpStatus}),
      ...(observedOutputTokens !== undefined && {observedOutputTokens}), ...(requestedOutputTokens !== undefined && {requestedOutputTokens}),
      ...(fallbackDecision && {fallbackDecision})});
  }
  return entries.length ? {emptyOutputLimits:entries} : {};
}

export function recordEmptyOutputLimit(turn, entry) {
  const history = reportedEmptyOutputLimits(turn).emptyOutputLimits ?? [];
  history.push(entry);
  turn.emptyOutputLimits = history.slice(-historyLimit);
}

export function recordProviderFailure(turn, error, decision) {
  if (!turn || !(error?.name === "ProviderError" || (error?.name === "AbortError" && error.requestStarted === true))) return;
  const fallbackDecision = safeFallbackDecision(decision);
  if (!fallbackDecision) return;
  const history = reportedProviderFailures(turn);
  const entries = history.providerFailures ?? [];
  entries.push({...safeAttemptDetails({...error,httpStatus:error.status,finishReason:error.providerFinishReason}),fallbackDecision});
  if (entries.length > historyLimit) {
    entries.shift();
    history.earlierProviderFailuresOmitted = true;
  }
  turn.providerFailures = entries;
  if (history.earlierProviderFailuresOmitted) turn.earlierProviderFailuresOmitted = true;
  else delete turn.earlierProviderFailuresOmitted;
}
