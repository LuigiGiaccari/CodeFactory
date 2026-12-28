import { randomUUID } from "node:crypto";
import { workspaceStorageKey } from "./workspace-storage.js";
import fs from "node:fs/promises";
import path from "node:path";
import { outsideWorkspace } from "./private-directory.js";
import { readManifest, withSessionMetadata } from "./sessions.js";
import { withWorktreeRun } from "./worktrees.js";

async function directory(home, workspace, sessionId) {
  const root = await fs.realpath(workspace || process.cwd());
  const key = workspaceStorageKey(home,root);
  const dir = path.join(home, "mail", key, sessionId);
  await outsideWorkspace(dir, root);
  return dir;
}

async function names(dir) {
  try { return (await fs.readdir(dir)).filter(n => /^\d{13}-[a-f\d-]{36}\.json$/.test(n)).sort(); }
  catch (error) { if (error.code === "ENOENT") return []; throw error; }
}

async function records(dir, items) {
  return Promise.all(items.map(async name => JSON.parse(await fs.readFile(path.join(dir,name),"utf8"))));
}

export async function pendingMail(home, workspace, session) {
  const dir = await directory(home,workspace,session.sessionId);
  const received = new Set(session.receivedMail || []);
  const unread = (await names(dir)).filter(n => !received.has(n.slice(0,-5)));
  return records(dir,unread.slice(0,8));
}

export function mailActions(home) {
  return {
    async inbox({workspace,sessionId,before}) {
      await readManifest(home,workspace,sessionId);
      const dir = await directory(home,workspace,sessionId);
      const entries = (await names(dir)).reverse().filter(n => !before || n.slice(0,-5) < before);
      const messages = await records(dir, entries.slice(0,50));
      return {messages,before:entries.length > messages.length ? messages.at(-1).id : null};
    },
    async sendMessage({workspace,sessionId,to,text,replyId}) {
      if (sessionId === to) throw Error("Choose a different recipient conversation.");
      if (typeof text !== "string" || !text.trim() || Buffer.byteLength(text) > 4096)
        throw Error("Enter a message of up to 4 KiB.");
      return withWorktreeRun(home,workspace,()=>withSessionMetadata(home,workspace,to,async()=>{
        await readManifest(home,workspace,sessionId);
        const dir = await directory(home,workspace,to);
        await fs.mkdir(dir,{recursive:true,mode:0o700});
        const id = Date.now()+"-"+randomUUID();
        const record = {id,from:sessionId,to,text:text.trim(),sentAt:new Date().toISOString()};
        if (replyId && /^\d{13}-[a-f\d-]{36}$/.test(replyId)) {
          const inbox=await directory(home,workspace,sessionId);
          const [original]=await records(inbox,[replyId+".json"]).catch(()=>[]);
          // Never quote a third conversation, even with a forged reply ID.
          if (original?.from===to && original.to===sessionId && original.id===replyId)
            record.reply={id:replyId,text:original.text};
          else record.reply={id:replyId};
        }
        const file = path.join(dir,id+".json");
        const temp = file+".tmp";
        try {
          await fs.writeFile(temp,JSON.stringify(record),{flag:"wx",mode:0o600});
          await fs.rename(temp,file);
        } finally { await fs.rm(temp,{force:true}); }
        return record;
      }));
    },
  };
}
