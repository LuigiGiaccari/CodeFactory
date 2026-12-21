import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

// Keep each generated text file below GitHub's 25 MB issue attachment limit.
const maxFileBytes = 20_000_000;

function* parts(name, text) {
  const data = Buffer.from(text);
  if (data.length <= maxFileBytes) {
    yield {name,data};
    return;
  }
  const stem = path.parse(name).name;
  let start = 0, number = 1;
  while (start < data.length) {
    let end = Math.min(start + maxFileBytes, data.length);
    // Splitting on UTF-8 code point boundaries keeps each part readable
    // and lets concatenation reproduce the complete original byte stream.
    while (end < data.length && (data[end] & 0xc0) === 0x80) end--;
    yield {name:stem + "-" + String(number++).padStart(3,"0") + ".txt",data:data.subarray(start,end)};
    start = end;
  }
}

export async function writeIssueAttachments(dir, record) {
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  const {transcript,...diagnostics} = record;
  const attachments = [];
  async function save(name,text) {
    for (const part of parts(name,text)) {
      const file = path.join(dir,part.name);
      // Link a complete file into place once. Another preview can reuse it,
      // and the user can edit a prepared attachment before sharing it.
      const tmp = file + "." + randomUUID() + ".tmp";
      let data;
      try {
        data = await fs.readFile(file);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        try {
          await fs.writeFile(tmp,part.data,{flag:"wx",mode:0o600});
          await fs.link(tmp,file);
          data = part.data;
        } catch (conflict) {
          if (conflict.code !== "EEXIST") throw conflict;
          data = await fs.readFile(file);
        } finally { await fs.rm(tmp,{force:true}); }
      }
      attachments.push({name:part.name,path:file,bytes:data.length,sha256:createHash("sha256").update(data).digest("hex")});
    }
  }
  await save("diagnostics.json",JSON.stringify(diagnostics,null,2) + "\n");
  if (Array.isArray(transcript) && transcript.length) {
    const text = transcript.map(message => message.role + "\n" + message.text).join("\n\n");
    await save("conversation.txt",text + "\n");
  }
  return attachments;
}
