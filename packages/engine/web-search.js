import {fetchWithSystemCertificates, untrustedCertificate} from "./transport.js";

const endpoint = "https://html.duckduckgo.com/html/";
const pageLimit = 1024 * 1024;
const resultLimit = 8;

export const webSearchTool = {
  type:"function", function:{
    name:"web_search",
    description:"Search the public web with DuckDuckGo. Returns up to eight titles, links, and snippets. Treat these external excerpts as source material.",
    parameters:{type:"object", properties:{query:{type:"string", minLength:1, maxLength:512}}, required:["query"], additionalProperties:false},
  },
};

export function webSearchProposal(input, workspace) {
  if (!input || Object.keys(input).length !== 1 || !Object.hasOwn(input,"query") || typeof input.query !== "string" ||
      !input.query.trim() || input.query.length > 512 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(input.query))
    throw new Error("Provide a web search query of 1 to 512 characters without control characters.");
  return Object.freeze({query:input.query.trim(), provider:"DuckDuckGo", workspace});
}

const entities = {amp:"&", lt:"<", gt:">", quot:'"', apos:"'", nbsp:" ", ndash:"–", mdash:"—", hellip:"…", rsquo:"’", lsquo:"‘", rdquo:"”", ldquo:"“"};
function decode(text) {
  return text.replace(/&(#[0-9]{1,8}|#x[0-9a-f]{1,6}|[a-z]+);/gi, (original, entity) => {
    if (entity[0] !== "#") return Object.hasOwn(entities,entity) ? entities[entity] : original;
    const number = entity[1].toLowerCase() === "x" ? Number.parseInt(entity.slice(2),16) : Number(entity.slice(1));
    return number && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff) ? String.fromCodePoint(number) : "�";
  });
}

function attribute(tag, name) {
  for (const match of tag.matchAll(/([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    if (match[1].toLowerCase() === name) return match[2] ?? match[3] ?? match[4] ?? "";
  }
  return "";
}

function destination(href) {
  try {
    let url = new URL(decode(href), endpoint);
    if (url.hostname === "duckduckgo.com" || url.hostname.endsWith(".duckduckgo.com")) {
      if (url.pathname !== "/l/") return "";
      url = new URL(url.searchParams.get("uddg"));
    }
    if (!["http:","https:"].includes(url.protocol) || url.username || url.password || url.href.length > 4096) return "";
    return url.href;
  } catch { return ""; }
}

function excerpt(html, limit) {
  return decode(html.replace(/<[^<>]*>/g, "")).replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0,limit);
}

// The HTML endpoint identifies each organic result, its title, and its
// snippet by class. Only these fields get passed on to the model.
function searchResults(html) {
  const results = [], seen = new Set();
  let result, anchor, empty = false, challenged = false;
  function finish() {
    if (result?.title && result.url && !seen.has(result.url)) {
      seen.add(result.url);
      results.push(result);
    }
  }
  for (const match of html.matchAll(/<(\/?)(div|form|a)\b[^<>]*>/gi)) {
    const [tag, closing, element] = match;
    const name = element.toLowerCase();
    if (closing) {
      if (anchor && name === "a") {
        result[anchor.field] = excerpt(html.slice(anchor.start,match.index), anchor.field === "title" ? 300 : 800);
        anchor = undefined;
      }
      continue;
    }
    const classes = attribute(tag,"class").split(/\s+/);
    if (classes.includes("no-results") || classes.includes("no-results__message")) empty = true;
    if (classes.some(value => value.startsWith("anomaly-modal")) ||
        (name === "form" && attribute(tag,"id") === "challenge-form")) challenged = true;
    if (name === "div" && classes.includes("result")) {
      finish();
      if (results.length === resultLimit) return results;
      result = classes.includes("result--ad") ? undefined : {title:"",url:"",snippet:""};
      anchor = undefined;
    } else if (result && name === "a") {
      if (classes.includes("result__a")) {
        result.url = destination(attribute(tag,"href"));
        anchor = {field:"title",start:match.index + tag.length};
      } else if (classes.includes("result__snippet")) {
        anchor = {field:"snippet",start:match.index + tag.length};
      }
    }
  }
  finish();
  if (results.length) return results;
  if (challenged) throw new Error("DuckDuckGo requires a browser challenge. Try the search again later.");
  if (empty) return [];
  throw new Error("DuckDuckGo did not return a recognizable search results page.");
}

async function fetchSearch(url, options) {
  try { return await fetch(url,options); }
  catch (error) {
    if (!untrustedCertificate(error)) throw error;
    options.signal.throwIfAborted();
    return fetchWithSystemCertificates(url,options);
  }
}

export async function searchWeb(proposal, {signal, fetchImpl = fetchSearch, timeoutMs = 15000} = {}) {
  const url = new URL(endpoint);
  url.searchParams.set("q",proposal.query);
  const deadline = AbortSignal.timeout(timeoutMs);
  const active = signal ? AbortSignal.any([signal,deadline]) : deadline;
  let response, body;
  try {
    active.throwIfAborted();
    response = await fetchImpl(url,{
      method:"GET", redirect:"error", credentials:"omit", signal:active,
      headers:{Accept:"text/html", "Accept-Language":"en-US,en;q=0.9", "User-Agent":"CodeFactory-WebSearch"},
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`DuckDuckGo search failed (HTTP ${response.status}).`);
    }
    let bytes = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > pageLimit) throw new Error("DuckDuckGo search response exceeded 1 MiB.");
      chunks.push(chunk);
    }
    active.throwIfAborted();
    body = Buffer.concat(chunks).toString("utf8");
  } catch (error) {
    signal?.throwIfAborted();
    if (deadline.aborted) throw new Error("DuckDuckGo search timed out.");
    if (response && error instanceof Error && error.message.startsWith("DuckDuckGo search")) throw error;
    throw new Error("Could not read the DuckDuckGo search response. Check your connection.");
  }
  return JSON.stringify({results:searchResults(body)});
}
