import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { preferenceStem, withSessionMetadata } from "./sessions.js";
import { readJson, updateFile } from "./private-json.js";
import { mcpPrivacyFilter, productVersion, scrub } from "./reports.js";
import { writeIssueAttachments } from "./issue-attachments.js";
import { crashDiagnostics } from "./desktop-crash.js";

const defaultRepository = "LuigiGiaccari/CodeFactory";

function paths(home, id) {
  if (typeof id !== "string" || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id)) throw new Error("Invalid report ID.");
  const dir = path.join(home, "reports");
  return { dir, report: path.join(dir, id + ".json"), receipt: path.join(dir, id + ".submission.json") };
}

export function issueRepository(config) {
  const repository = config?.reporting?.githubRepository ?? defaultRepository;
  if (typeof repository !== "string" || !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(repository)) {
    throw new Error("Invalid GitHub issue repository in the selected profile.");
  }
  return repository;
}

function validIssueUrl(repository,url) {
  const prefix = "https://github.com/" + repository + "/issues/";
  return typeof url === "string" && url.toLowerCase().startsWith(prefix.toLowerCase()) && /^\d+$/.test(url.slice(prefix.length));
}

export async function issueReporting(home, config, {workspace, sessionId, repository:reviewed, enabled}) {
  const repository = issueRepository(config);
  const file = (await preferenceStem(home,workspace,sessionId)) + ".issue-reporting";
  if (enabled !== undefined) {
    if (typeof enabled !== "boolean" || reviewed !== repository) throw Error("Review the current GitHub repository before changing automatic reporting.");
    await withSessionMetadata(home,workspace,sessionId,()=>updateFile(file, {}, data => {
      data.repository = enabled ? repository : null;
    }, "Issue reporting"));
  }
  const settings = await readJson(file,{});
  return {repository, enabled:settings.repository === repository,
    lastUrl:validIssueUrl(repository,settings.lastUrl) ? settings.lastUrl : undefined};
}

export async function fileTurnFailure(home, config, {workspace,sessionId,failure}, runGitHub = github) {
  const {repository, enabled} = await issueReporting(home,config,{workspace,sessionId});
  if (!enabled) return;
  const category = failure.type === "provider" ? "Provider request failed" : "Conversation turn failed";
  const status = Number.isInteger(failure.httpStatus) && failure.httpStatus >= 100 && failure.httpStatus < 600 ? failure.httpStatus : null;
  const title = category + (status ? " (HTTP " + status + ")" : "");
  // A retry or second window with the same failure reuses this chat's receipt.
  const root = await fs.realpath(workspace);
  const key = createHash("sha256").update(JSON.stringify([repository,process.platform === "win32" ? root.toLowerCase() : root,sessionId,productVersion,title])).digest("hex").slice(0,32);
  const id = [key.slice(0,8),key.slice(8,12),key.slice(12,16),key.slice(16,20),key.slice(20)].join("-");
  const body = [title, "", "CodeFactory " + productVersion + " on " + process.platform + " " + process.arch,
    "Automatic diagnostic ID: " + id].join("\n");
  const result = await submitIssue(home,id,{repository,title,body,previewId:key},runGitHub);
  await withSessionMetadata(home,workspace,sessionId,stem=>updateFile(stem+".issue-reporting",{},data => {
    data.lastUrl=result.url;
  }, "Issue reporting", 1000));
  return result;
}

export async function prepareIssue(home, config, id, attachmentMode = false) {
  const repository = issueRepository(config);
  const {dir,report} = paths(home,id);
  const raw = await fs.readFile(report, "utf8");
  const record = JSON.parse(raw);
  if (record.kind === "desktop-crash") return crashIssuePreview(repository, config, id, record);
  if (record.reportId !== id || record.product !== "CodeFactory") throw new Error("Invalid local report.");
  const title = record.formatVersion >= 2
    ? (record.description || "Conversation bug report").trim().split(/\r?\n/,1)[0].slice(0,120) || "Conversation bug report"
    : "Conversation bug report " + id;
  if (!attachmentMode && Buffer.byteLength(raw) <= 60_000) {
    const ticks = Math.max(2, ...Array.from(raw.matchAll(/`+/g), match => match[0].length));
    const fence = "`".repeat(ticks + 1);
    const body = "Conversation diagnostics attached below.\n\n" + fence + "json\n" + raw.trimEnd() + "\n" + fence;
    if (Buffer.byteLength(body) <= 60_000) {
      const previewId = createHash("sha256").update(JSON.stringify([repository,title,body])).digest("hex");
      return {repository,title,body,previewId};
    }
  }
  const digest = createHash("sha256").update(raw).digest("hex");
  const attachments = await writeIssueAttachments(path.join(dir,id,digest.slice(0,16)),record);
  const body = [String(record.description || title).trim().slice(0,8000), "",
    "CodeFactory diagnostic ID: " + id, "Report files: " + attachments.map(file => file.name).join(", ")].join("\n");
  const hashes = attachments.map(file => file.sha256);
  const previewId = "files-" + createHash("sha256").update(JSON.stringify([repository,title,body,digest,hashes])).digest("hex");
  return {repository,title,body,previewId,attachments};
}

function crashIssuePreview(repository, config, id, record) {
  const details = crashDiagnostics(record,id);
  if (record.description !== undefined && (typeof record.description !== "string" || record.description.length > 2000))
    throw new Error("Crash report notes must contain at most 2,000 characters.");
  const connection = config?.connection;
  const apiKey = connection?.apiKeyEnv && process.env[connection.apiKeyEnv];
  const notes = scrub(mcpPrivacyFilter(config ?? {}, true)(record.description?.trim() || ""),
    [apiKey, ...Object.values(connection?.headers ?? {})].filter(value => typeof value === "string"));
  const title = "CodeFactory Desktop " + record.processType + " — " + record.reason;
  const body = [notes, "```json\n" + JSON.stringify(details,null,2) + "\n```"].filter(Boolean).join("\n\n");
  const previewId = createHash("sha256").update(JSON.stringify([repository,title,body])).digest("hex");
  return {repository,title,body,previewId};
}

export async function prepareCrashIssue(home, config, id) {
  const repository = issueRepository(config);
  const raw = await fs.readFile(paths(home,id).report, "utf8");
  return crashIssuePreview(repository, config, id, JSON.parse(raw));
}

function github(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("gh", args, { cwd: homedir(), shell: false, windowsHide: true, timeout:60_000,
      env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_HOST: "github.com" }, stdio: ["ignore","pipe","pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", chunk => { if (stdout.length < 8192) stdout += chunk; });
    child.stderr.on("data", chunk => { if (stderr.length < 8192) stderr += chunk; });
    child.once("error", err => {
      reject(Object.assign(new Error("Install GitHub CLI and sign in to create an issue. The private report is saved."), { definitelyUnsent: err.code === "ENOENT" }));
    });
    child.once("close", code => {
      if (!code) return resolve(stdout.trim());
      const refused = code === 4 || /HTTP (40[134]|422)|not logged|gh auth login|authentication required|issues are disabled|permission denied|unauthorized: as an enterprise managed user/i.test(stderr);
      reject(Object.assign(new Error(refused ? "GitHub refused the request. Check the signed-in account and issue permissions." :
        "GitHub CLI could not confirm submission. Check the destination for the report ID."), { definitelyUnsent: refused }));
    });
  });
}

export async function publishIssue(home, config, id, previewId, runGitHub = github) {
  return publishReviewedIssue(home,id,previewId,runGitHub,
    prepareIssue(home,config,id,typeof previewId === "string" && previewId.startsWith("files-")));
}

export async function publishCrashIssue(home, config, id, previewId, runGitHub = github) {
  return publishReviewedIssue(home,id,previewId,runGitHub,prepareCrashIssue(home,config,id));
}

async function publishReviewedIssue(home, id, previewId, runGitHub, preview) {
  let issue;
  try {
    issue = await preview;
    if (typeof previewId !== "string" || previewId !== issue.previewId)
      throw new Error("Review the current issue content and destination before submitting.");
  } catch (error) {
    throw Object.assign(error,{definitelyUnsent:true});
  }
  const result = await submitIssue(home,id,issue,runGitHub);
  return issue.attachments ? {...result,attachments:issue.attachments} : result;
}

async function submitIssue(home,id,issue,runGitHub) {
  const {previewId} = issue;
  const recovery = "Check " + issue.repository + " for diagnostic ID " + id + ".";
  const { dir, receipt } = paths(home, id);
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  try { await fs.writeFile(receipt, JSON.stringify({ state:"pending",repository:issue.repository }), { flag:"wx",mode:0o600 }); }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    const prior = JSON.parse(await fs.readFile(receipt, "utf8"));
    if (prior.state === "created" && prior.previewId === previewId && validIssueUrl(issue.repository,prior.url)) return { url:prior.url };
    throw new Error("This report already has a submission attempt. " + recovery);
  }
  const bodyFile = path.join(dir, randomUUID() + ".body.tmp");
  try {
    await fs.writeFile(bodyFile, issue.body, {flag:"wx",mode:0o600});
    const url = await runGitHub(["issue","create","--repo","github.com/" + issue.repository,"--title",issue.title,"--body-file",bodyFile]);
    if (!validIssueUrl(issue.repository,url)) throw new Error("GitHub returned an unexpected issue URL.");
    const tmp = receipt + "." + randomUUID();
    await fs.writeFile(tmp, JSON.stringify({state:"created",previewId,url}), { flag:"wx",mode:0o600 });
    await fs.rename(tmp, receipt);
    return { url };
  } catch (error) {
    if (error.definitelyUnsent) await fs.unlink(receipt);
    else throw new Error(error.message + " " + recovery,{cause:error});
    throw error;
  } finally { await fs.rm(bodyFile, {force:true}); }
}
