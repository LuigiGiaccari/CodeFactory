import { safeTransportDiagnostics } from "./provider-details.js";

const reasons = new Set(["non_retryable", "partial_response", "fixed_model", "no_remaining_candidates",
  "continuation_failed", "cancelled", "no_eligible_backup", "next_candidate", "resume_with_backup",
  "resume_same_model", "compact_and_retry", "user_steered", "budget_declined"]);
const historyLimit = 16;

export function safeFallbackDecision(value) {
  const count = value?.remainingCandidates;
  if (reasons.has(value?.reason) && Number.isSafeInteger(count) && count >= 0 && count <= 65535)
    return {reason:value.reason, remainingCandidates:count};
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
    if (fallbackDecision) providerFailures.push({...safeTransportDiagnostics(entry), fallbackDecision});
  }
  if (!providerFailures.length) return {};
  return {providerFailures,
    ...((entries.length > historyLimit || turn.earlierProviderFailuresOmitted === true) && {earlierProviderFailuresOmitted:true})};
}

export function recordProviderFailure(turn, error, decision) {
  if (!turn || !(error?.name === "ProviderError" || (error?.name === "AbortError" && error.requestStarted === true))) return;
  const fallbackDecision = safeFallbackDecision(decision);
  if (!fallbackDecision) return;
  const history = reportedProviderFailures(turn);
  const entries = history.providerFailures ?? [];
  entries.push({...safeTransportDiagnostics(error), fallbackDecision});
  if (entries.length > historyLimit) {
    entries.shift();
    history.earlierProviderFailuresOmitted = true;
  }
  turn.providerFailures = entries;
  if (history.earlierProviderFailuresOmitted) turn.earlierProviderFailuresOmitted = true;
  else delete turn.earlierProviderFailuresOmitted;
}
