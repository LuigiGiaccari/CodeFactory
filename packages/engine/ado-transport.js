import https from "node:https";
import tls from "node:tls";
import path from "node:path";
import {spawn} from "node:child_process";
import {readFile} from "node:fs/promises";
import {toolEnvironment} from "./program.js";

export const byteLimit = 16 * 1024 * 1024;

export function segment(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 255 ||
      /[/\\?#%\x00-\x1f\x7f]/.test(value) || /^\.\.?$/.test(value)) throw Error("Invalid Azure DevOps path component.");
  return encodeURIComponent(value);
}

export function endpoint(connection, {collection=false,project,path:route,query={}}) {
  if (typeof route !== "string" || !route.startsWith("_apis/")) throw Error("Use a relative _apis/ path.");
  const parts = route.split("/").map(part => segment(decodeURIComponent(part)));
  const url = new URL(connection.collection + "/" + (collection ? "" : segment(project)+"/") + parts.join("/"));
  for (const [key,value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (!["string","number","boolean"].includes(typeof value)) throw Error("Use scalar Azure DevOps query parameters.");
    url.searchParams.set(key,String(value));
  }
  if (!url.searchParams.has("api-version")) url.searchParams.set("api-version",connection.version);
  return url;
}

function statusError(status) {
  return Object.assign(Error("Azure DevOps returned HTTP "+status+"."), {status});
}

function patRequest(url, method, headers, body, signal) {
  let ca;
  try {
    if (tls.getCACertificates) ca=[...new Set([...tls.getCACertificates("default"),...tls.getCACertificates("system")])];
  } catch { /* Embedded Node runtimes may expose only the default store. */ }
  return new Promise((resolve,reject) => {
    const req = https.request(url,{method,headers,signal,rejectUnauthorized:true,...(ca?.length && {ca})},res=>{
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.destroy(); reject(statusError(res.statusCode)); return;
      }
      const chunks = [];
      let size = 0;
      res.on("data",chunk=>{
        size += chunk.length;
        if (size > byteLimit) res.destroy(Error("Azure DevOps response exceeds 16 MiB. Narrow the request."));
        else chunks.push(chunk);
      });
      res.on("error",reject);
      res.on("end",()=>resolve({bytes:Buffer.concat(chunks),cursor:res.headers["x-ms-continuationtoken"]}));
    });
    req.on("error",reject);
    req.end(body);
  });
}

async function windowsRequest(url, method, headers, body, signal) {
  if (process.platform !== "win32") throw Error("Windows integrated sign-in requires Windows.");
  const shell = path.join(process.env.SystemRoot,"System32/WindowsPowerShell/v1.0/powershell.exe");
  const script = await readFile(new URL("./ado-windows.ps1",import.meta.url),"utf8");
  const child = spawn(shell,["-NoLogo","-NoProfile","-NonInteractive","-Command",script],{
    windowsHide:true, cwd:path.dirname(shell), env:toolEnvironment(), signal, stdio:["pipe","pipe","ignore"],
  });
  const result = await new Promise((resolve,reject)=>{
    const chunks = [];
    let size = 0;
    child.stdout.on("data",chunk=>{
      size += chunk.length;
      if (size > byteLimit*1.4 + 8192) child.kill();
      else chunks.push(chunk);
    });
    child.once("error",reject);
    child.once("close",code=>{
      if (code !== 0) return reject(Error("Windows integrated request failed. Check connectivity, certificate trust and sign-in."));
      try {resolve(JSON.parse(Buffer.concat(chunks).toString()));}
      catch {reject(Error("Incomplete Windows integrated response."));}
    });
    child.stdin.on("error",reject);
    child.stdin.end(JSON.stringify({url:url.href,method,accept:headers.Accept,type:headers["Content-Type"],body:body?.toString("base64"),limit:byteLimit}));
  });
  if (result.status < 200 || result.status >= 300) throw statusError(result.status);
  return {bytes:Buffer.from(result.data || "","base64"),cursor:result.cursor || undefined};
}

export async function adoRequest(connection, spec, signal) {
  const url = endpoint(connection,spec);
  const method = spec.method || "GET";
  const headers = {Accept:spec.binary ? "application/octet-stream" : spec.text ? "text/plain" : "application/json"};
  let body;
  if (spec.body !== undefined) {
    body = Buffer.isBuffer(spec.body) ? spec.body : Buffer.from(JSON.stringify(spec.body),"utf8");
    if (body.length > byteLimit) throw Error("Azure DevOps request exceeds 16 MiB.");
    headers["Content-Type"] = spec.contentType || "application/json";
  }
  const deadline = AbortSignal.timeout(60000);
  const stop = signal ? AbortSignal.any([signal,deadline]) : deadline;
  let send = windowsRequest;
  let token, encoded;
  if (connection.auth === "pat") {
    token = process.env[connection.patEnv];
    if (!token) throw Error("Set the configured Azure DevOps PAT environment variable and restart the client.");
    encoded = Buffer.from(":"+token).toString("base64");
    headers.Authorization = "Basic "+encoded;
    send = patRequest;
  }
  const {bytes,cursor} = await send(url,method,headers,body,stop);
  if (spec.binary) return {data:bytes,cursor};
  let text = bytes.toString("utf8").replace(/^\uFEFF/,"");
  if (token) text = text.replaceAll(token,"[redacted]").replaceAll(encoded,"[redacted]");
  if (spec.text) return {data:text,cursor};
  if (!text.trim()) return {data:null,cursor};
  try {return {data:JSON.parse(text),cursor};}
  catch {throw Error("Azure DevOps returned an unexpected response. Check the endpoint, sign-in and API version.");}
}
