import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { listSessions, readSession, withSession } from "../packages/engine/sessions.js";

test("overlapping edits to the same conversation cannot lose a turn; an error releases the lock", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cf-session-lock-"));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const home = path.join(root,"state");
  const project = path.join(root,"project");
  await fs.mkdir(project);
  const sessionId = await withSession(home,project,undefined,async (session,_workspace,save) => {
    session.title = "Original";
    await save();
    return session.sessionId;
  });
  let release, acquired;
  const started = new Promise(resolve => { acquired = resolve; });
  const paused = new Promise(resolve => { release = resolve; });
  const first = withSession(home,project,sessionId,async (session,_workspace,save) => {
    acquired(); await paused; session.title = "Updated"; await save();
    throw new Error("Intentional interruption");
  });
  await started;
  try {
    assert.equal((await readSession(home,project,sessionId)).title, "Original");
    await assert.rejects(withSession(home,project,sessionId,() => assert.fail("second writer acquired lock")), /in use/);
  } finally { release(); }
  await assert.rejects(first, /Intentional interruption/);
  await withSession(home,project,sessionId,async session => assert.equal(session.title,"Updated"));
  assert.deepEqual((await listSessions(home,project)).map(row => row.sessionId), [sessionId]);
});
