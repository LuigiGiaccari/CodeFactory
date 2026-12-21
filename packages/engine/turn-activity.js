// Activity carries timing and display metadata. Skill instruction bodies stay in the model request.
export function trackTurn(onActivity) {
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  let model, firstTextMs, toolCalls = 0;
  return {
    phase(phase, details = {}) {
      if (details.model) model = details.model;
      if (phase === "tool") toolCalls++;
      onActivity?.({ phase, model, toolCalls, ...details });
    },
    text() { firstTextMs ??= elapsed(); },
    finish(outcome) {
      return { outcome, endedAt:new Date().toISOString(), model, elapsedMs: elapsed(), firstTextMs, toolCalls };
    },
  };
}
