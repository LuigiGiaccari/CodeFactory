import path from "node:path";
import fs from "node:fs/promises";
import {constants} from "node:fs";
import {fileURLToPath} from "node:url";
import {targetFile} from "./workspace.js";

// Classify a link without probing the file system. Hosts show the full external
// destination before touching a path supplied by a conversation.
export function conversationFileLocation(workspace, request) {
  let name = request?.path;
  const line = request?.line;
  const invalid = () => Error("Choose a local file path.");
  if (typeof name !== "string" || !name || name.length > 4096 ||
      line !== undefined && (!Number.isSafeInteger(line) || line < 1 || line > Number.MAX_SAFE_INTEGER - 128)) throw invalid();
  if (/^file:/i.test(name)) {
    if (!/^file:\/\/\/(?!\/)/i.test(name) || /[?#\\]/.test(name) ||
        decodeURIComponent(name).split("/").includes("..")) throw invalid();
    name = fileURLToPath(name);
  }
  name = name.replaceAll("\\","/");
  if (process.platform === "win32") {
    name = name.replace(/^\/([a-z]:\/)/i,"$1");
    // A drive-root-relative reference inherits the conversation's workspace
    // drive, even when the application is installed on another drive.
    if (/^\/(?!\/)/.test(name)) {
      const drive = /^[a-z]:/i.exec(workspace || process.cwd())?.[0];
      if (!drive) throw invalid();
      name = drive+name;
    }
  }
  const absolute = path.isAbsolute(name);
  const parts = name.replace(process.platform === "win32" ? /^[a-z]:\//i : /^\//,"").split("/");
  if (name.startsWith("//") || !absolute && !workspace ||
      process.platform === "win32" && absolute && !/^[a-z]:\//i.test(name) ||
      parts.some(part => part === ".." || part.toLowerCase() === ".git" || /[:<>"|?*\p{Cc}]/u.test(part) ||
        process.platform === "win32" && part !== "." && (/[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)))) throw invalid();
  const file = path.resolve(workspace || path.dirname(name),name);
  const relative = workspace ? path.relative(workspace,file) : undefined;
  const external = relative === undefined || path.isAbsolute(relative) ||
    relative === ".." || relative.startsWith(".."+path.sep);
  return {file,relative:external ? undefined : relative.split(path.sep).join("/"),line};
}

export async function checkConversationFile({file}) {
  const {stat} = await targetFile(path.dirname(file),path.basename(file));
  if (!stat || stat.nlink !== 1) throw Error("Choose an existing regular file without aliases.");
  return stat;
}

// Only pass recognized document formats to the operating system. Other files
// stay in a text viewer or open as a selection in the file manager.
export async function isConversationDocument(file,stat) {
  if (process.platform !== "win32" && (stat.mode & 0o111)) return false;
  const handle = await fs.open(file,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const current = await handle.stat();
    if (stat.dev !== current.dev || stat.ino !== current.ino || !current.isFile()) return false;
    const header = Buffer.alloc(12);
    const {bytesRead} = await handle.read(header,0,header.length,0);
    const bytes = header.subarray(0,bytesRead).toString("latin1");
    switch (path.extname(file).toLowerCase()) {
      case ".pdf": return bytes.startsWith("%PDF-");
      case ".png": return bytes.startsWith("\x89PNG\r\n\x1a\n");
      case ".jpg": case ".jpeg": return bytes.startsWith("\xff\xd8\xff");
      case ".gif": return /^GIF8[79]a/.test(bytes);
      case ".webp": return bytes.startsWith("RIFF") && bytes.endsWith("WEBP") && bytesRead===12;
      default: return false;
    }
  } finally { await handle.close(); }
}
