import { readFile } from "node:fs/promises";
import { validateDecisionRouter } from "./decision-router.js";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { withRouterPresets } from "./router-presets.js";
import { modelInputCapacity } from "./router.js";

function requireValue(condition, message) {
  if (!condition) throw new Error("Invalid profile: " + message);
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function identifier(value) {
  return typeof value === "string" && value.trim() === value && value.length > 0;
}

function positiveNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function validateMcpServers(servers) {
  requireValue(record(servers) && Object.keys(servers).length <= 32, "invalid MCP server map");
  const allowed = ["command","args","type","disabled","env","envFrom","timeoutMs"];
  const envName = /^[A-Za-z_][A-Za-z0-9_]*$/;
  for (const [name, server] of Object.entries(servers)) {
    requireValue(/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/.test(name) && record(server) &&
      Object.keys(server).every(key => allowed.includes(key)), "invalid MCP server");
    requireValue(server.type === undefined || server.type === "stdio", "unsupported MCP transport");
    requireValue(server.disabled === undefined || typeof server.disabled === "boolean", "invalid MCP disabled flag");
    requireValue(identifier(server.command) && (server.args === undefined || Array.isArray(server.args)) &&
      (server.args?.length ?? 0) <= 128 && [server.command, ...(server.args ?? [])].every(value =>
        typeof value === "string" && value.length <= 8192 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)), "invalid MCP program or arguments");
    requireValue(server.timeoutMs === undefined || Number.isSafeInteger(server.timeoutMs) &&
      server.timeoutMs > 0 && server.timeoutMs <= 300000, "invalid MCP request timeout");
    const names = new Set();
    for (const field of ["env","envFrom"]) {
      if (server[field] === undefined) continue;
      requireValue(record(server[field]), "invalid MCP environment map");
      for (const [key, value] of Object.entries(server[field])) {
        const canonical = process.platform === "win32" ? key.toUpperCase() : key;
        requireValue(envName.test(key) && !/^CODEFACTORY_CHILD_/i.test(key) && !names.has(canonical) &&
          typeof value === "string" && !value.includes("\0") && (field !== "envFrom" || envName.test(value)), "invalid MCP environment setting");
        names.add(canonical);
      }
    }
  }
}

const priceFields = ["inputPerMillion", "outputPerMillion", "cacheReadPerMillion", "cacheWritePerMillion"];

function validatePricing(pricing) {
  requireValue(record(pricing) && pricing.currency === "USD","unknown price currency");
  for (const key of priceFields) {
    if (key.startsWith("cache") && pricing[key] === undefined) continue;
    requireValue(Number.isFinite(pricing[key]) && pricing[key] >= 0,"invalid model pricing");
  }
}

function validateOptions(options) {
  requireValue(record(options),"invalid reasoning configuration");
  if (options.levels !== undefined) requireValue(Array.isArray(options.levels) && options.levels.every(identifier),"invalid reasoning levels");
  for (const fields of [options.on,options.off]) {
    if (fields === undefined) continue;
    requireValue(record(fields) && Object.keys(fields).every(k => k === "reasoning_effort" || k === "chat_template_kwargs"),
      "unsupported reasoning option");
    if (fields.reasoning_effort !== undefined) requireValue(identifier(fields.reasoning_effort),"invalid reasoning effort");
    if (fields.chat_template_kwargs !== undefined) {
      const kwargs=fields.chat_template_kwargs;
      requireValue(record(kwargs) && typeof kwargs.enable_thinking === "boolean" && Object.keys(kwargs).length === 1,
        "invalid reasoning template option");
    }
  }
}

function validateClassifier(config, group, modelIds) {
  requireValue(record(config) && typeof config.enabled === "boolean","invalid classifier");
  if (!config.enabled) return;
  requireValue(modelIds.has(config.model),"unknown classifier model");
  requireValue(Number.isSafeInteger(config.timeoutMs) && config.timeoutMs>0 && config.timeoutMs<=2147483647,"invalid classifier timeout");
  requireValue(Number.isSafeInteger(config.maxChars) && config.maxChars>0,"invalid classifier input limit");
  requireValue(config.modes === undefined || (Array.isArray(config.modes) && config.modes.every(identifier)),"invalid classifier mode");
  const categories=new Set(group.rules.map(rule => rule.category).filter(Boolean));
  requireValue(record(config.categories) && Object.keys(config.categories).length>0 &&
    Object.entries(config.categories).every(([key,description]) => categories.has(key) && identifier(description)),
    "invalid classifier categories");
}

function uniqueIds(entries, kind) {
  requireValue(Array.isArray(entries) && entries.length > 0, "missing " + kind);
  const ids = new Set();
  for (const entry of entries) {
    requireValue(record(entry) && identifier(entry.id) && !ids.has(entry.id), "invalid or repeated " + kind + " identifier");
    ids.add(entry.id);
  }
  return ids;
}

function validateConnection(info) {
  requireValue(record(info) && typeof info.baseURL === "string", "connection.baseURL is required");
  let url;
  try { url = new URL(info.baseURL); } catch { throw new Error("Invalid profile: connection URL"); }
  const local = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  requireValue(url.protocol === "https:" || (local && url.protocol === "http:"), "connection requires HTTPS or HTTP loopback");
  requireValue(!url.username && !url.password && !url.hash && !url.search, "unexpected URL credentials, query, or fragment");
  const relative = info.chatPath ?? "chat/completions";
  requireValue(typeof relative === "string" && /^(?:[A-Za-z0-9_~-]+\/)*[A-Za-z0-9_~-]+$/.test(relative), "invalid relative chat path");
  const headers = info.headers ?? {};
  requireValue(info.budgetProvider === undefined || ["pliny","none"].includes(info.budgetProvider), "invalid budget provider");
  const field = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
  requireValue(record(headers) && Object.entries(headers).every(([name, value]) =>
    field.test(name) && typeof value === "string" && !/[\r\n]/.test(value)), "invalid request headers");
  requireValue(info.timeoutMs === undefined || positiveNumber(info.timeoutMs), "invalid timeout");
  requireValue(info.apiKeyEnv === undefined || (typeof info.apiKeyEnv === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(info.apiKeyEnv)), "invalid credential reference");
  requireValue(info.authHeader === undefined || (typeof info.authHeader === "string" && field.test(info.authHeader)), "invalid credential header");
  requireValue(info.authScheme === undefined || (typeof info.authScheme === "string" && /^[A-Za-z0-9_-]*$/.test(info.authScheme)), "invalid credential scheme");
  return {...info, headers:{...headers}, chatPath:relative, timeoutMs:info.timeoutMs ?? 60000,
    authHeader:info.authHeader ?? "Authorization", authScheme:info.authScheme ?? "Bearer"};
}

function checkRule(rule, known) {
  requireValue(record(rule) && identifier(rule.name), "invalid rule name");
  requireValue(Array.isArray(rule.prefer) && rule.prefer.every(id => known.has(id)), "invalid rule model preference");
  const match = rule.match ?? {};
  requireValue(record(match), "invalid rule condition");
  const limits = ["minTokens","maxTokens","maxChars"];
  const allowed = new Set([...limits, "mode", "worker", "pattern", "images"]);
  requireValue(Object.keys(match).every(key => allowed.has(key)), "unknown condition");
  requireValue(limits.every(key => match[key] === undefined || (Number.isFinite(match[key]) && match[key] >= 0)), "invalid rule limit");
  requireValue(["worker","images"].every(key => match[key] === undefined || typeof match[key] === "boolean"), "invalid boolean condition");
  requireValue(match.mode === undefined || identifier(match.mode), "invalid mode");
  if (match.pattern !== undefined) {
    requireValue(typeof match.pattern === "string", "invalid text pattern");
    try { new RegExp(match.pattern, "i"); } catch { throw new Error("Invalid profile: invalid text pattern"); }
  }
}

export function normalizeProfile(raw) {
  requireValue(record(raw) && raw.version === 1, "unsupported format");
  const connection = validateConnection(raw.connection);
  if (raw.maxToolRounds !== undefined)
    requireValue(Number.isSafeInteger(raw.maxToolRounds) && raw.maxToolRounds >= 1 && raw.maxToolRounds <= 64,
      "maxToolRounds must be an integer from 1 to 64");
  if (raw.mcpServers !== undefined) validateMcpServers(raw.mcpServers);
  const modelIds = uniqueIds(raw.models, "model");
  if (raw.conversationTitle !== undefined)
    requireValue(record(raw.conversationTitle) && modelIds.has(raw.conversationTitle.model), "unknown conversation title model");
  if (raw.suggestions !== undefined)
    requireValue(record(raw.suggestions) && (raw.suggestions.model === undefined || modelIds.has(raw.suggestions.model)), "unknown suggestion model");
  if (raw.diffReview !== undefined)
    requireValue(record(raw.diffReview) && modelIds.has(raw.diffReview.model), "unknown diff review model");
  raw = withRouterPresets(raw, modelIds);
  if (raw.rules !== undefined) {
    const settings = raw.rules;
    requireValue(record(settings) && Object.keys(settings).every(key => ["enabled","maxTokens","userFiles"].includes(key)),
      "invalid workspace instruction settings");
    requireValue(settings.enabled === undefined || typeof settings.enabled === "boolean", "invalid instruction toggle");
    requireValue(settings.maxTokens === undefined || Number.isSafeInteger(settings.maxTokens) && settings.maxTokens >= 0 && settings.maxTokens <= 16000,
      "invalid instruction budget");
    requireValue(settings.userFiles === undefined || Array.isArray(settings.userFiles) && settings.userFiles.length <= 16 &&
      settings.userFiles.every(file => typeof file === "string" && file.length <= 4096 && isAbsolute(file) && !/[\x00-\x1f]/.test(file)) &&
      new Set(settings.userFiles).size === settings.userFiles.length, "invalid private instruction files");
  }
  if (raw.memory !== undefined) {
    requireValue(record(raw.memory) && (raw.memory.enabled === undefined || typeof raw.memory.enabled === "boolean"),"invalid memory settings");
    const limit=raw.memory.maxTokens;
    const groups=raw.memory.sharedWorkspaces;
    requireValue(groups===undefined || (record(groups) && Object.entries(groups).every(([name,roots])=>
      identifier(name) && Array.isArray(roots) && roots.length>0 && roots.every(root=>typeof root==="string" && isAbsolute(root)))),
      "invalid trusted memory workspace groups");
    requireValue(limit===undefined || limit==="auto" || (Number.isSafeInteger(limit) && limit>=0) ||
      (typeof limit==="string" && /^\d+(?:\.\d+)?%$/.test(limit) && Number(limit.slice(0,-1))<=100),"invalid memory budget");
  }
  if (raw.importing !== undefined)
    requireValue(record(raw.importing) && (raw.importing.assistantHeadings===undefined ||
      (Array.isArray(raw.importing.assistantHeadings) && raw.importing.assistantHeadings.every(name=>identifier(name) && name.length<=80))),"invalid transcript speaker headings");
  if (raw.compaction !== undefined) {
    const settings = raw.compaction;
    requireValue(record(settings), "invalid compaction settings");
    requireValue(settings.inputTokens === undefined || Number.isSafeInteger(settings.inputTokens) && settings.inputTokens > 0, "invalid compaction input budget");
    requireValue(settings.threshold === undefined || Number.isFinite(settings.threshold) && settings.threshold >= 0.1 && settings.threshold <= 0.95, "invalid compaction threshold");
    requireValue(settings.strategy === undefined || ["basic","summary"].includes(settings.strategy), "unknown compaction strategy");
    requireValue(settings.summaryModel === undefined || modelIds.has(settings.summaryModel), "unknown summary model");
  }
  const groupIds = uniqueIds(raw.profiles, "routing profile");
  requireValue(![...groupIds].some(id => modelIds.has(id)), "model and routing identifiers overlap");
  const selectable = new Set([...modelIds,...groupIds]);
  for (const model of raw.models) {
    requireValue(["contextWindow","maxInputTokens","maxOutputTokens"].every(key =>
      model[key] === undefined || positiveNumber(model[key])), "invalid model token limit");
    requireValue(model.images === undefined || typeof model.images === "boolean", "invalid image capability");
    requireValue(model.promptCache === undefined || model.promptCache === "content-blocks", "invalid prompt cache format");
    requireValue(model.priceTier === undefined || ["free", "paid"].includes(model.priceTier), "invalid model price tier");
    if (model.pricing !== undefined) validatePricing(model.pricing);
    if (model.reasoning !== undefined) validateOptions(model.reasoning);
  }
  requireValue(groupIds.has(raw.defaultProfile), "unknown default routing profile");
  for (const group of raw.profiles) {
    if (group.modelId !== undefined && group.modelId !== group.id) {
      requireValue(identifier(group.modelId) && !selectable.has(group.modelId), "ambiguous routing identifier");
      selectable.add(group.modelId);
    }
    requireValue(Array.isArray(group.pool) && group.pool.length > 0 && group.pool.every(id => modelIds.has(id)), "invalid candidate pool");
    if (group.automaticInputLimits !== undefined) {
      requireValue(record(group.automaticInputLimits) && Object.entries(group.automaticInputLimits).every(
        ([id,limit]) => group.pool.includes(id) && Number.isSafeInteger(limit) && limit > 0
      ), "invalid automatic input limits");
    }
    requireValue(group.contextMultiplier === undefined || positiveNumber(group.contextMultiplier), "invalid context multiplier");
    requireValue(Array.isArray(group.rules), "routing rules must be an array");
    group.rules.forEach(rule => checkRule(rule, modelIds));
    if (group.classifier !== undefined) validateClassifier(group.classifier,group,modelIds);
    if (group.decisionRouter !== undefined) validateDecisionRouter(group,modelIds);
    requireValue(new Set(group.rules.map(rule => rule.name)).size === group.rules.length, "duplicate routing rule");
    requireValue(["sticky","allowContextOverflow"].every(key => group[key] === undefined || typeof group[key] === "boolean"), "invalid routing flag");
    requireValue(group.categoryFallbacks === undefined || record(group.categoryFallbacks), "invalid category fallback");
    for (const fallback of Object.values(group.categoryFallbacks ?? {})) {
      requireValue(record(fallback) && Object.values(fallback).every(categories =>
        Array.isArray(categories) && categories.every(identifier)), "invalid category fallback");
    }
  }
  if (raw.defaultModel !== undefined) requireValue(modelIds.has(raw.defaultModel), "unknown concrete default");
  if (raw.aliases !== undefined) {
    requireValue(record(raw.aliases), "invalid aliases");
    const exact = raw.aliases.exact ?? {};
    const prefixes = raw.aliases.prefixes ?? [];
    requireValue(record(exact) && Object.entries(exact).every(([old,current]) => identifier(old) && identifier(current)), "invalid model alias");
    requireValue(Array.isArray(prefixes) && prefixes.every(item => record(item) && identifier(item.from) && identifier(item.to)),
      "invalid model alias prefix");
  }
  return {...raw, connection};
}

export function defaultProfilePath() {
  const appData = process.platform === "win32" ? (process.env.LOCALAPPDATA || join(homedir(),"AppData","Local")) :
    (process.env.XDG_CONFIG_HOME || join(homedir(),".config"));
  return join(appData, "CodeFactory", "profile.json");
}

export async function loadProfile(filePath = process.env.CODEFACTORY_PROFILE || defaultProfilePath()) {
  const text = await readFile(filePath, "utf8");
  let raw;
  try { raw = JSON.parse(text.replace(/^\uFEFF/, "")); } catch { throw new Error("Invalid profile: malformed JSON"); }
  return normalizeProfile(raw);
}

export function listModels(profile) {
  return profile.models.map(model => model.id);
}

export function priceTier(model) {
  if (!model.pricing) return model.priceTier ?? "unknown";
  return priceFields.some(field => model.pricing[field] > 0) ? "paid" : "free";
}

function catalogDescription(model) {
  if (typeof model.description === "string" && model.description.trim()) return {description:model.description.trim()};
  const capabilities = Array.isArray(model.capabilities) ? model.capabilities : [];
  const details = [model.images ? "Text and image input" : "Text input"];
  if (capabilities.includes("tools")) details.push("tool use");
  if (model.reasoning || capabilities.includes("reasoning")) details.push("reasoning");
  const capabilitiesText = details.join(" · ");
  if (!model.contextWindow) return {description:capabilitiesText};
  return {description:capabilitiesText + " · " + model.contextWindow.toLocaleString("en-US") + "-token context",
    capabilitiesText};
}

export function modelCatalog(profile) {
  return profile.models.map(model => {
    const capacity = modelInputCapacity(model);
    const {currency, inputPerMillion, outputPerMillion} = model.pricing || {};
    const capabilities = [...new Set([...(Array.isArray(model.capabilities) ? model.capabilities : []),
      ...(model.images ? ["images"] : []), ...(model.reasoning ? ["reasoning"] : [])])];
    return {
      id: model.id,
      displayName: (typeof model.displayName === "string" && model.displayName.trim()) || model.id,
      ...catalogDescription(model),
      ...(capabilities.length && {capabilities}),
      priceTier: priceTier(model),
      ...(model.pricing && {pricing:{currency, inputPerMillion, outputPerMillion}}),
      ...(Number.isSafeInteger(model.maxOutputTokens) && {maxOutputTokens:model.maxOutputTokens}),
      ...(Number.isSafeInteger(model.contextWindow) && {contextWindow:model.contextWindow}),
      ...(Number.isFinite(capacity) && {inputCapacity:capacity})
    };
  });
}
