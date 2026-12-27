import fs from "node:fs/promises";

export const textLimit = 512 * 1024;
export const replacementFileLimit = 8 * 1024 * 1024;
const maximumLines = 256;
const maximumScan = 64 * 1024 * 1024;
const binaryControl = /[\x00-\x08\x0e-\x1f\x7f]/u;

export function validText(value) {
  return typeof value === "string" && value.isWellFormed() && !binaryControl.test(value);
}

export function unchanged(a, b) {
  return a?.ino === b?.ino && a?.dev === b?.dev && a?.size === b?.size && a?.mtimeMs === b?.mtimeMs && a?.ctimeMs === b?.ctimeMs;
}

export function readBounds({startLine,endLine}) {
  if (startLine === undefined && endLine === undefined) return null;
  const first = startLine === undefined ? 1 : startLine;
  const last = endLine === undefined ? first + maximumLines - 1 : endLine;
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first || last - first >= maximumLines) {
    throw new Error("Choose a 1-based inclusive range of 1 to 256 lines.");
  }
  return {first,last};
}

export async function readText(file, stat, options = {}, signal, fullLimit = textLimit) {
  return readContents(file,stat,options,signal,fullLimit,false);
}

export async function readTextPage(file, stat, options) {
  return readContents(file,stat,options,undefined,textLimit,options.alignEnd ? "end" : "start");
}

async function readContents(file, stat, options, signal, fullLimit, reportRange) {
  const range = readBounds(options);
  if (!stat) throw new Error("The requested text file does not exist.");
  if (!range && stat.size > fullLimit) throw new Error(fullLimit === textLimit
    ? "File exceeds the full-text limit. Use read_file with startLine and endLine."
    : "Targeted edits support files up to 8 MiB.");
  signal?.throwIfAborted();
  const handle = await fs.open(file,"r");
  try {
    const check = async () => {
      if (!unchanged(await handle.stat(),stat)) throw new Error("The file changed while reading. Request it again.");
    };
    await check();
    const decoder = new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let output = "", bytes = 0, scanned = 0, line = 1, deferredCR = "", lastLine = 0, hasNext = false;
    let completedLength = 0, pageFull = false;
    // When paging backwards the result must end at the preceding line. Keep
    // a bounded suffix as we scan, dropping older complete lines as needed.
    const tail = [];
    function appendTail(text) {
      let row = tail.at(-1);
      if (row?.line !== line) {
        if (row?.oversized) tail.pop();
        row = {line,parts:[],bytes:0};
        tail.push(row);
      }
      if (row.oversized) return;
      const size = Buffer.byteLength(text);
      row.bytes += size;
      bytes += size;
      while (bytes > textLimit && tail.length > 1) bytes -= tail.shift().bytes;
      if (row.bytes > textLimit) {
        row.parts = [];
        row.oversized = true;
        bytes = 0;
      } else row.parts.push(text);
    }
    function append(text) {
      if (reportRange === "end") { appendTail(text); return; }
      bytes += Buffer.byteLength(text);
      if (bytes > (range ? textLimit : fullLimit)) {
        if (reportRange && line > range.first) {
          // A page may end early to keep whole lines and stay within the byte
          // limit. Remove any part of the unfinished line from earlier chunks.
          output = output.slice(0,completedLength);
          lastLine = line-1;
          hasNext = pageFull = true;
          return;
        }
        throw new Error("The selected text exceeds 512 KiB. Choose a smaller line range.");
      }
      output += text;
    }
    function consume(chunk, eof) {
      if (binaryControl.test(chunk)) throw new Error("Select a UTF-8 text file without binary content.");
      if (!range) { append(chunk); return; }
      let text = deferredCR + chunk;
      deferredCR = "";
      if (!eof && text.endsWith("\r")) {
        deferredCR = "\r";
        text = text.slice(0,-1);
      }
      let start = 0;
      for (const match of text.matchAll(/\r\n|[\r\n]/g)) {
        const end = match.index + match[0].length;
        if (line >= range.first && line <= range.last) {
          append(text.slice(start,end));
          if (pageFull) return;
          completedLength = output.length;
        }
        lastLine = line++;
        if (line > range.last) {
          hasNext = end < text.length || Boolean(deferredCR) || scanned < stat.size;
          return;
        }
        start = end;
      }
      if (start < text.length) {
        lastLine = line;
        if (line >= range.first && line <= range.last) append(text.slice(start));
      }
    }
    for (;;) {
      signal?.throwIfAborted();
      if (range && scanned >= maximumScan && scanned < stat.size)
        throw new Error("The range is beyond the 64 MiB scan limit. Choose an earlier range.");
      const length = Math.min(buffer.length,stat.size-scanned);
      const {bytesRead} = length ? await handle.read(buffer,0,length,null) : {bytesRead:0};
      scanned += bytesRead;
      let chunk;
      try { chunk = decoder.decode(buffer.subarray(0,bytesRead),{stream:Boolean(bytesRead)}); }
      catch { throw new Error("Select a valid UTF-8 text file."); }
      consume(chunk,!bytesRead);
      if (!bytesRead || pageFull || (range && line > range.last)) break;
    }
    await check();
    signal?.throwIfAborted();
    if (range && range.first > Math.max(1,lastLine)) throw new Error("Range starts beyond the end of the file (" + lastLine + " lines).");
    if (reportRange === "end") {
      if (tail.at(-1)?.oversized) throw new Error("The selected text exceeds 512 KiB. Choose a smaller line range.");
      return {text:tail.map(row => row.parts.join("")).join(""),firstLine:tail[0]?.line ?? range.first,lastLine:Math.max(1,lastLine),hasNext};
    }
    return reportRange ? {text:output,lastLine:Math.max(1,lastLine),hasNext} : output;
  } finally { await handle.close(); }
}
