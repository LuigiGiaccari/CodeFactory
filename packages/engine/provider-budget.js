import { fetchWithSystemCertificates, requestHeaders } from "./transport.js";

// Keep account identifiers, gateway headers and raw responses out of the webview and reports.
export function accountBudgetReader(connection) {
  const base = new URL(connection.baseURL);
  const identified = /(?:^|_)pliny(?:_|$)/i.test(connection.apiKeyEnv ?? "") ||
    /(?:^|[.-])pliny(?:[.-]|$)/i.test(base.hostname);
  if ((connection.budgetProvider ?? (identified ? "pliny" : "none")) !== "pliny") return undefined;
  const endpoint = new URL("/api/svc/v1/llm-gateway/budgets/my-usage",base.origin);
  let cached, pending;
  async function fetchBudget(signal) {
    const timeout = AbortSignal.timeout(Math.min(connection.timeoutMs ?? 30000,30000));
    const headers = requestHeaders(connection,false);
    headers.set("Accept","application/json");
    const response = await fetchWithSystemCertificates(endpoint,{method:"GET",headers,
      signal:signal ? AbortSignal.any([signal,timeout]) : timeout});
    if (!response.ok) {
      await response.body?.cancel();
      return {state:"unavailable",message:`Gateway returned HTTP ${response.status}.`};
    }
    const payload = await response.json();
    if (!Array.isArray(payload?.matched)) throw Error("Invalid budget response");
    let best;
    for (const rule of payload.matched) {
      if (!Array.isArray(rule?.entities)) continue;
      for (const entity of rule.entities) {
        for (const [period, value] of Object.entries(entity?.periods ?? {})) {
          if (!/^cost_per_[a-z]{1,24}$/.test(period) || !Number.isFinite(value?.limit) ||
              !Number.isFinite(value.used) || value.limit < 0 || value.used < 0) continue;
          const item = {state:"available",limit:value.limit,used:value.used,remaining:Math.max(0,value.limit-value.used),
            period:period.slice("cost_per_".length),blocked:value.is_blocked === true};
          if (!best || (item.blocked && !best.blocked) ||
              (item.blocked === best.blocked && item.remaining < best.remaining)) best = item;
        }
      }
    }
    return best ?? {state:"none"};
  }
  return async ({force=false,signal}={}) => {
    if (!force && cached && Date.now()-cached.checkedAt < 60000) return cached;
    pending ??= fetchBudget(signal).catch(() => ({state:"unavailable",message:"Check the provider connection and credentials."}))
      .then(result => (cached={...result,checkedAt:Date.now()})).finally(() => { pending=undefined; });
    return pending;
  };
}
