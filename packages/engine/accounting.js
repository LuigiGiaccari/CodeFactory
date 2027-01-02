// Ledger entries are per provider request. Token counters and billed amounts
// originate in its response; catalog prices are used only for labelled estimates.
import { safeFinishReason } from "./provider-details.js";
import { safeCallFailure } from "./fallback-diagnostics.js";

const counters = ["inputTokens", "outputTokens", "cachedInputTokens", "cacheWriteTokens", "totalTokens"];
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : undefined;
const amount = n => typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : undefined;
const currencyCode = s => typeof s === "string" && /^[a-z]{3}$/i.test(s) ? s.toUpperCase() : undefined;

function providerAmount(value) {
  if (typeof value === "string" && /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value)) value = Number(value);
  return amount(value);
}

function knownFields(data) {
  const entries = Object.entries(data).filter(([, value]) => value !== undefined);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

export function readProviderUsage(raw, defaultCurrency) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const details = raw.prompt_tokens_details ?? raw.input_tokens_details;
  const cachedInputTokens = count(details?.cached_tokens ?? raw.cache_read_input_tokens ?? raw.prompt_cache_hit_tokens);
  const cacheWriteTokens = count(details?.cache_write_tokens ?? details?.cache_creation_tokens ?? raw.cache_creation_input_tokens);
  let inputTokens = count(raw.prompt_tokens ?? raw.input_tokens);
  // OpenAI's prompt_tokens includes all cache classes. In the alternate
  // input_tokens + cache_{read,creation}_input_tokens convention they are additive.
  if (inputTokens !== undefined && raw.prompt_tokens === undefined && !details &&
      (raw.cache_read_input_tokens !== undefined || raw.cache_creation_input_tokens !== undefined)) {
    inputTokens = count(inputTokens + (cachedInputTokens ?? 0) + (cacheWriteTokens ?? 0));
  }
  const costUSD = providerAmount(raw.cost_usd);
  const cost = typeof raw.cost === "object" && raw.cost !== null ? raw.cost.amount : raw.cost;
  const actualCost = costUSD ?? providerAmount(cost);
  return knownFields({
    inputTokens, outputTokens: count(raw.completion_tokens ?? raw.output_tokens),
    cachedInputTokens, cacheWriteTokens, totalTokens: count(raw.total_tokens), actualCost,
    currency: actualCost === undefined ? undefined : costUSD !== undefined ? "USD" :
      currencyCode(raw.cost?.currency ?? raw.cost_currency ?? raw.currency ?? defaultCurrency)
  });
}

function normalizedUsage(usage) {
  if (!usage) return undefined;
  const fields = Object.fromEntries(counters.map(key => [key, count(usage[key])]));
  fields.actualCost = amount(usage.actualCost);
  if (fields.actualCost !== undefined) fields.currency = currencyCode(usage.currency);
  return knownFields(fields);
}

function estimate(usage, pricing) {
  if (!usage || !pricing || !currencyCode(pricing.currency)) return undefined;
  const {inputTokens, outputTokens} = usage;
  if (inputTokens === undefined || outputTokens === undefined) return undefined;
  const read = usage.cachedInputTokens ?? 0, write = usage.cacheWriteTokens ?? 0;
  if (read + write > inputTokens) return undefined;
  // Cache classes are contained in inputTokens. A missing cache price uses the
  // model's ordinary input price; a missing ordinary price is never assumed zero.
  const classes = [
    [inputTokens - read - write, pricing.inputPerMillion],
    [read, pricing.cacheReadPerMillion ?? pricing.inputPerMillion],
    [write, pricing.cacheWritePerMillion ?? pricing.inputPerMillion],
    [outputTokens, pricing.outputPerMillion]
  ];
  let cost = 0;
  for (const [tokens, rate] of classes) {
    if (!tokens) continue;
    if (amount(rate) === undefined) return undefined;
    cost += tokens * rate / 1_000_000;
  }
  if (!classes.some(([,rate]) => amount(rate) !== undefined)) return undefined;
  return amount(cost);
}

// Use the pricing snapshot at request time. Totals can then be reproduced
// after the routing catalog, its prices, or the user's configuration changes.
export function accountCall({model, kind = "completion", status = "success", usage, pricing, durationMs, finishReason, failure}) {
  const data = normalizedUsage(usage);
  const cost = {source: "unknown", amount: null, currency: null};
  if (data?.actualCost !== undefined && data.currency) {
    Object.assign(cost, {source: "measured", amount: data.actualCost, currency: data.currency});
  } else {
    const estimated = estimate(data, pricing);
    if (estimated !== undefined) Object.assign(cost, {source: "estimated", amount: estimated, currency: currencyCode(pricing.currency)});
  }
  const reason = safeFinishReason(finishReason);
  const detail = status === "failed" && safeCallFailure(failure);
  return {model, kind, status, usage: data ?? null, cost, ...(count(durationMs) !== undefined && {durationMs}),
    ...(reason && {finishReason:reason}), ...(detail && {failure:detail})};
}

// Classify a call before adding it to other calls. Partial cache counters
// from different requests cannot establish how much input was uncached.
function addTokenMix(mix, usage, aggregate) {
  const {inputTokens,outputTokens,totalTokens,cachedInputTokens,cacheWriteTokens} = usage;
  const read = cachedInputTokens ?? 0, write = cacheWriteTokens ?? 0, output = outputTokens ?? 0;
  const input = inputTokens ?? read + write;
  if (!aggregate && totalTokens == null && (inputTokens == null || outputTokens == null)) mix.incompleteCalls++;
  if (totalTokens != null && totalTokens < input + output) {
    mix.unclassified += totalTokens;
    return;
  }
  mix.output += output;
  mix.unclassified += Math.max(0,(totalTokens ?? 0) - input - output);
  if (read + write > input) {
    mix.unclassified += input;
    return;
  }
  mix.read += read;
  mix.write += write;
  const remaining = input - read - write;
  if (inputTokens != null && cachedInputTokens != null && cacheWriteTokens != null) {
    mix.input += remaining;
    mix.inputReported = true;
  }
  else mix.unclassified += remaining;
}

function emptyTokenMix() {
  return {read:0,write:0,input:0,output:0,unclassified:0,incompleteCalls:0,inputReported:false};
}

export function inferenceModel(entry) {
  return typeof entry.model === "string" && entry.model ? entry.model : null;
}

// Revalidate imported failures before exposing them in history or exports.
function inferenceFailure(entry) {
  if (entry.status !== "failed") return {};
  const failure = safeCallFailure(entry.failure);
  const finishReason = failure?.finishReason ?? safeFinishReason(entry.finishReason);
  const detail = failure?.providerDetails;
  const status = failure?.httpStatus;
  const response = failure?.responseHttpStatus;
  const summary = [
    failure?.type === "caller_cancelled" && "Cancelled by caller",
    detail?.reason,
    status && "HTTP " + status,
    response && response !== status && "Response HTTP " + response,
    failure?.transportReason && !(failure.transportReason === "http_error" && status) && failure.transportReason.replaceAll("_"," "),
    detail?.code, detail?.type !== detail?.code && detail?.type,
    detail?.param && "Field " + detail.param,
    finishReason && "Finish reason " + finishReason,
  ].filter(Boolean).join(" · ");
  return {...(failure && {failure}), ...(finishReason && {finishReason}),
    failureSummary:summary || (failure ? "Provider failure. No specific cause was recorded." : "No failure details were recorded for this call.")};
}

// Only classify sanitized records. Legacy failures without evidence stay unknown.
export function inferenceCause(call) {
  if (call.status!=="failed") return;
  const failure=call.failure;
  if (failure?.type==="caller_cancelled") return "cancelled";
  if (failure?.type!=="provider") return "unknown";
  return failure.httpStatus ? "HTTP "+failure.httpStatus : "provider";
}
export function matchesInferenceCause(call,filter) {
  if (!filter) return true;
  const cause=inferenceCause(call);
  return filter==="providers" ? cause==="provider" || cause?.startsWith("HTTP ") : cause===filter;
}

export function inferenceUsage(entry,index) {
  const usage = normalizedUsage(entry.usage);
  const tokenMix = emptyTokenMix();
  addTokenMix(tokenMix,usage ?? {},false);
  const {source,amount:price,currency} = entry.cost ?? {};
  const cost = ["estimated","measured"].includes(source) && amount(price) !== undefined && currencyCode(currency)
    ? {source,amount:price,currency:currencyCode(currency)} : {source:"unknown",amount:null,currency:null};
  return {index,model:inferenceModel(entry),kind:entry.kind ?? "completion",status:entry.status ?? "success",
    usage:usage ?? null,cost,tokenMix,...(count(entry.durationMs) !== undefined && {durationMs:entry.durationMs}),
    ...inferenceFailure(entry)};
}

// Keep unrounded prefix sums so continuing from an archived checkpoint uses
// the same arithmetic, including mixed currencies, as replaying every call.
function accumulateGroup(entries, previous) {
  const summary = previous ? structuredClone(previous) : {
    calls: 0, measuredCalls: 0, estimatedCalls: 0, unknownCalls: 0, missingUsageCalls: 0, incompleteTokenCalls: 0,
    tokens: Object.fromEntries(counters.map(key => [key, null])),
    tokenCoverage: Object.fromEntries(counters.map(key => [key, 0])), currencies: []
  };
  const {tokens, tokenCoverage} = summary;
  summary.failedCalls ??= 0;
  summary.cacheHitCalls ??= 0;
  summary.tokenMix ??= {...emptyTokenMix(),unclassified:tokens.totalTokens ?? 0,
    incompleteCalls:Math.max(0,summary.calls-(tokenCoverage.totalTokens ?? 0))};
  // For older archive checkpoints a paired sample is exact only when every
  // call reported both counters. Other checkpoints still contribute token totals.
  if (!summary.cacheSample) {
    const complete = !summary.importedTotals && summary.calls === tokenCoverage.inputTokens &&
      summary.calls === tokenCoverage.cachedInputTokens && tokens.cachedInputTokens <= tokens.inputTokens;
    summary.cacheSample = {calls:complete ? summary.calls : 0, input:complete ? tokens.inputTokens ?? 0 : 0,
      hits:complete ? tokens.cachedInputTokens ?? 0 : 0};
  }
  const groups = new Map(summary.currencies.map(group => [group.currency,group]));
  for (const entry of entries) {
    const aggregate=entry.kind==="import-total";
    if (aggregate) summary.importedTotals=true;
    else summary.calls++;
    if (!aggregate && entry.status === "failed") summary.failedCalls++;
    const usage = normalizedUsage(entry.usage) ?? {};
    addTokenMix(summary.tokenMix,usage,aggregate);
    if (!aggregate && usage.cachedInputTokens > 0) summary.cacheHitCalls++;
    if (!aggregate && usage.inputTokens !== undefined && usage.cachedInputTokens !== undefined &&
        usage.cachedInputTokens <= usage.inputTokens) {
      summary.cacheSample.calls++;
      summary.cacheSample.input += usage.inputTokens;
      summary.cacheSample.hits += usage.cachedInputTokens;
    }
    if (!aggregate && !counters.some(key => usage[key] !== undefined)) summary.missingUsageCalls++;
    if (usage.inputTokens === undefined || usage.outputTokens === undefined) { if (!aggregate) summary.incompleteTokenCalls++; }
    else usage.totalTokens ??= count(usage.inputTokens + usage.outputTokens);
    for (const key of counters) {
      if (usage[key] === undefined) continue;
      if (!aggregate) tokenCoverage[key]++;
      tokens[key] = (tokens[key] ?? 0) + usage[key];
    }
    const {source, amount: price, currency} = entry.cost ?? {};
    if (!["measured", "estimated"].includes(source) || amount(price) === undefined || !currencyCode(currency)) {
      if (!aggregate) summary.unknownCalls++;
      continue;
    }
    const code = currencyCode(currency);
    const group = groups.get(code) ?? {currency: code, measured: 0, estimated: 0, total: 0, measuredCalls: 0, estimatedCalls: 0};
    if (aggregate) {
      group.importedTotal = true;
      (group.importedSources ??= {})[source] = true;
    } else {
      summary[source + "Calls"]++;
      group[source + "Calls"]++;
    }
    group[source] += price;
    groups.set(code, group);
  }
  summary.currencies = [...groups.values()];
  return summary;
}

export function accumulateCosts(entries, previous) {
  const {models = [], ...previousTotals} = previous || {};
  const summary = accumulateGroup(entries,previous && previousTotals);
  const totals = new Map(models.map(row => [row.model,structuredClone(row)]));
  // Callers can supply a historical aggregate without per-model attribution.
  if (previous && !previous.models && (previous.calls || previous.importedTotals))
    totals.set(null,{...previousTotals,model:null});
  const batches = new Map();
  for (const entry of entries) {
    const model = inferenceModel(entry);
    if (!batches.has(model)) batches.set(model,[]);
    batches.get(model).push(entry);
  }
  for (const [model,batch] of batches) totals.set(model,{...accumulateGroup(batch,totals.get(model)),model});
  return {...summary,models:[...totals.values()]};
}

export function summarizeCosts(entries = [], previous) {
  const summary = accumulateCosts(entries, previous);
  for (const row of [summary,...summary.models]) {
    for (const group of row.currencies) {
      // Preserve charges below the currency's standard retail precision.
      group.measured = Number(group.measured.toPrecision(15));
      group.estimated = Number(group.estimated.toPrecision(15));
      group.total = Number((group.measured + group.estimated).toPrecision(15));
    }
    row.currencies.sort((a,b) => a.currency.localeCompare(b.currency));
  }
  return summary;
}

export function formatCostSummary(summary) {
  if (!summary?.calls && !summary?.importedTotals) return "No provider calls recorded";
  const parts = [];
  for (const group of summary.currencies) {
    if (group.measuredCalls || group.importedSources?.measured) parts.push(group.currency + " " + group.measured + " reported");
    if (group.estimatedCalls || group.importedSources?.estimated) parts.push(group.currency + " " + group.estimated + " estimated");
  }
  if (summary.unknownCalls) parts.push("cost unknown for " + summary.unknownCalls + (summary.unknownCalls === 1 ? " call" : " calls"));
  if (summary.importedTotals && !parts.length) parts.push("Imported usage totals; historical cost unavailable");
  return parts.join(", ");
}
