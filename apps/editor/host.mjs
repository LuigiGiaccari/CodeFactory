import fs from "node:fs/promises";
import { basename } from "node:path";
import { createHash } from "node:crypto";

const maxAttachment = 64000;
export function createChatHost(api) {
  let engine;
  let workspace;
  let busy;
  let sessionId;
  let attachment;
  let reportPath, reportId, issuePreview, issueUrl;
  let pending = Promise.resolve();
  let runRequested = false;
  const post = (type, data = {}) => api.post({ type, ...data });
  function changeConversation(id) {
    sessionId = id;
    attachment = reportPath = reportId = issuePreview = issueUrl = undefined;
    post("clear");
  }
  async function getEngine() {
    if (!engine) {
      try {
        engine = await api.createEngine({ profilePath: (await api.getProfile()) || undefined });
      } catch (error) {
        if (error.code === "ENOENT")
          throw Error("Choose a configuration file using Choose profile to start a conversation.");
        throw error;
      }
    }
    return engine;
  }
  async function refresh() {
    workspace = await api.getWorkspace();
    const workspaceKey = createHash("sha256")
      .update(workspace || "")
      .digest("hex");
    post("location", { workspace: workspace ? basename(workspace) : "No workspace", workspaceKey });
    const instance = await getEngine();
    const sessions = workspace ? await instance.sessions(workspace) : [];
    post("ready", {
      models: instance.models(),
      presets: instance.presets?.() || [],
      sessions,
      sessionId,
    });
    if (sessionId && instance.conversationCost)
      post("cost", { cost: await instance.conversationCost({ workspace, sessionId }) });
  }
  async function dispatch(message) {
    try {
      if (message.type === "setup") {
        const selected = await api.chooseProfile();
        if (!selected) return;
        engine = undefined;
        changeConversation(undefined);
        await refresh();
      } else if (message.type === "chooseWorkspace") {
        if (!(await api.chooseWorkspace())) return;
        changeConversation(undefined);
        await refresh();
      } else if (message.type === "ready") {
        await refresh();
      } else if (message.type === "report") {
        if (!workspace || !sessionId) throw Error("Select a conversation to report.");
        if (typeof message.description !== "string" || !message.description.trim())
          throw Error("Describe the problem before creating a report.");
        const instance = await getEngine();
        const report = await instance.reportConversation({
          workspace,
          sessionId,
          description: message.description.trim(),
          includeTranscript: message.includeTranscript === true,
        });
        reportPath = report.path;
        reportId = report.reportId;
        issuePreview = undefined;
        issueUrl = undefined;
        post("reported", { path: report.path });
      } else if (message.type === "showReport") {
        if (reportPath) await api.showReport(reportPath);
      } else if (message.type === "previewIssue") {
        if (!reportId) throw Error("Save a local report first.");
        issuePreview = await (await getEngine()).prepareIssue({ reportId });
        post("issuePreview", {
          repository: issuePreview.repository,
          title: issuePreview.title,
          body: issuePreview.body,
        });
      } else if (message.type === "cancelIssue") {
        issuePreview = undefined;
      } else if (message.type === "publishIssue") {
        const preview = issuePreview;
        issuePreview = undefined;
        if (!preview || !reportId || message.confirmed !== true)
          throw Error("Preview the issue before publishing it.");
        const result = await (await getEngine()).publishIssue({
          reportId,
          previewId: preview.previewId,
        });
        const published = new URL(result.url);
        if (
          published.protocol !== "https:" ||
          published.hostname !== "github.com" ||
          published.port ||
          published.username ||
          published.password ||
          !/^\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/issues\/\d+$/.test(published.pathname)
        )
          throw Error("The returned GitHub issue address is invalid.");
        issueUrl = published.href;
        post("issuePublished", { url: issueUrl });
      } else if (message.type === "openIssue") {
        if (issueUrl) await api.openIssue(issueUrl);
      } else if (message.type === "new") {
        changeConversation(undefined);
        await refresh();
      } else if (message.type === "resume") {
        if (!workspace) throw Error("Choose a workspace first.");
        const sessions = await (await getEngine()).sessions(workspace);
        if (!sessions.some((s) => s.sessionId === message.sessionId))
          throw Error("This conversation is unavailable in the current workspace.");
        const instance = await getEngine();
        const history = await instance.conversationHistory({ workspace, sessionId: message.sessionId });
        changeConversation(message.sessionId);
        post("resumed", { sessionId, history });
        if (instance.conversationCost)
          post("cost", { cost: await instance.conversationCost({ workspace, sessionId }) });
      } else if (message.type === "attach") {
        const filename = await api.chooseAttachment();
        if (!filename) return;
        const stat = await fs.stat(filename);
        if (!stat.isFile() || stat.size > maxAttachment)
          throw Error("Choose a text file of 64 KB or less.");
        const bytes = await fs.readFile(filename);
        if (bytes.length > maxAttachment || bytes.includes(0))
          throw Error("Choose a text file of 64 KB or less.");
        attachment = {
          name: basename(filename),
          text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        };
        post("attached", { name: attachment.name });
      } else if (message.type === "run") {
        if (
          typeof message.prompt !== "string" ||
          !message.prompt.trim() ||
          message.prompt.length > 200000
        )
          return;
        const controller = busy;
        post("running");
        try {
          const instance = await getEngine();
          if (controller.signal.aborted) return;
          if (!workspace) throw Error("Choose a workspace before starting a conversation.");
          let streamed = false;
          const result = await instance.run({
            workspace,
            sessionId,
            prompt: message.prompt.trim(),
            attachments: attachment ? [attachment] : [],
            model: message.model || undefined,
            profile: message.profile || undefined,
            signal: controller.signal,
            onText: (chunk) => {
              streamed = true;
              post("delta", { text: String(chunk) });
            },
            approveEdit: async (change) => {
              if (controller.signal.aborted) return false;
              return (await api.approve(change)) && !controller.signal.aborted;
            },
            approveCommand: async (command) => {
              if (controller.signal.aborted) return false;
              return (await api.approveCommand?.(command, controller.signal)) === true && !controller.signal.aborted;
            },
          });
          sessionId = result.sessionId;
          if (result.cost) post("cost", { cost: result.cost });
          if (!streamed && result.text) post("delta", { text: result.text });
          attachment = undefined;
          post("attached", { name: "" });
          await refresh();
        } catch (error) {
          if (error.sessionId) {
            sessionId = error.sessionId;
            await refresh().catch(() => {});
          }
          throw error;
        } finally {
          busy = undefined;
          post("finished");
        }
      }
    } catch (error) {
      post("error", {
        message:
          error.name === "AbortError"
            ? "Request cancelled."
            : String(error.message || "The request failed."),
      });
    }
  }
  function handle(message) {
    if (!message || typeof message !== "object") return Promise.resolve();
    if (message.type === "cancel") {
      busy?.abort();
      return Promise.resolve();
    }
    if (runRequested) return Promise.resolve();
    if (message.type === "run") {
      runRequested = true;
      busy = new AbortController();
    }
    // Keep reports, previews and workspace changes in arrival order, including
    // while a native dialog is open. Stop remains available outside this queue.
    const result = pending.then(() => dispatch(message));
    pending = result.catch(() => {});
    if (message.type === "run") return result.finally(() => { runRequested = false; busy = undefined; });
    return result;
  }
  return { handle, cancel: () => busy?.abort() };
}
