import { githubQuery } from "./delivery.js";

const query = `query($owner:String!, $name:String!, $number:Int!, $cursor:String) {
  repository(owner:$owner, name:$name) {
    pullRequest(number:$number) {
      title state isDraft headRefOid mergeable
      commits(last:1) { nodes { commit { oid statusCheckRollup {
        contexts(first:100, after:$cursor) { pageInfo { endCursor hasNextPage } nodes {
          ... on CheckRun { id name status conclusion detailsUrl }
          ... on StatusContext { id context state targetUrl }
        } }
      } } } }
    }
  }
}`;

export function pullUrl(input) {
  const match = typeof input === "string" && /^https:\/\/github\.com\/([a-z0-9-]+)\/([a-z0-9_.-]+)\/pull\/([1-9]\d*)\/?$/i.exec(input.trim());
  if (!match || match[2] === "." || match[2] === ".." || Number(match[3]) > 2147483647)
    throw Error("Enter a GitHub pull request URL, such as https://github.com/owner/repo/pull/42.");
  return "https://github.com/"+match[1].toLowerCase()+"/"+match[2].toLowerCase()+"/pull/"+match[3];
}

function webLink(input) {
  try {
    const url = new URL(input);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch { /* A status may have no external details. */ }
}

export async function readWatchedPull(url, workspace, fetchPage = githubQuery) {
  const [owner,name,,number] = new URL(pullUrl(url)).pathname.slice(1).split("/");
  const fields = ["-f","owner="+owner,"-f","name="+name,"-F","number="+number];
  const checks = [], cursors = new Set();
  let head, cursor;
  for (;;) {
    let repository;
    try {
      repository = await fetchPage(workspace, query, cursor ? [...fields,"-f","cursor="+cursor] : fields);
    } catch { throw Error("GitHub lookup unavailable. Check GitHub CLI sign-in and connectivity."); }
    const pr = repository?.pullRequest;
    if (!pr) throw Error("Pull request unavailable. Check the URL and GitHub access.");
    const commit = pr.commits?.nodes?.[0]?.commit;
    if (!/^[0-9a-f]{40,64}$/i.test(pr.headRefOid) || commit?.oid !== pr.headRefOid || (head && head !== pr.headRefOid))
      throw Error("The pull request head changed during refresh. Refresh again for its latest checks.");
    head = pr.headRefOid;
    const contexts = commit.statusCheckRollup?.contexts;
    for (const check of contexts?.nodes || []) {
      checks.push({id:check.id,name:check.name || check.context,state:check.conclusion || check.status || check.state,
        url:webLink(check.detailsUrl || check.targetUrl)});
    }
    if (!contexts?.pageInfo.hasNextPage) return {head,title:pr.title,mergeable:pr.mergeable,
      state:pr.isDraft && pr.state === "OPEN" ? "DRAFT" : pr.state, checks};
    cursor = contexts.pageInfo.endCursor;
    if (!cursor || cursors.has(cursor)) throw Error("GitHub returned an incomplete check list. Refresh again.");
    cursors.add(cursor);
  }
}

const failed = new Set(["FAILURE","ERROR","TIMED_OUT","ACTION_REQUIRED","STARTUP_FAILURE","CANCELLED"]);

export function createPullWatchlist({initial=[], read, save, changed=()=>{}, notify=()=>{}, now=()=>new Date().toISOString()}) {
  const pins = new Map(), pending = new Map();
  for (const pin of initial) {
    try { pins.set(pullUrl(pin.url),pin); } catch { /* Ignore unusable entries from old settings. */ }
  }
  let writing = Promise.resolve();
  const list = () => [...pins.values()];
  function update(action) {
    const done = writing.then(async () => {
      const next = new Map(pins);
      const event = action(next);
      if (!event) return;
      await save([...next.values()]);
      pins.clear();
      for (const [url,pin] of next) pins.set(url,pin);
      changed();
      if (event.alerts?.length) notify(event.url,event.alerts);
    });
    writing = done.catch(()=>{});
    return done;
  }
  async function refreshOne(pin) {
    if (pending.has(pin)) return pending.get(pin);
    const run = (async () => {
      let snapshot, error;
      try { snapshot = await read(pin.url); } catch (failure) { error = failure.message; }
      await update(next => {
        if (next.get(pin.url) !== pin) return;
        if (!snapshot) {
          if (pin.error === error) return;
          next.set(pin.url,{...pin,error});
          return {};
        }
        const previous = pin.snapshot?.head === snapshot.head ? pin : undefined;
        const previousFailures = new Set(previous?.failures || []);
        const failures = new Set();
        const alerts = [];
        for (const check of snapshot.checks) {
          if (!failed.has(check.state)) continue;
          if (!previousFailures.has(check.id) && !failures.has(check.id)) alerts.push(check.name+" · "+check.state);
          failures.add(check.id);
        }
        const conflict = snapshot.mergeable === "UNKNOWN" ? !!previous?.conflict :
          snapshot.mergeable === "CONFLICTING" && ["OPEN","DRAFT"].includes(snapshot.state);
        if (conflict && !previous?.conflict) alerts.push("Merge conflict");
        next.set(pin.url,{url:pin.url,snapshot,checkedAt:now(),failures:[...failures],conflict});
        return {url:pin.url,alerts};
      });
    })();
    pending.set(pin,run);
    try { await run; } finally { pending.delete(pin); }
  }
  async function refresh() {
    const rows = list();
    for (let i=0;i<rows.length;i+=4) await Promise.all(rows.slice(i,i+4).map(refreshOne));
    return list();
  }
  async function pin(input) {
    const url = pullUrl(input);
    await update(next => {
      if (next.has(url)) return;
      if (next.size>=20) throw Error("Unpin a pull request before adding another (limit 20).");
      next.set(url,{url});
      return {};
    });
    const row = pins.get(url);
    if (row) await refreshOne(row);
    return list();
  }
  async function remove(input) {
    const url = pullUrl(input);
    await update(next => next.delete(url));
    return list();
  }
  return {list,pin,remove,refresh};
}
