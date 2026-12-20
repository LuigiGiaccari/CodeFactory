import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { publishFile } from "./private-json.js";
import { toolEnvironment } from "./program.js";

const changed = "The profile changed during this save. Reload the server list.";

// Create the staged file with a private DACL before putting any profile
// bytes in it. File.Replace carries the destination's DACL to the new file.
const replaceWindows = [
  "$ErrorActionPreference = 'Stop'",
  "$file = $env:CF_PROFILE_TARGET",
  "$temp = $env:CF_PROFILE_STAGE",
  "$acl = [Security.AccessControl.FileSecurity]::new()",
  "$acl.SetAccessRuleProtection($true, $false)",
  "$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User",
  "$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'Allow'))",
  "$out = [IO.FileStream]::new($temp, 'CreateNew', [Security.AccessControl.FileSystemRights]::Write, 'None', 8192, 'None', $acl)",
  "try { [Console]::OpenStandardInput().CopyTo($out); if ($out.Length -ne [long]$env:CF_PROFILE_BYTES) { exit 2 } } finally { $out.Dispose() }",
  "$old = [IO.File]::Open($file, 'Open', 'Read', [IO.FileShare]'Read,Delete')",
  "try {",
  "  $digest = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($old)).Replace('-','')",
  "  if ($digest -ne $env:CF_PROFILE_ORIGINAL) { exit 3 }",
  "  [IO.File]::Replace($temp, $file, [System.Management.Automation.Language.NullString]::Value, $false)",
  "} finally { $old.Dispose() }",
].join("\n");

async function windowsSave(file, tmp, original, next) {
  const shell = path.join(process.env.SystemRoot,"System32/WindowsPowerShell/v1.0/powershell.exe");
  const child = spawn(shell,["-NoLogo","-NoProfile","-NonInteractive","-Command",replaceWindows],{
    cwd:path.dirname(shell),windowsHide:true,stdio:["pipe","ignore","ignore"],
    env:{...toolEnvironment(),CF_PROFILE_TARGET:file,CF_PROFILE_STAGE:tmp,CF_PROFILE_BYTES:String(Buffer.byteLength(next)),
      CF_PROFILE_ORIGINAL:createHash("sha256").update(original).digest("hex")},
  });
  const code = await new Promise((resolve,reject) => {
    child.once("error",reject);
    child.once("close",resolve);
    child.stdin.on("error",reject);
    child.stdin.end(next);
  });
  if (code === 3) throw new Error(changed);
  if (code !== 0) throw new Error("Could not replace the private profile. Check its file permissions and retry.");
}

export async function replaceProfile(file, original, next) {
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    if (process.platform === "win32") return await windowsSave(file,tmp,original,next);
    const mode = (await fs.stat(file)).mode & 0o777;
    await fs.writeFile(tmp,next,{flag:"wx",mode:0o600});
    await fs.chmod(tmp,mode);
    if (await fs.readFile(file,"utf8") !== original) throw new Error(changed);
    await publishFile(tmp,file);
  } finally { await fs.rm(tmp,{force:true}); }
}
