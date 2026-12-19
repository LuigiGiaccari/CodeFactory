import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

function scrub(text, sensitive) {
  let value = String(text);
  for (const token of sensitive) if (token) value = value.split(token).join("[redacted]");
  return value
    .replace(/(authorization\s*[:=]\s*(?:bearer\s+|basic\s+)?)[^\s"',}]+/gi, "$1[redacted]")
    .replace(/(["']?(?:api[_-]?key|access[_-]?token|password|secret)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, "$1[redacted]")
    .replace(/\b(?:github_pat_|gh[pousr]_|sk-)[A-Za-z0-9_-]{12,}/g, "[redacted]");
}

function reportSanitizer(config, workspace) {
  const conn = config.connection;
  const credential = conn.apiKeyEnv && process.env[conn.apiKeyEnv];
  const sensitive = [credential, conn.baseURL, new URL(conn.baseURL).hostname,
    path.resolve(workspace || process.cwd()), ...config.models.map(model => model.id),
    ...Object.entries(conn.headers ?? {}).filter(([key]) => /authorization|token|key|secret/i.test(key)).map(([,val])=>val)];
  return text => scrub(text, sensitive.filter(Boolean).sort((a,b) => b.length-a.length));
}

export async function writeReport({ home, config, workspace, session, cost, description, includeTranscript = false }) {
  if (typeof description !== "string" || !description.trim() || description.length > 8000) throw new Error("Describe the issue in 1 to 8,000 characters.");
  if (typeof includeTranscript !== "boolean") throw new Error("Transcript consent must be explicit.");
  const clean = reportSanitizer(config, workspace);
  const reportId = randomUUID();
  const turns = session.messages;
  const roles = {};
  for (const message of turns) roles[message.role] = (roles[message.role] || 0) + 1;
  const report = {
    formatVersion: 1, product: "CodeFactory", version: "0.1.0", reportId,
    createdAt: new Date().toISOString(), sessionId: session.sessionId,
    description: clean(description.trim()), platform: process.platform, architecture: process.arch,
    messagesByRole: roles, lastOutcome: session.outcome || "unrecorded", lastUpdated: session.updatedAt,
    ...(session.failure && { failure: session.failure }), cost,
  };
  if (includeTranscript) {
    report.transcript = turns.filter(m => m.role === "user" || m.role === "assistant")
      .map(m => ({ role: m.role, text: clean(typeof m.content === "string" ? m.content : "") }));
  }
  const dir = path.join(home, "reports");
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, reportId + ".json");
  await fs.writeFile(file, JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  return { reportId, path: file };
}
