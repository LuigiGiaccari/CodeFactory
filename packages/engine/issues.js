import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

const defaultRepository = "LuigiGiaccari/CodeFactory";

function paths(home, id) {
  if (typeof id !== "string" || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id)) throw new Error("Invalid report ID.");
  const dir = path.join(home, "reports");
  return { dir, report: path.join(dir, id + ".json"), receipt: path.join(dir, id + ".submission.json") };
}

export async function prepareIssue(home, config, id) {
  const repository = config.reporting?.githubRepository ?? defaultRepository;
  if (typeof repository !== "string" || !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(repository)) {
    throw new Error("Invalid GitHub issue repository in the selected profile.");
  }
  const raw = await fs.readFile(paths(home, id).report, "utf8");
  if (Buffer.byteLength(raw) > 60_000) throw new Error("Report is too large for a GitHub issue. Save a report without the transcript or share the private file separately.");
  const record = JSON.parse(raw);
  if (record.reportId !== id || record.product !== "CodeFactory") throw new Error("Invalid local report.");
  const title = "Conversation bug report " + id;
  const ticks = Math.max(2, ...Array.from(raw.matchAll(/`+/g), match => match[0].length));
  const fence = "`".repeat(ticks + 1);
  const body = "Conversation diagnostics attached below.\n\n" + fence + "json\n" + raw.trimEnd() + "\n" + fence;
  const previewId = createHash("sha256").update(JSON.stringify([repository,title,body])).digest("hex");
  return { repository, title, body, previewId };
}

function github(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("gh", args, { cwd: homedir(), shell: false, windowsHide: true,
      env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_HOST: "github.com" }, stdio: ["ignore","pipe","pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", chunk => { if (stdout.length < 8192) stdout += chunk; });
    child.stderr.on("data", chunk => { if (stderr.length < 8192) stderr += chunk; });
    child.once("error", err => {
      reject(Object.assign(new Error("Install GitHub CLI and sign in to create an issue. The private report is saved."), { definitelyUnsent: err.code === "ENOENT" }));
    });
    child.once("close", code => {
      if (!code) return resolve(stdout.trim());
      const refused = /HTTP (40[134]|422)|not logged|authentication required|issues are disabled|permission denied/i.test(stderr);
      reject(Object.assign(new Error(refused ? "GitHub refused the request. Check the signed-in account and issue permissions." :
        "GitHub CLI could not confirm submission. Check the destination for the report ID."), { definitelyUnsent: refused }));
    });
  });
}

export async function publishIssue(home, config, id, previewId, runGitHub = github) {
  const issue = await prepareIssue(home, config, id);
  if (typeof previewId !== "string" || previewId !== issue.previewId) throw new Error("Review the current issue content and destination before submitting.");
  const { dir, receipt } = paths(home, id);
  try { await fs.writeFile(receipt, JSON.stringify({ state:"pending",repository:issue.repository }), { flag:"wx",mode:0o600 }); }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    const prior = JSON.parse(await fs.readFile(receipt, "utf8"));
    if (prior.state === "created" && prior.previewId === previewId) return { url:prior.url };
    throw new Error("This report already has a submission attempt. Check GitHub for its report ID before creating another.");
  }
  const bodyFile = path.join(dir, randomUUID() + ".body.tmp");
  try {
    await fs.writeFile(bodyFile, issue.body, {flag:"wx",mode:0o600});
    const url = await runGitHub(["issue","create","--repo","github.com/" + issue.repository,"--title",issue.title,"--body-file",bodyFile]);
    const prefix = "https://github.com/" + issue.repository + "/issues/";
    if (!url.toLowerCase().startsWith(prefix.toLowerCase()) || !/^\d+$/.test(url.slice(prefix.length))) throw new Error("Check GitHub for the report ID to confirm submission.");
    const tmp = receipt + "." + randomUUID();
    await fs.writeFile(tmp, JSON.stringify({state:"created",previewId,url}), { flag:"wx",mode:0o600 });
    await fs.rename(tmp, receipt);
    return { url };
  } catch (error) {
    if (error.definitelyUnsent) await fs.unlink(receipt);
    throw error;
  } finally { await fs.rm(bodyFile, {force:true}); }
}
