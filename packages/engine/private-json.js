import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export async function publishFile(tmp, file) {
  // Windows can deny the atomic replacement while another program reads the
  // destination without sharing delete access. Keep the same snapshot and
  // writer lock during the bounded retry; readers always see complete JSON.
  for (let pause = 10; ; pause *= 2) {
    try { await fs.rename(tmp,file); return; }
    catch (error) {
      if (process.platform !== "win32" || error.code !== "EPERM" || error.syscall !== "rename" || pause > 320) throw error;
      await delay(pause);
    }
  }
}

export async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file,"utf8")); }
  catch (error) { if (error.code === "ENOENT") return fallback; throw error; }
}

// Some Electron versions omit the JS export. Their Windows libuv still
// accepts its UV_FS_O_TEMPORARY flag (0x0040) on numeric opens.
const deleteOnClose = constants.UV_FS_O_TEMPORARY ?? 0x0040;

async function removeWindowsEditName(file,handle) {
  try {
    // Drop the directory entry immediately even if a delete-sharing reader
    // outlives us. Delete-on-close alone waits for that reader to close.
    const [held,named] = await Promise.all([handle.stat({bigint:true}),fs.lstat(file,{bigint:true})]);
    if (held.dev === named.dev && held.ino === named.ino) await fs.unlink(file);
  } catch (error) {
    // The kernel still owns cleanup of the original name on close.
    if (!["ENOENT","EPERM","EACCES","EBUSY"].includes(error.code)) throw error;
  } finally { await handle.close(); }
}

export async function guardWindowsStagingLink(file) {
  // Open the existing file. Creating it with this flag would
  // also set FILE_ATTRIBUTE_TEMPORARY on the user's published hard link.
  for (let pause = 10; ; pause *= 2) {
    try {
      const handle = await fs.open(file,constants.O_RDONLY | deleteOnClose);
      return () => removeWindowsEditName(file,handle);
    }
    catch (error) {
      if (!["EBUSY","EPERM","EACCES"].includes(error.code) || pause > 320) throw error;
      await delay(pause);
    }
  }
}

// Windows closes this handle even if the application exits before its finally
// block. The kernel removes exactly the file created by this writer.
export async function openWriterLock(lock,{unlinkOnWindows=false}={}) {
  const windows = process.platform === "win32";
  const flags = windows ? constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | deleteOnClose : "wx";
  const handle = await fs.open(lock,flags,0o600);
  if (windows && unlinkOnWindows) return () => removeWindowsEditName(lock,handle);
  return async () => {
    await handle.close();
    if (!windows) await fs.unlink(lock);
  };
}

async function acquireLock(lock,label,waitMs) {
  const deadline=performance.now()+waitMs;
  for (let pause=10;;pause=Math.min(100,pause*2)) {
    try { return await openWriterLock(lock); }
    catch (error) {
      // On Windows a lock being unlinked can briefly deny CREATE_NEW before it disappears.
      if (error.code !== "EEXIST" && !(waitMs && process.platform==="win32" && error.code==="EPERM")) throw error;
      const remaining=deadline-performance.now();
      if (remaining<=0) {
        if (error.code!=="EEXIST") throw error;
        throw new Error(label + " is being edited by another client. Retry after it finishes.");
      }
      await delay(Math.min(remaining,pause*(0.5+Math.random())));
    }
  }
}

export async function withFileLock(file, label, action, waitMs=0) {
  const lock = file + ".lock";
  const release = await acquireLock(lock,label,waitMs);
  try { return await action(); }
  finally { await release(); }
}

export async function updateFile(file, initial, change, label, waitMs=0) {
  await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
  return withFileLock(file,label,async () => {
    const temp = file + "." + randomUUID() + ".tmp";
    try {
      const data = await readJson(file, initial);
      const result = change(data);
      await fs.writeFile(temp,JSON.stringify(data,null,2),{flag:"wx",mode:0o600});
      await publishFile(temp,file);
      return result;
    } finally { await fs.rm(temp,{force:true}); }
  },waitMs);
}
