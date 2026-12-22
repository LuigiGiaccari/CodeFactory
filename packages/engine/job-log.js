import fs from "node:fs/promises";
import { isUtf8 } from "node:buffer";
import path from "node:path";
import { publishFile } from "./private-json.js";

// Keep the first and last 512 KiB. A rolling tail avoids copying the entire
// retained log for every chunk of a verbose process.
const half = 512 * 1024;
export function retainedJobLog() {
  const head = Buffer.alloc(half), tail = Buffer.alloc(half);
  let bytes = 0, cursor = 0;
  return {
    append(chunk) {
      const start = Math.min(bytes,half);
      bytes += chunk.length;
      const written = chunk.copy(head,start,0,Math.min(chunk.length,half-start));
      const rest = chunk.subarray(written);
      if (rest.length >= half) {
        rest.copy(tail,0,rest.length-half);
        cursor = 0;
      } else {
        const n = rest.copy(tail,cursor);
        rest.copy(tail,0,n);
        cursor = (cursor+rest.length)%half;
      }
    },
    async save(dir) {
      const end = Math.min(half,Math.max(0,bytes-half));
      const metadata = Buffer.alloc(8);
      metadata.writeBigUInt64LE(BigInt(Math.max(0,bytes-2*half)));
      const oldest = end === half ? cursor : 0;
      const data = Buffer.concat([metadata,head.subarray(0,Math.min(bytes,half)),
        tail.subarray(oldest,end),tail.subarray(0,oldest)]);
      // Exactly one worker writes this directory. Even an interrupted write
      // leaves at most one bounded temporary file beside the last snapshot.
      const file = path.join(dir,"retained.log"), tmp = file + ".tmp";
      await fs.writeFile(tmp,data,{mode:0o600});
      await publishFile(tmp,file);
    },
  };
}

export async function readJobLog(dir,state) {
  let data;
  try { data = await fs.readFile(path.join(dir,"retained.log")); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    return {parts:[state.output || ""],tailOnly:!!state.truncated};
  }
  if (data.length < 8 || data.length > 8+2*half) throw Error("The retained job log is incomplete.");
  const omittedBytes = Number(data.readBigUInt64LE());
  const chunks = omittedBytes ? [data.subarray(8,8+half),data.subarray(8+half)] : [data.subarray(8)];
  const parts = chunks.map(chunk=>chunk.toString("utf8"));
  // A rotated boundary can bisect a character. Re-encoding its replacement
  // would shift later byte positions, so retain the original bytes in that case.
  const rawParts = chunks.map(chunk=>isUtf8(chunk) ? null : chunk);
  return {parts,omittedBytes,byteStarts:omittedBytes ? [0,half+omittedBytes] : [0],
    ...(rawParts.some(Boolean) && {rawParts})};
}
